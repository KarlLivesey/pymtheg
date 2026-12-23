// SPDX-License-Identifier: MIT
// W2-S: Go shapes the vendored grammar (tree-sitter-go v0.25.0 + PRs #202,
// #198 and Pymtheg's empty-statement patch) reads, and the ones that still
// cannot be read. The fixtures under
// test/fixtures/graph-go/grammar are real Go modules (`go vet` accepts them).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import go from "../dist/graph/languages/go/index.js";
import { call, project } from "./fixtures/graph-go/harness.mjs";

const fixture = new URL("./fixtures/graph-go/grammar/", import.meta.url)
  .pathname;
const read = (subdirectory) => {
  const files = { "go.mod": readFileSync(join(fixture, "go.mod"), "utf8") };
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".go"))
        files[relative(fixture, path)] = readFileSync(path, "utf8");
    }
  };
  walk(join(fixture, subdirectory));
  return files;
};
const symbolsOf = (symbols, file) =>
  symbols
    .filter(
      (symbol) =>
        symbol.file === file && !["file", "package"].includes(symbol.kind),
    )
    .map((symbol) => `${symbol.kind}:${symbol.identity}`)
    .sort();

test("Go 1.26 builtin new(expr): the file is read and the result points at the value's type", async () => {
  const { report, symbols, links } = await project(read("fixed/newexpr"));
  assert.deepEqual(report.failed, []);
  const file = "fixed/newexpr/newexpr.go";
  assert.deepEqual(
    symbolsOf(symbols, file),
    [
      "function:Conv",
      "function:Greet",
      "function:Typed",
      "function:Use",
      "method:(S).M",
      "type:S",
      "var:P",
    ].sort(),
  );
  // new(S(v)) and new(S) both give a pointer to S.
  assert.equal(call(links, file, "p.M").target, `${file}:method:(S).M`);
  assert.equal(call(links, file, "q.M").target, `${file}:method:(S).M`);
  // The builtin itself: flagged, no target.
  const builtins = links.filter(
    (link) => link.kind === "calls" && link.at === "new",
  );
  assert.equal(builtins.length, 6);
  for (const link of builtins) {
    assert.equal(link.target, null);
    assert.equal(link.data.builtin, true);
  }
});

test("user-declared new and make called with values resolve to the declarations", async () => {
  const { report, links } = await project({
    ...read("fixed/usernew"),
    ...read("fixed/usermake"),
  });
  assert.deepEqual(report.failed, []);
  const userNew = links.filter(
    (link) => link.kind === "calls" && link.at === "new",
  );
  assert.equal(userNew.length, 2);
  for (const link of userNew) {
    assert.equal(link.target, "fixed/usernew/usernew.go:function:new");
    assert.equal(link.data.builtin, undefined);
  }
  assert.equal(
    call(links, "fixed/usernew/usernew.go", "t.Close").target,
    "fixed/usernew/usernew.go:method:(*T).Close",
  );
  const makes = links.filter(
    (link) => link.kind === "calls" && link.at === "make",
  );
  assert.equal(makes.length, 2);
  // In source order: package-level make(1, 2) is the package's func; inside
  // Build, make is the parameter (a value, no target, not the builtin).
  assert.deepEqual(
    makes.map((link) => link.target),
    ["fixed/usermake/usermake.go:function:make", null],
  );
  const parameterCall = makes.find((link) => link.target === null);
  assert.equal(parameterCall.data.builtin, undefined);
});

test("Go 1.27 generic methods: declared, called, and their type parameters scoped", async () => {
  const { report, symbols, links } = await project(read("fixed/genericmethod"));
  assert.deepEqual(report.failed, []);
  const file = "fixed/genericmethod/genericmethod.go";
  const map = symbols.find((symbol) => symbol.identity === "(T).Map");
  const get = symbols.find((symbol) => symbol.identity === "(*T).Get");
  assert.equal(map.data.generic, true);
  assert.equal(get.data.generic, true);
  // Inferred type arguments: a plain method call.
  assert.equal(call(links, file, "p.Get").target, `${file}:method:(*T).Get`);
  const maps = links.filter(
    (link) => link.kind === "calls" && link.at === "t.Map",
  );
  assert.equal(maps.length, 2);
  // `t.Map(C{})` resolves; `t.Map[C](C{})` is read by the grammar as a
  // conversion to a package-qualified generic type, so it stays unresolved
  // (a known limit, never a wrong target).
  assert.deepEqual(
    maps.map((link) => link.target),
    [`${file}:method:(T).Map`, null],
  );
  // The method's own `U` is its type parameter, not the package type U: no
  // reference to U and no definite call into (U).Close.
  const references = links.filter(
    (link) => link.kind === "references" && link.target === `${file}:struct:U`,
  );
  assert.deepEqual(references, []);
  assert.equal(call(links, file, "u.Close").target, null);
});

