// SPDX-License-Identifier: MIT
// The Go toolchain route's decisions on their own (toolchain-route.ts):
// a go/types fact on a link against the source-only decision, the note for a
// library target from a fact, and the toolchain's `implements` pairs. Built
// from hand-made symbols and files; no `go` is needed. The end-to-end route
// is covered by graph-go-toolchain*.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ToolchainRoute } from "../dist/graph/languages/go/toolchain-route.js";
import { DISPATCH_LIMIT } from "../dist/graph/languages/go/decision.js";

const symbol = (id, file, kind, name, start, end, data) => ({
  id,
  file,
  kind,
  name,
  identity: `${kind}:${name}`,
  key: `${kind}:${start}:${name}`,
  module: "go",
  range: { start, end },
  ...(data ? { data } : {}),
});
const file = (path, toolchain, links = [], module = "go") => ({
  path,
  module,
  result: {
    status: "parsed",
    diagnostics: [],
    links,
    ...(toolchain ? { data: { toolchain } } : {}),
  },
});
const link = (tc, extra = {}) => ({
  id: "l",
  file: "a.go",
  kind: "calls",
  targetName: "x",
  data: tc ? { tc } : {},
  ...extra,
});
const route = (symbols, files = []) =>
  new ToolchainRoute(
    new Map(symbols.map((item) => [item.id, item])),
    files,
    "go",
  );

// a.go: package p (directory "p"), type T (10–60) with method M (20–40);
// a shadowing local named M in a smaller range (25–30); b.go: interface I
// (0–50) with interface method M (10–20), and implementations in c.go.
const pkg = symbol("s:pkg", "p/a.go", "package", "p", 0, 1, { directory: "p" });
const pkgTest = symbol("s:pkgt", "p/a_test.go", "package", "p_test", 0, 1, {
  directory: "p",
});
const T = symbol("s:T", "a.go", "struct", "T", 10, 60);
const M = symbol("s:M", "a.go", "method", "M", 20, 40);
const inner = symbol("s:inner", "a.go", "function", "M", 25, 30);
const I = symbol("s:I", "b.go", "interface", "I", 0, 50);
const IM = symbol("s:IM", "b.go", "method", "M", 10, 20, { interface: true });
const CM = symbol("s:CM", "c.go", "method", "M", 5, 15);
const OM = symbol("s:OM", "other.go", "method", "M", 5, 15);
const all = [pkg, pkgTest, T, M, inner, I, IM, CM, OM];

test("no fact: the source-only decision stands", () => {
  assert.equal(
    route(all).decide(link(undefined), { ids: [], definite: false }),
    undefined,
  );
});

test("an import fact names the one non-test package of its directory", () => {
  const r = route(all);
  assert.deepEqual(r.decide(link({ dir: "p" }), { ids: [], definite: false }), {
    ids: ["s:pkg"],
    definite: true,
    toolchain: "definite",
    from: "unresolved",
  });
  // A different definite source target is kept as sourceOnly.
  assert.deepEqual(
    r.decide(link({ dir: "p" }), { ids: ["s:T"], definite: true }),
    {
      ids: ["s:pkg"],
      definite: true,
      toolchain: "definite",
      from: "definite",
      sourceOnly: "a.go:struct:T",
    },
  );
  // The root directory is written "." by the helper and "" on the symbol.
  const root = symbol("s:root", "main.go", "package", "main", 0, 1, {
    directory: "",
  });
  assert.deepEqual(
    route([root]).decide(link({ dir: "." }), { ids: [], definite: false })?.ids,
    ["s:root"],
  );
  // No package, or more than one: undecided.
  assert.equal(
    r.decide(link({ dir: "q" }), { ids: [], definite: false }),
    undefined,
  );
  const twin = symbol("s:twin", "p/b.go", "package", "p", 0, 1, {
    directory: "p",
  });
  assert.equal(
    route([...all, twin]).decide(link({ dir: "p" }), {
      ids: [],
      definite: false,
    }),
    undefined,
  );
});

