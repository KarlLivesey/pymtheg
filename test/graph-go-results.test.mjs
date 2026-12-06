// SPDX-License-Identifier: MIT
// C-8: member links through call results of checkout functions and methods,
// pointer conversions, and packages of local modules (a bare `..` replace, a
// module under a dot directory, packages under testdata). Fixtures follow
// real corpus shapes (cilium/ebpf `fd.Dup()` then `fd.File`, pebble
// `var _ Writer = (*Batch)(nil)`, gopls `replace golang.org/x/tools => ..`,
// cli/cli's `.github/skills/cli-exercise/tool` module).
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const at = (links, file, text, kind) => {
  const found = links.filter(
    (link) =>
      link.file === file &&
      (kind
        ? link.kind === kind
        : link.kind === "calls" || link.kind === "references") &&
      link.at === text,
  );
  assert.equal(found.length, 1, `${file} ${text}: ${JSON.stringify(found)}`);
  return found[0];
};

test("results of checkout constructors and methods, multi-value, chained and stored in fields", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "sys/fd.go": lines(
      "package sys",
      "type FD struct{ Raw int }",
      "func NewFD(v int) (*FD, error) { return &FD{Raw: v}, nil }",
      "func (fd *FD) Dup() (*FD, error) { return fd, nil }",
      "func (fd *FD) File(name string) string { return name }",
      "func (fd *FD) Self() *FD { return fd }",
    ),
    "link/perf_event.go": lines(
      "package link",
      'import "example.com/m/sys"',
      "type perfEvent struct{ fd *sys.FD }",
      "type perfEventIoctl struct{ *perfEvent }",
      "type holder struct{ made *sys.FD }",
      "func (pi *perfEventIoctl) PerfEvent() string {",
      "\tfd, err := pi.fd.Dup()",
      "\tif err != nil {",
      '\t\treturn ""',
      "\t}",
      '\treturn fd.File("perf-event")',
      "}",
      "func open() int {",
      "\tfd, _ := sys.NewFD(1)",
      "\th := holder{made: fd}",
      '\t_ = h.made.File("x")',
      "\treturn fd.Self().Self().Raw",
      "}",
    ),
  });
  const target = (text) => at(links, "link/perf_event.go", text).target;
  assert.equal(target("pi.fd.Dup"), "sys/fd.go:method:(*FD).Dup");
  assert.equal(target("fd.File"), "sys/fd.go:method:(*FD).File");
  assert.equal(target("h.made.File"), "sys/fd.go:method:(*FD).File");
  assert.equal(target("fd.Self().Self"), "sys/fd.go:method:(*FD).Self");
  assert.equal(target("fd.Self().Self().Raw"), "sys/fd.go:field:FD.Raw");
});

test("pointer conversions link to the type, and a method on the converted value resolves", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "db.go": lines("package pebble", "type Writer interface{ Apply() }"),
    "batch.go": lines(
      "package pebble",
      'import "example.com/m/internal/base"',
      'import "go/ast"',
      "type Batch struct{ n int }",
      "func (b *Batch) Apply() {}",
      "var _ Writer = (*Batch)(nil)",
      "var _ = (*base.Key)(nil)",
      "func use(p any, fp *func()) {",
      "\t(*Batch)(nil).Apply()",
      "\t_ = (*base.Key)(nil).Len()",
      "\t(*fp)()",
      "\t_ = (*ast.CallExpr)(nil)",
      "\t_ = (*byte)(nil)",
      "}",
    ),
    "internal/base/key.go": lines(
      "package base",
      "type Key struct{}",
      "func (*Key) Len() int { return 0 }",
    ),
  });
  const calls = links.filter(
    (link) => link.file === "batch.go" && link.kind === "calls",
  );
  const named = (text) => calls.filter((link) => link.at === text);
  assert.deepEqual(
    named("*Batch").map((link) => link.target),
    ["batch.go:struct:Batch", "batch.go:struct:Batch"],
  );
  assert.deepEqual(
    named("*base.Key").map((link) => link.target),
    ["internal/base/key.go:struct:Key", "internal/base/key.go:struct:Key"],
  );
  assert.equal(
    at(links, "batch.go", "(*Batch)(nil).Apply").target,
    "batch.go:method:(*Batch).Apply",
  );
  assert.equal(
    at(links, "batch.go", "(*base.Key)(nil).Len").target,
    "internal/base/key.go:method:(*Key).Len",
  );
  // A library type: named as `ast.CallExpr(x)` would name it.
  assert.deepEqual(at(links, "batch.go", "*ast.CallExpr", "calls").libraries, [
    {
      ecosystem: "go-std",
      unit: "go/ast",
      symbol: "CallExpr",
      evidence: "import-binding",
    },
  ]);
  // A predeclared type is not linked, as in `byte(x)`.
  assert.deepEqual(named("*byte"), []);
  // Dereferencing a pointer to a func value is a call, not a conversion.
  const deref = at(links, "batch.go", "*fp", "calls");
  assert.equal(deref.target, null);
  assert.deepEqual(deref.candidates, []);
});

