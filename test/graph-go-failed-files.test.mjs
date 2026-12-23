// SPDX-License-Identifier: MIT
// A file that cannot be read is not valid code: it has failed, and nothing in it
// is a target (W2-B.md, "Failed files"). Links that need code in a failed file
// fail too (`invalid-code`), naming the failed files as the cause. The failed
// file's package may hold unseen declarations (layer 1).
import assert from "node:assert/strict";
import { test } from "node:test";
import go from "../dist/graph/languages/go/index.js";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const UNSEEN = "declarations-may-be-unseen";
const reasonsOf = (open) => open?.reasons ?? (open ? [open.reason] : []);
const BROKEN = lines("package p", "func Gone() {", "\tif true {");
const failedWith = (link, files, label) => {
  assert.ok(link, label);
  assert.equal(link.target, null, label);
  assert.deepEqual(link.candidates, [], label);
  assert.equal(link.data.reason, "invalid-code", label);
  assert.deepEqual(link.data.cause, { files }, label);
};

test("a syntax error fails the whole file; the message brackets the error's lines", async () => {
  const text = lines(
    "package p",
    "func Good() {}",
    "func Bad() {",
    "\tx := f(1, false))",
    "}",
  );
  const parsed = await go.parse({ path: "p/bad.go", text });
  assert.equal(parsed.status, "failed");
  assert.deepEqual(parsed.symbols, []);
  assert.deepEqual(parsed.links, []);
  const { symbols, report } = await project({
    "go.mod": MOD,
    "p/bad.go": text,
  });
  assert.deepEqual(report.failed, ["p/bad.go"]);
  assert.deepEqual(symbols, []);
  // [text, the line `gofmt -e` (Go 1.27.4) reports, the expected message]
  for (const [source, gofmtLine, message] of [
    [
      "package p\n\nfunc F() {\n\ta := 1\n\tb := 2\n\ta++ ++\n\t_ = b\n}\n",
      6,
      "syntax error in line 6: unexpected `++`",
    ],
    [
      "package p\n\nfunc Good() {}\n\nfunc Bad( {\n}\n",
      5,
      "syntax error in line 5: missing `)`",
    ],
    [
      "package p\n\ntype T struct {\n\tA int\n\tB map[\n}\n",
      6,
      "syntax error in lines 5–6: unexpected `}`",
    ],
    [
      'package p\nfunc F() {\n\tx := map[string]int{\n\t\t"a": 1\n\t\t"b": 2,\n\t}\n\t_ = x\n}\n',
      4,
      'syntax error in lines 4–5: unexpected `"`',
    ],
    [
      "package p\nfunc F() {\n\tfor {\n\t\tbreak\n}\n",
      5,
      "syntax error in lines 5–6: missing `}`",
    ],
  ]) {
    const result = await go.parse({ path: "p/x.go", text: source });
    assert.equal(result.status, "failed", source);
    assert.deepEqual(
      result.diagnostics.map((item) => item.message),
      [message],
      source,
    );
    const [, first, last = first] = /lines? (\d+)(?:–(\d+))?/.exec(message);
    assert.ok(Number(first) <= gofmtLine && gofmtLine <= Number(last), message);
  }
  // Package-clause failures keep their exact position.
  for (const [source, message] of [
    [lines("packge p", "func F() {}"), "line 1, column 1: unexpected `packge`"],
    [
      lines("// a comment", "func F() {}"),
      "line 1, column 1: no package clause",
    ],
    [
      lines("package p", "package q"),
      "line 2, column 1: second package clause",
    ],
  ]) {
    const result = await go.parse({ path: "p/x.go", text: source });
    assert.deepEqual(
      result.diagnostics.map((item) => item.message),
      [message],
    );
  }
});

