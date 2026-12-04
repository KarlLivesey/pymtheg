// SPDX-License-Identifier: MIT
// Interface dispatch and name-only sets: which project methods a call
// through an interface, a type parameter or an unknown receiver may reach,
// and whether the set is open (outside types may add members).
import assert from "node:assert/strict";
import { test } from "node:test";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const implementsOf = (links) =>
  links
    .filter((link) => link.kind === "implements")
    .map(
      (link) =>
        `${link.at.split(" ")[0]}->${link.targetName}${link.data.pointerReceiver ? "*" : ""}`,
    )
    .sort();
/** Every member is proven and none can be added: open only as unverified. */
const SEALED = { reason: "structural-match-unverified" };
const OPEN = {
  reason: "external-implementers-possible",
  reasons: ["external-implementers-possible", "structural-match-unverified"],
};
const OPEN_UNKNOWN = { reason: "receiver-type-unknown" };

test("dispatch on an interface outside types could satisfy is marked open; unexported-method interfaces are closed", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      'import "os"',
      "type Closer interface{ Close() error }",
      "type Sealed interface{ Close() error; sealed() }",
      "type Both interface{ Closer; More() }",
      "type Local struct{}",
      "func (Local) Close() error { return nil }",
      "func (Local) sealed() {}",
      "func (Local) More() {}",
      "type Other struct{}",
      "func (Other) Close() error { return nil }",
      "func (Other) sealed() {}",
      "func Use(c Closer, s Sealed, b Both) { c.Close(); s.Close(); b.Close() }",
      "func Example(f *os.File) { Use(f, Local{}, Local{}) }",
      "func Gen[T Closer](x T) { x.Close() }",
      "func Reassigned(c Closer, l Local) { f := l.Close; f = c.Close; f() }",
      "func Sure(s Sealed, l Local) { f := l.More; f = l.More; f() }",
    ),
  });
  const open = (at) => call(links, "p/p.go", at).data.open;
  // Closer: all methods exported, *os.File satisfies it: open.
  assert.deepEqual(call(links, "p/p.go", "c.Close").candidates.length, 3);
  assert.deepEqual(open("c.Close"), OPEN);
  // Sealed has an unexported method, but it is exported, so an outside type can embed
  // it (or the exported Local/Other, which carry `sealed`) and override Close: open.
  assert.deepEqual(call(links, "p/p.go", "s.Close").candidates, [
    "p/p.go:method:(Local).Close",
    "p/p.go:method:(Other).Close",
    "p/p.go:method:Sealed.Close",
  ]);
  assert.deepEqual(open("s.Close"), OPEN);
  // Embedded interfaces count: Both's methods are all exported.
  assert.deepEqual(open("b.Close"), OPEN);
  // Type-parameter constraint dispatch.
  assert.deepEqual(open("x.Close"), OPEN);
  // A reassigned value whose alternatives include a dispatch set.
  const reassigned = links.find(
    (link) =>
      link.kind === "calls" && link.at === "f" && link.candidates.length,
  );
  assert.deepEqual(reassigned.data.open, OPEN);
});

test("a name-only set holds every project method of the name, in any package and test file; always open", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type A struct{}",
      "func (A) Wait() error { return nil }",
      "type B struct{}",
      "func (B) Wait() error { return nil }",
      "func Run(j interface{ Wait() error }) { j.Wait() }",
      "func Hidden(h interface{ wait() }) { h.wait() }",
      "type H1 struct{}",
      "func (H1) wait() {}",
      "type H2 struct{}",
      "func (H2) wait() {}",
    ),
    "p/p_test.go": lines(
      "package p",
      "type TestJob struct{}",
      "func (*TestJob) Wait() error { return nil }",
    ),
    "q/q.go": lines(
      "package q",
      'import "example.com/m/p"',
      "type Q struct{}",
      "func (Q) Wait() error { return nil }",
      "func (Q) wait() {}",
      "func Main() { p.Run(Q{}) }",
    ),
  });
  const run = call(links, "p/p.go", "j.Wait");
  assert.deepEqual(run.candidates, [
    "p/p.go:method:(A).Wait",
    "p/p.go:method:(B).Wait",
    "p/p_test.go:method:(*TestJob).Wait",
    "q/q.go:method:(Q).Wait",
  ]);
  assert.deepEqual(run.data.open, OPEN_UNKNOWN);
  // Unexported: q's `wait` is a different identifier; only package p's.
  assert.deepEqual(call(links, "p/p.go", "h.wait").candidates, [
    "p/p.go:method:(H1).wait",
    "p/p.go:method:(H2).wait",
  ]);
  assert.deepEqual(call(links, "p/p.go", "h.wait").data.open, OPEN_UNKNOWN);
});

