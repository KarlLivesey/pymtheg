// SPDX-License-Identifier: MIT
// Go type identity in signatures (spec, "Type identity"): one canonical form,
// applied at every depth. Without the toolchain, identity only ANNOTATES:
// `implements` is never definite, and "different" never removes a member.
// Each case checks the annotation (`data.identity` on the non-definite
// `implements` link) and that the member stays in the dispatch set.
import assert from "node:assert/strict";
import { test } from "node:test";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const MOD = "module example.com/m\n\ngo 1.22\n";
const lines = (...items) => [...items, ""].join("\n");
const YES = "identical";
const NO = "different";
const UNKNOWN = "unknown";

// [label, want (interface side), have (type side), expected, options]
// options: iface/impl are extra lines on each side; other puts the type in
// another package.
const CASES = [
  ["func(int) vs func(a, b int)", "func(int)", "func(a, b int)", NO],
  ["equal arity", "func(int, int)", "func(a, b int)", YES],
  [
    "nested grouped parameters",
    "func(func(x, y int) (a, b string))",
    "func(func(int, int) (string, string))",
    YES,
  ],
  ["results arity", "func() (int, int)", "func() (a int)", NO],
  [
    "unexported field across packages",
    "struct{ x int }",
    "struct{ x int }",
    NO,
    { other: true },
  ],
  ["unexported field, same package", "struct{ x int }", "struct{ x int }", YES],
  [
    "exported field across packages",
    "struct{ X int }",
    "struct{ X int }",
    YES,
    { other: true },
  ],
  [
    "unexported interface method across packages",
    "interface{ m() }",
    "interface{ m() }",
    NO,
    { other: true },
  ],
  ["variadic vs slice", "...int", "[]int", NO],
  ["parameter and result names", "int) (err error", "n int) (error", YES],
  ["receive-only vs both", "<-chan int", "chan int", NO],
  ["send vs receive", "chan<- int", "<-chan int", NO],
  ["array lengths 4 and 0x4", "[4]int", "[0x4]int", YES],
  ["array lengths 4 and 5", "[4]int", "[5]int", NO],
  [
    "a constant length is not evaluated",
    "[N]int",
    "[N]int",
    UNKNOWN,
    { iface: ["const N = 4"] },
  ],
  ["field order", "struct{ a int; b string }", "struct{ b string; a int }", NO],
  ["grouped fields", "struct{ a, b int }", "struct{ a int; b int }", YES],
  [
    "embedded vs named field",
    "struct{ U }",
    "struct{ U U }",
    NO,
    { iface: ["type U struct{}"] },
  ],
  [
    "different tags",
    'struct{ a int `json:"a"` }',
    'struct{ a int `json:"b"` }',
    NO,
  ],
  [
    "one tag, two spellings",
    'struct{ a int `json:"a"` }',
    'struct{ a int "json:\\"a\\"" }',
    YES,
  ],
  [
    "interface method order",
    "interface{ A(); B() }",
    "interface{ B(); A() }",
    YES,
  ],
  [
    "embedded interface",
    "interface{ A(); B() }",
    "interface{ X; B() }",
    YES,
    { iface: ["type X interface{ A() }"] },
  ],
  ["any", "...any", "...interface{}", YES],
  ["byte", "byte", "uint8", YES],
  ["rune", "[]rune", "[]int32", YES],
  ["type A = B", "A", "B", YES, { iface: ["type B struct{}", "type A = B"] }],
  ["different basic types", "int", "int64", NO],
  [
    "same spelling, different packages",
    "x.T",
    "x.T",
    NO,
    {
      other: true,
      iface: ['import x "example.com/m/a"'],
      impl: ['import x "example.com/m/b"'],
    },
  ],
  [
    "two names, one package",
    "x.T",
    "y.T",
    YES,
    {
      other: true,
      iface: ['import x "example.com/m/a"'],
      impl: ['import y "example.com/m/a"'],
    },
  ],
  [
    "dot import",
    "a.R",
    "R",
    YES,
    {
      other: true,
      iface: ['import "example.com/m/a"'],
      impl: ['import . "example.com/m/a"'],
    },
  ],
  [
    "a shadowing int",
    "int",
    "int",
    NO,
    { other: true, impl: ["type int struct{}"] },
  ],
  [
    "same generic arguments",
    "G[int]",
    "G[int]",
    YES,
    { iface: ["type G[X any] struct{}"] },
  ],
  [
    "different generic arguments",
    "G[int]",
    "G[string]",
    NO,
    { iface: ["type G[X any] struct{}"] },
  ],
  [
    "external aliases (os.FileMode is fs.FileMode)",
    "os.FileMode",
    "fs.FileMode",
    UNKNOWN,
    { iface: ['import "os"'], impl: ['import "io/fs"'] },
  ],
  [
    "same external name",
    "os.FileMode",
    "os.FileMode",
    YES,
    { iface: ['import "os"'], impl: ['import "os"'] },
  ],
];