test("a call into a failed file fails with the file as its cause; fixing the file resolves it", async () => {
  const [before, fixed] = await project(
    {
      "go.mod": MOD,
      "p/bad.go": BROKEN,
      "p/ok.go": lines("package p", "func Other() {}"),
      "p/use.go": lines(
        "package p",
        "type i interface{ M(); h() }",
        "type a struct{}",
        "func (a) M() {}",
        "func (a) h() {}",
        "func Use(x i) { Gone(); Other(); x.M() }",
      ),
    },
    [{ "p/bad.go": lines("package p", "func Gone() {}") }],
  );
  failedWith(call(before.links, "p/use.go", "Gone"), ["p/bad.go"], "Gone");
  assert.equal(
    call(before.links, "p/use.go", "Other").target,
    "p/ok.go:function:Other",
  );
  // The interface is in a readable file: its method is the target, whatever
  // the failed file may declare.
  assert.equal(
    call(before.links, "p/use.go", "x.M").target,
    "p/use.go:method:i.M",
  );
  const now = call(fixed.links, "p/use.go", "Gone");
  assert.equal(now.target, "p/bad.go:function:Gone");
  assert.equal(now.data.reason, undefined);
  assert.equal(now.data.cause, undefined);
  assert.deepEqual(fixed.report.failed, []);
});

test("what a failed file could declare is uncertain; what it cannot touch stays definite", async () => {
  const { links } = await project({
    "go.mod": MOD,
    // No failed files: a missing name is plainly unresolved.
    "n/use.go": lines("package n", "func Use() { Gone() }"),
    // Every file of q failed: its import and names through it fail.
    "q/a.go": lines("package q", "func F() {"),
    "q/b.go": lines("package q", "func G() { ) }"),
    "a/a.go": lines(
      "package a",
      'import "example.com/m/q"',
      "func Use() { q.F() }",
    ),
    // Failed files beside valid ones; a failed _test.go only matters to tests.
    "r/ok.go": lines("package r", "func Ok() {}"),
    "r/bad.go": lines("package r", "func F() {"),
    "r/bad_test.go": lines("package r", "func T() {"),
    "b/b.go": lines(
      "package b",
      'import "example.com/m/r"',
      "func Use() { r.Ok(); r.F(); r.Nowhere() }",
    ),
    // A receiver type declared in a failed file.
    "s/t.go": lines("package s", "type T struct{", "\tx int"),
    "s/m.go": lines("package s", "func (T) M() {}"),
    "s/u.go": lines(
      "package s",
      "type U struct{ v int }",
      "func (U) N() {}",
      "func Use(u U) { u.N(); u.Gone() }",
    ),
    // Layer 1: intact names and depth-0 members stay definite.
    "l/l.go": lines(
      "package l",
      "type T struct{ f int; e }",
      "type e struct{}",
      "func (e) P() {}",
      "func (T) M() {}",
      "func F() {}",
      'func U(t T) int { F(); t.M(); t.P(); _ = len("x"); return t.f }',
    ),
    "l/broken.go": BROKEN.replace("package p", "package l"),
    "x/internal/r/r.go": lines(
      "package r",
      "type i interface{ M(); h() }",
      "type a struct{}",
      "func (a) M() {}",
      "func (a) h() {}",
      "func Use(x i) { x.M() }",
    ),
  });
  const plain = call(links, "n/use.go", "Gone");
  assert.equal(plain.target, null);
  assert.equal(plain.data.reason, "declaration-not-found");
  assert.equal(plain.data.cause, undefined);

  const all = ["q/a.go", "q/b.go"];
  failedWith(
    links.find((link) => link.kind === "imports" && link.file === "a/a.go"),
    all,
    "import",
  );
  failedWith(call(links, "a/a.go", "q.F"), all, "q.F");

  assert.equal(call(links, "b/b.go", "r.Ok").target, "r/ok.go:function:Ok");
  for (const at of ["r.F", "r.Nowhere"])
    failedWith(call(links, "b/b.go", at), ["r/bad.go"], at);

  failedWith(
    links.find((link) => link.kind === "receiver" && link.file === "s/m.go"),
    ["s/t.go"],
    "receiver",
  );
  assert.equal(call(links, "s/u.go", "u.N").target, "s/u.go:method:(U).N");
  failedWith(call(links, "s/u.go", "u.Gone"), ["s/t.go"], "u.Gone");

  assert.equal(call(links, "l/l.go", "F").target, "l/l.go:function:F");
  assert.equal(call(links, "l/l.go", "t.M").target, "l/l.go:method:(T).M");
  assert.equal(
    links.find((link) => link.at === "t.f").target,
    "l/l.go:field:T.f",
  );
  // Promoted: an unseen depth-0 method on T could shadow it.
  assert.equal(call(links, "l/l.go", "t.P").target, null);
  // An unseen declaration may shadow the builtin.
  assert.equal(call(links, "l/l.go", "len").data.builtin, undefined);
  // A package that cannot import the failed one is unaffected.
  assert.ok(
    !reasonsOf(call(links, "x/internal/r/r.go", "x.M").data.open).includes(
      UNSEEN,
    ),
  );
});