test("a generic method is not an implementer; a generic type's plain method is", async () => {
  const { report, links } = await project(read("fixed/genericiface"));
  assert.deepEqual(report.failed, []);
  const file = "fixed/genericiface/genericiface.go";
  const implementers = links
    .filter(
      (link) => link.kind === "implements" && link.targetName === "Mapper",
    )
    .map((link) => link.at.split(/[\s[]/)[0])
    .sort();
  // `at` is the implementing type's spec; Box is not among them.
  assert.deepEqual(implementers, ["Gen", "Plain"]);
  assert.equal(call(links, file, "m.Map").target, `${file}:method:Mapper.Map`);
});

test("empty statements on one line and long lists of names are read", async () => {
  const names = "fixed/names/names.go";
  const scopes = "fixed/scopes/scopes.go";
  const { report, symbols, links } = await project({
    ...read("fixed/emptyblock"),
    ...read("fixed/emptybody"),
    ...read("fixed/emptyfunclit"),
    [names]: `package names

const Low, High = 1, 2

type T struct{}

func (T) M() {}

type F func(a, b, c, d, e, f, g, h, i, j, k T)

func Eleven(a, b, c, d, e, f, g, h, i, j, k T) { a.M() }
`,
    // Names of a signature that are types of the package as well: in scope
    // in the body only.
    [scopes]: `package scopes

type status int

func (status) Valid() bool { return true }

func Import(status, id, name, email, street, city, region, zip, country, phone string, long status) bool {
	return long.Valid()
}

func Next(status string, next status) (status, error) { return next.Valid(), nil }

func Named(status string) (named status) { named.Valid(); return }

type R struct{}

func (status R) Method(param status) status { param.Valid(); return 0 }

var Literal = func(status string, literal status) status { literal.Valid(); return 0 }

func Body(status string) { status.Valid() }

var Held interface{ Put(status string, take func(status int)) }
`,
  });
  assert.deepEqual(symbolsOf(symbols, names), [
    "const:High",
    "const:Low",
    "function:Eleven",
    "method:(T).M",
    "struct:T",
    "type:F",
  ]);
  // Every name is a parameter of type T, none a type of its own.
  assert.equal(call(links, names, "a.M").target, `${names}:method:(T).M`);
  assert.deepEqual(
    links
      .filter((link) => link.file === names && link.kind === "references")
      .map((link) => link.at),
    ["T", "T"],
  );
  for (const value of ["long", "next", "named", "param", "literal"])
    assert.equal(
      call(links, scopes, `${value}.Valid`).target,
      `${scopes}:method:(status).Valid`,
    );
  assert.equal(call(links, scopes, "status.Valid").target, null);
  // Each written type of a signature, and none of the names.
  assert.equal(
    links.filter(
      (link) =>
        link.file === scopes &&
        link.kind === "references" &&
        link.at === "status" &&
        link.target === `${scopes}:type:status`,
    ).length,
    8,
  );
  assert.deepEqual(report.failed, []);
  for (const name of ["emptyblock", "emptybody", "emptyfunclit"])
    assert.equal(
      call(links, `fixed/${name}/${name}.go`, "G").target,
      `fixed/${name}/${name}.go:function:G`,
    );
});

test("remaining gaps still fail the file honestly", async () => {
  const { report, symbols, links } = await project(read("remaining"));
  // A non-BMP identifier on web-tree-sitter's 5,119-unit chunk boundary.
  assert.deepEqual(report.failed, ["remaining/chunkboundary/chunkboundary.go"]);
  for (const path of report.failed) {
    assert.deepEqual(
      symbols.filter((symbol) => symbol.file === path),
      [],
    );
    assert.deepEqual(
      links.filter((link) => link.file === path),
      [],
    );
  }
  // No final newline after the last `}` or `)`: the grammar reports only a
  // zero-width missing terminator at end of file, which the module (as on
  // main) does not treat as an error; Go accepts these files and the tree is
  // complete, so they are read.
  assert.deepEqual(
    symbolsOf(symbols, "remaining/nonewlinebrace/nonewlinebrace.go"),
    ["field:T.A", "struct:T"],
  );
  assert.deepEqual(
    symbolsOf(symbols, "remaining/nonewlineparen/nonewlineparen.go"),
    ["const:A"],
  );
});

const APPENDS = ' +\n\t"\\x00" /* descriptor bytes */ + `raw`'.repeat(350);

test("Go indexes long descriptor concatenations and retains operand links", async () => {
  const file = "p/descriptor.go";
  const source = [
    "package p",
    `const Descriptor = "header"${APPENDS}`,
    'func first() string { return "first" }',
    'func second() string { return "second" }',
    `func Joined(first func() string) string { return first() + second()${APPENDS} }`,
    "",
  ].join("\n");
  const parsed = await go.parse({ path: file, text: source });
  assert.equal(parsed.status, "clean");
  const joined = parsed.symbols.find((symbol) => symbol.name === "Joined");
  assert.ok(joined);
  assert.deepEqual(
    parsed.links
      .filter((link) => link.kind === "calls" && link.sourceKey === joined.key)
      .map((link) => source.slice(link.range.start, link.range.end)),
    ["first", "second"],
  );
  const { report, links } = await project({
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    [file]: source,
    "p/use.go":
      "package p\nfunc Use() string { return Descriptor + Joined(first) }\n",
  });
  assert.deepEqual(report.failed, []);
  const local = call(links, file, "first");
  assert.equal(local.target, null);
  assert.equal(local.data.reason, "local");
  assert.equal(call(links, file, "second").target, `${file}:function:second`);
  assert.equal(
    call(links, "p/use.go", "Joined").target,
    `${file}:function:Joined`,
  );
});