test("an unexported interface method keeps its declaring package", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ hidden() }",
      "type Right struct{}",
      "func (Right) hidden() {}",
    ),
    "q/q.go": lines(
      "package q",
      'import "example.com/m/p"',
      "type J interface{ p.I }",
      "type Wrong struct{}",
      "func (Wrong) hidden() {}",
      "type Promoted struct{ p.Right }",
      "type Local interface{ hidden() }",
    ),
  });
  const impl = implementsOf(links);
  // Negative: q.hidden is a different identifier from p.hidden.
  assert.ok(!impl.includes("Wrong->J"), impl.join());
  assert.ok(!impl.includes("Wrong->I"), impl.join());
  // Positive: p's own method satisfies both I and J (directly and promoted).
  assert.ok(
    impl.includes("Right->I") && impl.includes("Right->J"),
    impl.join(),
  );
  assert.ok(impl.includes("Promoted->J"), impl.join());
  // q's own unexported interface is satisfied by q's method only.
  assert.ok(impl.includes("Wrong->Local"), impl.join());
  assert.ok(!impl.includes("Right->Local"), impl.join());
  assert.ok(!impl.includes("Promoted->Local"), impl.join());
});

test("function-local, anonymous and embedded local struct types are implementers", async () => {
  const body = (iface, make) =>
    lines(
      "package p",
      `type ${iface} interface{ M(); hidden() }`,
      "type a struct{}",
      "func (a) M() {}",
      "func (a) hidden() {}",
      "type b struct{}",
      "func (b) M() {}",
      "type c struct{}",
      "func (c) hidden() {}",
      make,
      `func Use(x ${iface}) { x.M() }`,
    );
  const MAKES = [
    "type l struct{ b; c }",
    "func Make() i { return struct{ b; c }{} }",
    "func Make() i { type l struct{ b; c }; return l{} }",
    "func Make() i { type lb struct{ b }; type lc struct{ c }; return struct{ lb; lc }{} }",
    "func Make() i { type lb struct{ b }; type lc struct{ c }; type l struct{ lb; lc }; return l{} }",
    "func Make() i { type inner struct{ b }; type outer struct{ inner; c }; return outer{} }",
    "func Make() i { type inner struct{ b }; return struct{ inner; c }{} }",
    "func Make() i { type inner struct{ b }; return &struct{ *inner; c }{} }",
  ];
  const { links } = await project({
    "go.mod": MOD,
    ...Object.fromEntries(
      MAKES.map((make, index) => [`v${index}/p.go`, body("i", make)]),
    ),
    // An exported interface: open, still listing (b).M.
    "x/p.go": body("I", "func Make() I { return struct{ b; c }{} }"),
  });
  for (const [index, make] of MAKES.entries()) {
    const link = call(links, `v${index}/p.go`, "x.M");
    assert.deepEqual(
      link.candidates,
      ["(a).M", "(b).M", "i.M"].map((m) => `v${index}/p.go:method:${m}`),
      make,
    );
    // Everything is unexported and every member is proven: closed.
    assert.deepEqual(link.data.open, SEALED, make);
  }
  const exported = call(links, "x/p.go", "x.M");
  assert.deepEqual(exported.candidates, [
    "x/p.go:method:(a).M",
    "x/p.go:method:(b).M",
    "x/p.go:method:I.M",
  ]);
  assert.deepEqual(exported.data.open, OPEN);
});