test("every way of reaching a failed file's type fails with it as the cause; valid code is left alone", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/bad.go": lines(
      "package p",
      "type R struct{}",
      "func (R) M() {}",
      "type T struct{ R }",
      "func Broken() { (( }",
    ),
    "p/ok.go": lines(
      "package p",
      "type Good struct{}",
      "func (Good) M() {}",
      "type W struct{ T }",
      "func NewT() T { return T{} }",
      "type I interface{ Get() T }",
    ),
    "q/q.go": lines(
      "package q",
      'import (\n\t"fmt"\n\t"example.com/m/p"\n)',
      "type Q p.T",
      "type QA = p.T",
      "type Box[A any] struct{ X A }",
      "type A struct{ B B2 }",
      "type B2 struct{ T p.T }",
      "func F(q Q, qa QA, b Box[p.T], a A, s []p.T, m map[string]p.T, c chan p.T, f func() p.T, x any, pt *p.T, w p.W, i p.I, g p.Good) {",
      "\tq.M()",
      "\tqa.M()",
      "\tb.X.M()",
      "\ta.B.T.M()",
      "\ts[0].M()",
      '\tm["a"].M()',
      "\t(<-c).M()",
      "\tfor _, v := range s { v.M() }",
      "\tf().M()",
      "\tx.(p.T).M()",
      "\tswitch y := x.(type) {",
      "\tcase p.T:",
      "\t\ty.M()",
      "\t}",
      "\tp.T{}.M()",
      "\tpt.M()",
      "\th := p.NewT",
      "\th().M()",
      "\ti.Get().M()",
      "\tw.M()",
      "\tg.M()",
      "\tfmt.Println(1)",
      "}",
    ),
    "r/r.go": lines(
      "package r",
      "type U struct{}",
      "func (U) N() {}",
      "func F(u U) { u.N(); u.Missing() }",
    ),
  });
  const at = (file, text) =>
    links.find(
      (item) => item.file === file && item.kind === "calls" && item.at === text,
    );
  for (const text of [
    "q.M",
    "qa.M",
    "a.B.T.M",
    "s[0].M",
    'm["a"].M',
    "(<-c).M",
    "v.M",
    "f().M",
    "x.(p.T).M",
    "y.M",
    "p.T{}.M",
    "pt.M",
    "h().M",
    "i.Get().M",
    "w.M",
  ])
    failedWith(at("q/q.go", text), ["p/bad.go"], text);
  // Type arguments are not followed: `X` is Box's type parameter.
  assert.equal(at("q/q.go", "b.X.M").data.reason, "type-parameter");
  // Valid code: a type wholly in valid files of the failed package, a plain
  // external call, and an unrelated package.
  assert.equal(at("q/q.go", "g.M").target, "p/ok.go:method:(Good).M");
  assert.equal(at("q/q.go", "fmt.Println").data.reason, undefined);
  assert.equal(at("r/r.go", "u.N").target, "r/r.go:method:(U).N");
  assert.equal(at("r/r.go", "u.Missing").data.reason, "declaration-not-found");
});