test("a position fact picks the narrowest symbol of that name around it", () => {
  const r = route(all);
  // Offset 27 is inside M (20–40) and the smaller local M (25–30).
  assert.deepEqual(
    r.decide(link({ at: ["a.go", 27, "M"] }), {
      ids: ["s:a", "s:b"],
      definite: false,
    }),
    {
      ids: ["s:inner"],
      definite: true,
      toolchain: "definite",
      from: "candidates",
    },
  );
  // Whatever order the build lists them in.
  assert.equal(
    route([inner, M]).decide(link({ at: ["a.go", 27, "M"] }), {
      ids: [],
      definite: false,
    })?.ids[0],
    "s:inner",
  );
  assert.equal(
    r.decide(link({ at: ["a.go", 35, "M"] }), { ids: [], definite: false })
      ?.ids[0],
    "s:M",
  );
  // The same target as the source's: no sourceOnly.
  assert.deepEqual(
    r.decide(link({ at: ["a.go", 35, "M"] }), {
      ids: ["s:M", "s:M"],
      definite: true,
    }),
    {
      ids: ["s:M"],
      definite: true,
      toolchain: "definite",
      from: "definite",
    },
  );
  // Failed source: recorded as invalid, never as a disagreement.
  assert.deepEqual(
    r.decide(link({ at: ["a.go", 35, "M"] }), {
      ids: ["s:T"],
      definite: true,
      invalid: ["x.go"],
    }),
    {
      ids: ["s:M"],
      definite: true,
      toolchain: "definite",
      from: "invalid",
    },
  );
  // Declared where the graph has no symbol (a failed file): undecided.
  assert.equal(
    r.decide(link({ at: ["gone.go", 3, "M"] }), { ids: [], definite: false }),
    undefined,
  );
  // A method value naming an interface method in a source dispatch set: undecided.
  assert.equal(
    r.decide(link({ at: ["b.go", 12, "M"] }), {
      ids: ["s:CM"],
      definite: false,
      dispatch: true,
    }),
    undefined,
  );
});

test("an interface call with its implementer list is a verified set", () => {
  const files = [
    file("other.go", { status: "outside-configuration" }),
    file("c.go"),
  ];
  const r = route(all, files);
  const fact = { c: "iface", at: ["b.go", 12, "M"], d: [["c.go", 7, "M"]] };
  // Source members outside this configuration are kept; others are dropped.
  assert.deepEqual(
    r.decide(link(fact), {
      ids: ["s:OM", "s:M"],
      definite: false,
      dispatch: true,
    }),
    {
      ids: ["s:IM", "s:CM", "s:OM"],
      definite: false,
      dispatch: true,
      limit: DISPATCH_LIMIT,
      open: ["external-implementers-possible"],
      toolchain: "verified",
      from: "candidates",
    },
  );
  // Without the list (universe with errors): undecided.
  assert.equal(
    r.decide(link({ c: "iface", at: ["b.go", 12, "M"] }), {
      ids: [],
      definite: false,
    }),
    undefined,
  );
  // A listed method outside the graph, or itself an interface method: undecided.
  for (const d of [[["gone.go", 1, "M"]], [["b.go", 12, "M"]]])
    assert.equal(
      r.decide(link({ c: "typeparam", at: ["b.go", 12, "M"], d }), {
        ids: [],
        definite: false,
      }),
      undefined,
    );
});

test("an external or builtin fact withdraws only a project target or a failure", () => {
  const r = route(all);
  assert.deepEqual(
    r.decide(link({ ext: "fmt.Println" }), { ids: ["s:M"], definite: true }),
    {
      ids: [],
      definite: false,
      toolchain: "external",
      from: "definite",
      sourceOnly: "a.go:method:M",
    },
  );
  assert.deepEqual(
    r.decide(link({ b: true }), {
      ids: [],
      definite: false,
      invalid: ["x.go"],
    }),
    {
      ids: [],
      definite: false,
      toolchain: "external",
      from: "invalid",
    },
  );
  assert.equal(
    r.decide(link({ ext: "fmt.Println" }), {
      ids: ["s:M", "s:CM"],
      definite: false,
    }),
    undefined,
  );
  assert.equal(
    r.decide(link({ b: true }), { ids: [], definite: false }),
    undefined,
  );
});