test("call results: an interface result calls its method; type parameter, external and unknown results are not definite", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "q/q.go": lines(
      "package q",
      'import "bytes"',
      "type Getter interface{ Get() int }",
      "type A struct{}",
      "func (A) Get() int { return 1 }",
      "type B struct{}",
      "func (B) Get() int { return 2 }",
      "func Make() Getter { return A{} }",
      "func Pick[T any](v T) T { return v }",
      "type Box[T any] struct{ v T }",
      "func (b Box[T]) Value() T { return b.v }",
      "func Buf() *bytes.Buffer { return nil }",
      "func Use(f func() A, b Box[A]) {",
      "\t_ = Make().Get()",
      "\t_ = Pick(A{}).Get()",
      "\t_ = b.Value().Get()",
      "\t_ = Buf().Len()",
      "\t_ = f().Get()",
      "}",
    ),
  });
  const get = (text) => at(links, "q/q.go", text);
  // Interface-typed result: the interface method.
  assert.equal(get("Make().Get").target, "q/q.go:method:Getter.Get");
  // Type-parameter results are not instantiated: unresolved.
  for (const text of ["Pick(A{}).Get", "b.Value().Get"]) {
    const link = get(text);
    assert.equal(link.target, null, text);
  }
  // A standard-library result: unresolved, no candidates.
  assert.equal(get("Buf().Len").target, null);
  assert.deepEqual(get("Buf().Len").candidates, []);
  // A func-typed parameter's result is its written type.
  assert.equal(get("f().Get").target, "q/q.go:method:(A).Get");
});

test("pointer conversions keep their indirection: an alias or a defined type of a pointer, and two stars, have no members", async () => {
  const { links } = await project({
    "go.mod": MOD,
    "p/p.go": lines(
      "package p",
      "type T struct{ F int }",
      "func (*T) M() {}",
      "type Alias = *T",
      "type Again = Alias",
      "type P *T",
      "func Use() {",
      "	(*T)(nil).M()",
      "	(*Alias)(nil).M()",
      "	(*Again)(nil).M()",
      "	(*P)(nil).M()",
      "	(**T)(nil).M()",
      "}",
    ),
  });
  assert.equal(
    at(links, "p/p.go", "(*T)(nil).M").target,
    "p/p.go:method:(*T).M",
  );
  for (const text of [
    "(*Alias)(nil).M",
    "(*Again)(nil).M",
    "(*P)(nil).M",
    "(**T)(nil).M",
  ]) {
    const link = at(links, "p/p.go", text);
    assert.equal(link.target, null, text);
    assert.deepEqual(link.candidates, [], text);
  }
  // The conversion itself still names the type written.
  assert.equal(
    at(links, "p/p.go", "*Alias", "calls").target,
    "p/p.go:alias:Alias",
  );
  assert.equal(at(links, "p/p.go", "**T", "calls").target, "p/p.go:struct:T");
});