test("embeds links to function-local types resolve to the local symbol", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type Node struct{ Name string }",
      "func Print(n *Node) interface{} {",
      "\ttype findNode Node",
      "\treturn struct {",
      "\t\tPath string",
      "\t\t*findNode",
      "\t}{findNode: (*findNode)(n)}",
      "}",
    ),
  });
  const embeds = links.filter((link) => link.kind === "embeds");
  assert.deepEqual(
    embeds.map((link) => link.target),
    ["p/p.go:type:p.go:Print.findNode"],
  );
});

test("a call on a type-parameter value includes the constraint method, or is unresolved", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type Closer interface{ Close() error }",
      "type A struct{}",
      "func (A) Close() error { return nil }",
      "type B struct{}",
      "func (B) Close() error { return nil }",
      "func Gen[T Closer](v T) { v.Close() }",
      "func Any[T any](v T, w *T) { v.Close(); w.Close() }",
      "type Box[T Closer] struct{ v T }",
      "func (b Box[T]) Shut() { b.v.Close() }",
    ),
  });
  const constrained = links.find(
    (link) => link.at === "v.Close" && link.data.expr.x.c,
  );
  assert.equal(constrained.target, null);
  assert.deepEqual(constrained.candidates, [
    "p/p.go:method:(A).Close",
    "p/p.go:method:(B).Close",
    "p/p.go:method:Closer.Close",
  ]);
  const anyCalls = links.filter(
    (link) =>
      link.kind === "calls" &&
      ["v.Close", "w.Close"].includes(link.at) &&
      link.data.expr.x.k === "tval" &&
      !link.data.expr.x.c,
  );
  assert.equal(anyCalls.length, 2);
  for (const link of anyCalls) {
    assert.equal(link.target, null);
    assert.deepEqual(link.candidates, []);
  }
  // Generic struct field typed by a type parameter: receiver type params carry no constraint here.
  const field = call(links, "p/p.go", "b.v.Close");
  assert.equal(field.target, null);
  assert.ok(
    !field.candidates.length ||
      field.candidates.includes("p/p.go:method:Closer.Close"),
  );
});

test("interface dispatch keeps sets up to its own cap; unknown receivers keep the smaller cap", async () => {
  const types = (prefix, count, method) =>
    Array.from(
      { length: count },
      (_, index) =>
        `type ${prefix}${index} struct{}\nfunc (${prefix}${index}) ${method}() {}`,
    ).join("\n");
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type I interface{ M() }",
      types("T", 30, "M"),
      "type J interface{ N() }",
      types("U", 60, "N"),
      "func Use(i I, j J) { i.M(); j.N(); for _, x := range []interface{ M() }{} { x.M() } }",
    ),
  });
  // Under the cap: the complete set, with no overflow note.
  const listed = call(links, "p/p.go", "i.M");
  assert.equal(listed.candidates.length, 31);
  assert.equal(listed.data.overflow, undefined);
  // Over the cap: unresolved, name kept, never a truncated list; the reason is on the link.
  const dispatch = call(links, "p/p.go", "j.N");
  assert.equal(dispatch.target, null);
  assert.deepEqual(dispatch.candidates, []);
  assert.equal(dispatch.targetName, "j.N");
  assert.deepEqual(dispatch.data.overflow, { candidates: 61, cap: 50 });
  // 30 possible methods by name exceed the unknown-receiver cap of 20.
  const byName = call(links, "p/p.go", "x.M");
  assert.deepEqual(byName.candidates, []);
  assert.equal(byName.targetName, "x.M");
  assert.deepEqual(byName.data.overflow, { candidates: 30, cap: 20 });
});

test("calls through named func types use the type's declared results", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type prod struct{}",
      "func (*prod) Wait() {}",
      "type other struct{}",
      "func (*other) Wait() {}",
      "type mk func() *prod",
      "type Job interface{ Wait() }",
      "type mkJob func() Job",
      "type R struct{ named mk; job mkJob }",
      "func Use(r R, f mk, g func() *prod) {",
      "\tr.named().Wait()",
      "\tf().Wait()",
      "\tg().Wait()",
      "\tr.job().Wait()",
      "}",
    ),
  });
  for (const at of ["r.named().Wait", "f().Wait", "g().Wait"])
    assert.equal(
      call(links, "p/p.go", at).target,
      "p/p.go:method:(*prod).Wait",
      at,
    );
  // A named func type returning an interface: interface dispatch, not a name guess.
  const job = call(links, "p/p.go", "r.job().Wait");
  assert.ok(job.candidates.includes("p/p.go:method:Job.Wait"));
  assert.deepEqual(job.data.open, OPEN);
});