test("the library note records what the source-only route decided", () => {
  const r = route(all);
  assert.deepEqual(r.libraryNote({ ids: ["s:M", "s:M"], definite: true }), {
    upgrade: "library",
    from: "definite",
    sourceOnly: "a.go:method:M",
  });
  // A definite target the build does not know is described by its id.
  assert.deepEqual(r.libraryNote({ ids: ["s:gone"], definite: true }), {
    upgrade: "library",
    from: "definite",
    sourceOnly: "s:gone",
  });
  assert.deepEqual(r.libraryNote({ ids: ["s:M"], definite: false }), {
    upgrade: "library",
    from: "unresolved",
  });
  assert.deepEqual(r.libraryNote({ ids: ["s:M", "s:CM"], definite: false }), {
    upgrade: "library",
    from: "candidates",
  });
  assert.deepEqual(
    r.libraryNote({ ids: ["s:M"], definite: true, invalid: ["x.go"] }),
    { upgrade: "library", from: "invalid" },
  );
  assert.deepEqual(r.libraryNote({ ids: [], definite: false }), {
    upgrade: "library",
    from: "unresolved",
  });
});

test("symbols indexed after construction are seen (the resolver indexes later)", () => {
  const symbols = new Map();
  const r = new ToolchainRoute(symbols, [], "go");
  symbols.set(M.id, M);
  assert.equal(
    r.decide(link({ at: ["a.go", 35, "M"] }), { ids: [], definite: false })
      ?.ids[0],
    "s:M",
  );
});

const implementsLink = (type, iface, extra = {}) => ({
  key: `implements:${type.key}:${iface.id}`,
  file: type.file,
  sourceId: type.id,
  kind: "implements",
  targetName: iface.name,
  range: type.range,
  data: { structural: true, interfaceId: iface.id },
  ...extra,
});

test("implements: the toolchain's pairs replace source-only links it can judge", () => {
  const G = symbol("s:G", "a.go", "struct", "G", 70, 90, { generic: true });
  const O = symbol("s:O", "other.go", "struct", "O", 20, 30);
  const files = [
    file("a.go", {
      universe: true,
      implements: [
        [12, "b.go", 3, "pointer"],
        [12, "b.go", 3, "value"],
      ],
    }),
    file("other.go", { status: "outside-configuration" }),
    // Another module's facts are not this build's.
    file(
      "x.ts",
      { universe: true, implements: [[1, "b.go", 3, "value"]] },
      [],
      "typescript",
    ),
  ];
  const r = route([...all, G, O], files);
  const added = [
    { key: "contains:x", kind: "contains" },
    implementsLink(T, I),
    implementsLink(G, I),
    implementsLink(O, I),
  ];
  r.implementsLinks(added);
  assert.deepEqual(added, [
    { key: "contains:x", kind: "contains" },
    // A generic type or interface: the toolchain does not list it; kept.
    implementsLink(G, I),
    // Outside this configuration: kept, and marked source-only.
    implementsLink(O, I, {
      data: {
        structural: true,
        interfaceId: "s:I",
        toolchain: { origin: "source-only", reason: "outside-configuration" },
      },
    }),
    // The toolchain's pair (the first of two for the same type and interface).
    {
      key: `implements:${T.key}:s:I`,
      file: "a.go",
      sourceId: "s:T",
      kind: "implements",
      targetName: "I",
      range: T.range,
      targetId: "s:I",
      data: { pointerReceiver: true, origin: "toolchain" },
    },
  ]);
});

test("implements: without a universe free of errors the source-only links stand", () => {
  const files = [file("a.go", { implements: [[12, "b.go", 3, "value"]] })];
  const added = [implementsLink(T, I)];
  route(all, files).implementsLinks(added);
  assert.deepEqual(added, [implementsLink(T, I)]);
  // Only the module's own files say whether the universe was clean.
  const other = [file("x.ts", { universe: true }, [], "typescript")];
  route(all, other).implementsLinks(added);
  assert.deepEqual(added, [implementsLink(T, I)]);
});

test("implements: a pair names the narrowest type around each offset", () => {
  // A function-local type inside T's range, listed after it.
  const L = symbol("s:L", "a.go", "struct", "L", 11, 14);
  const files = [
    file("a.go", { universe: true, implements: [[12, "b.go", 3, "value"]] }),
  ];
  for (const symbols of [
    [...all, L],
    [L, ...all],
  ]) {
    const added = [];
    route(symbols, files).implementsLinks(added);
    assert.deepEqual(
      added.map((item) => [item.sourceId, item.targetId]),
      [["s:L", "s:I"]],
    );
  }
});