test("implements is definite exactly when every signature is identical by type identity", async () => {
  const pkg = (name) =>
    lines(`package ${name}`, "type T struct{}", "type R struct{}");
  const files = { "go.mod": MOD, "a/a.go": pkg("a"), "b/b.go": pkg("b") };
  for (const [index, [, want, have, , options = {}]] of CASES.entries()) {
    const typeFile = options.other ? `d${index}/t.go` : `c${index}/t.go`;
    files[`c${index}/i.go`] = lines(
      `package c${index}`,
      ...(options.iface ?? []),
      `type I${index} interface{ M${index}(${want}) }`,
      `func Use(x I${index}) { x.M${index}() }`,
    );
    files[typeFile] = lines(
      `package ${typeFile.split("/")[0]}`,
      ...(options.impl ?? []),
      `type T${index} struct{}`,
      `func (T${index}) M${index}(${have}) {}`,
    );
  }
  // A method of a generic type naming its type parameter.
  files["g/g.go"] = lines(
    "package g",
    "type I interface{ M(int) }",
    "func Use(x I) { x.M() }",
    "type S[P any] struct{}",
    "func (S[P]) M(P) {}",
  );
  // A type declared once per build (GOOS files): the same identity in each;
  // an alias among the alternatives may name anything.
  for (const [dir, other] of [
    ["v", "type R struct{}"],
    ["w", "type R = int"],
  ]) {
    files[`${dir}/i.go`] = lines(
      `package ${dir}`,
      `type I interface{ M${dir}(R) }`,
      `func Use(x I) { x.M${dir}() }`,
      "type T struct{}",
      `func (T) M${dir}(R) {}`,
    );
    files[`${dir}/r_linux.go`] = lines(`package ${dir}`, "type R struct{}");
    files[`${dir}/r_windows.go`] = lines(`package ${dir}`, other);
  }
  const { links } = await project(files);
  const variant = (dir) =>
    links.find(
      (link) => link.kind === "implements" && link.file === `${dir}/i.go`,
    )?.data.identity;
  assert.equal(variant("v"), "identical");
  assert.equal(variant("w"), UNKNOWN);
  for (const [index, [label, , , expected, options = {}]] of CASES.entries()) {
    const typeFile = options.other ? `d${index}/t.go` : `c${index}/t.go`;
    const link = links.find(
      (item) =>
        item.kind === "implements" &&
        item.file === typeFile &&
        item.targetName === `I${index}`,
    );
    assert.ok(link, `${label}: the type is never excluded by identity`);
    assert.equal(link.data.identity, expected, label);
    assert.equal(
      link.target,
      expected === "identical" ? `c${index}/i.go:interface:I${index}` : null,
      label,
    );
    assert.equal(
      call(links, `c${index}/i.go`, `x.M${index}`).target,
      `c${index}/i.go:method:I${index}.M${index}`,
      label,
    );
  }
  // A type parameter in the signature: not proven, so not definite.
  const generic = links.find(
    (link) => link.kind === "implements" && link.file === "g/g.go",
  );
  assert.equal(generic?.data.identity, UNKNOWN);
  assert.equal(generic?.target, null);
});