test("the builtin flag is set only when the builtin is what is called", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "func new(v int) int { return v }",
      // An identifier argument, as in restic's termstatus (`new(1)` parses too
      // since the vendored grammar, W2-S; see graph-go-grammar.test.mjs).
      "func Use(xs []int, v int) { _ = new(v); _ = len(xs); _ = make([]int, 0) }",
    ),
    "p/len_test.go": lines(
      "package p",
      "func len(v []int) int { return 0 }",
      "func T(xs []int) { _ = len(xs) }",
    ),
    "q/q.go": lines("package q", "func Use() { _ = new(int) }"),
  });
  const flag = (file, at) => call(links, file, at).data.builtin;
  assert.equal(flag("p/p.go", "new"), undefined);
  assert.equal(call(links, "p/p.go", "new").target, "p/p.go:function:new");
  // A test-only `len` shadows `len` for every file of the package in the test
  // build, so p.go's reading differs between the builds: no builtin flag (W2-B
  // round 13).
  assert.equal(flag("p/p.go", "len"), undefined);
  assert.equal(flag("p/len_test.go", "len"), undefined);
  assert.equal(flag("p/p.go", "make"), true);
  assert.equal(flag("q/q.go", "new"), true);
});

test("predeclared names declared by the package keep their references; real ones are not extracted", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/decl.go": lines(
      "package p",
      "var nil = 7",
      "const true = 8",
      "const false = 9",
      "const iota = 10",
      "type error struct{ Code int }",
      "func (error) Describe() {}",
      "type string int",
      "var len = 3",
    ),
    "p/use.go": lines(
      "package p",
      "func Read() int { return nil + true + false + iota }",
      "func Typed(e error) { e.Describe(); _ = e.Code }",
      "func Convert(v int) string { return string(v) }",
      "func Value() int { n := len; return n }",
      "func Local() { nil := 1; _ = nil }",
    ),
    "q/q.go": lines(
      "package q",
      "func Real(v interface{}) bool { var e error; _ = e; return v == nil && true }",
    ),
    "t/t.go": lines(
      "package t",
      "func Plain(v interface{}) bool { return v == nil }",
    ),
    "t/t_test.go": lines(
      "package t",
      "var nil = 0",
      "func TestUse() int { return nil }",
    ),
  });
  const refs = (file) =>
    links
      .filter((link) => link.file === file && link.kind !== "contains")
      .map((link) => `${link.kind} ${link.at} -> ${link.target}`);
  const read = refs("p/use.go");
  for (const [name, kind] of [
    ["nil", "var"],
    ["true", "const"],
    ["false", "const"],
    ["iota", "const"],
  ])
    assert.ok(
      read.includes(`references ${name} -> p/decl.go:${kind}:${name}`),
      `${name}: ${read.join("; ")}`,
    );
  // Shadowed predeclared types and functions: one mechanism.
  assert.ok(
    read.includes("references error -> p/decl.go:struct:error"),
    read.join("; "),
  );
  assert.equal(
    call(links, "p/use.go", "e.Describe").target,
    "p/decl.go:method:(error).Describe",
  );
  assert.ok(
    read.includes("calls string -> p/decl.go:type:string"),
    read.join("; "),
  );
  assert.ok(
    read.includes("references len -> p/decl.go:var:len"),
    read.join("; "),
  );
  // Negative controls: a local `nil`, and packages that do not redeclare anything.
  assert.equal(
    read.filter((item) => item.startsWith("references nil")).length,
    1,
  );
  assert.deepEqual(refs("q/q.go"), []);
  // A test-file declaration shadows only for that package's test files.
  assert.deepEqual(refs("t/t.go"), []);
  assert.deepEqual(refs("t/t_test.go"), [
    "references nil -> t/t_test.go:var:nil",
  ]);
});
