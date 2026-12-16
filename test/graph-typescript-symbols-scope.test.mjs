// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.ts";
import * as graphStore from "../dist/graph/store.js";

const libraryTarget = (link) => {
  assert.equal(
    link.resolution,
    "library",
    `${link.targetName} ${JSON.stringify(link.data)}`,
  );
  assert.equal(link.libraries.length, 1);
  const target = { ...link.libraries[0] };
  delete target.id;
  return target;
};

test("recorded generic references identify their owner and the precise binding", async () => {
  // Hono's HandlerInterface overload defaults I3 to I & I2 (src/types.ts:659).
  const source = [
    "type Input = { value?: string };",
    "interface HandlerInterface {",
    "  <I extends Input, I2 extends Input = I, I3 extends Input = I & I2>(fn: (input: I3) => void): void;",
    "}",
    "function identity<T extends Input>(value: T): T {",
    "  function inner<T>(value: T): T { return value; }",
    "  const result: T = inner(value);",
    "  return result;",
    "}",
  ].join("\n");
  await project({ "generics.ts": source }, async (graph, report) => {
    clean(report);
    const i = source.indexOf("I extends");
    const t = source.indexOf("T extends");
    const inner = source.indexOf("T>(value", t + 1);
    const refs = graph
      .links("generics.ts", "T", "references")
      .sort((a, b) => a.range.start - b.range.start);
    assert.deepEqual(
      refs.map((ref) => [
        graph.target(ref),
        ref.data.localBinding?.name,
        ref.data.localBinding?.start,
        ref.data.localBinding?.end,
      ]),
      [
        ["generics.ts#identity", "T", t, t + 1],
        ["generics.ts#identity", "T", t, t + 1],
        ["generics.ts#identity.[local].inner", "T", inner, inner + 1],
        ["generics.ts#identity.[local].inner", "T", inner, inner + 1],
        ["generics.ts#identity", "T", t, t + 1],
      ],
    );
    assert.equal(graphStore.findSymbols(graph.store, { name: "T" }).length, 0);
    assert.deepEqual(
      graph
        .links("generics.ts", "I", "references")
        .map((ref) => [graph.target(ref), ref.data.localBinding]),
      [
        ["generics.ts#HandlerInterface", { name: "I", start: i, end: i + 1 }],
        ["generics.ts#HandlerInterface", { name: "I", start: i, end: i + 1 }],
      ],
    );
  });
});

test("lexical references and calls use the declaration in the checker's scope", async () => {
  // A small version of the nested submitNewProject call in CommandPalette.tsx.
  const source = [
    'import { shadow } from "./outer";',
    "export const Panel = class Inner { static copy() { return Inner; } };",
    "export function CommandPalette(callback: () => void, { project }: { project: string }) {",
    "  const title = project;",
    "  type Title = typeof title;",
    "  type Callback = typeof callback;",
    "  const submitNewProject = () => title;",
    "  let render = function () { return submitNewProject(); };",
    "  render();",
    "  { function helper() {} helper(); }",
    "  { function helper() {} helper(); }",
    "  class Dialog {}",
    "  enum Mode { Default }",
    "  const options: Mode = 0;",
    "  new Dialog();",
    "  callback();",
    "  void callback;",
    "  const shadow = () => {};",
    "  shadow();",
    "  let unstable = () => {};",
    "  if (title) ({ unstable } = { unstable: callback });",
    "  unstable();",
    "  let alias = render;",
    "  if (title) alias = callback;",
    "  alias();",
    "  return { render, options };",
    "}",
  ].join("\n");
  await project(
    {
      "outer.ts": "export function shadow() {}",
      "use.ts": source,
      "pass.ts":
        'import { shadow } from "./outer";\nexport const all = [1].map(shadow);',
      "outer.cjs": "exports.shadow = function shadow() {};",
      "use.cjs": [
        'const { shadow } = require("./outer.cjs");',
        "function run() { const shadow = () => {}; shadow(); }",
        "exports.run = run;",
      ].join("\n"),
    },
    async (graph, report) => {
      clean(report);
      const target = (name, kind) =>
        graph.target(graph.link("use.ts", name, kind));
      assert.equal(
        target("submitNewProject", "calls"),
        "use.ts#CommandPalette.[local].submitNewProject",
      );
      assert.equal(
        target("render", "calls"),
        "use.ts#CommandPalette.[local].render",
      );
      assert.equal(
        target("Dialog", "calls"),
        "use.ts#CommandPalette.[local].Dialog",
      );
      assert.equal(
        target("Mode", "references"),
        "use.ts#CommandPalette.[local].Mode",
      );
      assert.equal(
        target("render", "references"),
        "use.ts#CommandPalette.[local].render",
      );
      const inner = graph.link("use.ts", "Inner", "references");
      assert.equal(inner.range.start, source.lastIndexOf("Inner"));
      assert.equal(graph.target(inner), "use.ts#Panel");
      // An imported function named as a value links to its declaration.
      assert.equal(
        graph.target(graph.link("pass.ts", "shadow", "references")),
        "outer.ts#shadow",
      );
      // A plain local is no symbol; a called parameter or local is a leaf one.
      for (const name of ["project", "title"]) {
        assert.deepEqual(
          graphStore.findSymbols(graph.store, { file: "use.ts", name }),
          [],
        );
      }
      assert.deepEqual(graph.links("use.ts", "project", "references"), []);
      for (const [name, start] of [
        ["title", source.indexOf("title =")],
        ["callback", source.indexOf("callback:")],
      ]) {
        const [reference, ...rest] = graph
          .links("use.ts", name, "references")
          .filter((link) => link.data.typeof);
        assert.equal(rest.length, 0);
        assert.equal(graph.target(reference), "use.ts#CommandPalette");
        assert.deepEqual(reference.data.localBinding, {
          name,
          start,
          end: start + name.length,
        });
      }
      // `void callback`: a called parameter named as a value.
      assert.deepEqual(
        graph
          .links("use.ts", "callback", "references")
          .filter((link) => !link.data.typeof)
          .map((link) => graph.target(link)),
        ["use.ts#CommandPalette.[param].callback"],
      );
      assert.equal(
        target("callback", "calls"),
        "use.ts#CommandPalette.[param].callback",
      );
      assert.equal(
        target("alias", "calls"),
        "use.ts#CommandPalette.[local].alias",
      );
      for (const name of ["shadow", "unstable"])
        assert.equal(
          graph.link("use.ts", name, "calls").resolution,
          "unresolved",
        );
      assert.equal(
        graph.link("use.cjs", "shadow", "calls").resolution,
        "unresolved",
      );
      const helpers = () =>
        graph
          .links("use.ts", "helper", "calls")
          .sort((a, b) => a.range.start - b.range.start)
          .map((link) => link.targetId);
      const locals = () =>
        ["callback", "alias"].map(
          (name) => graph.link("use.ts", name, "calls").targetId,
        );
      const localsBefore = locals();
      const before = helpers();
      assert.equal(before.length, 2);
      assert.ok(before.every(Boolean));
      assert.notEqual(before[0], before[1]);
      assert.deepEqual(
        graphStore
          .searchSymbols(graph.store, "project", 10)
          .map((symbol) => symbol.name),
        ["submitNewProject"],
      );
      await graph.write(
        "use.ts",
        source.replace(
          "  const title",
          "  function unrelated() {}\n  const title",
        ),
      );
      clean(await graph.reindex());
      assert.deepEqual(helpers(), before);
      // Local symbols keep their identity across an unrelated insertion.
      assert.deepEqual(locals(), localsBefore);
    },
  );
});

test("symbols cover the declaration kinds with scoped identities and exact UTF-16 ranges", async () => {
  const text = [
    "/* 𝒳 non-BMP before declarations */",
    "export enum Color { Red, Green }",
    "export type Id = string;",
    "export namespace Outer.Inner { export function deep() {} }",
    "declare module 'ambient' { export function amb(): void }",
    "declare global { interface Window { extra: number } }",
    "export const { left, right: renamed } = { left: 1, right: 2 };",
    "export let counter = 0;",
    "export const api = { run() {}, data: 1, go: () => 1 };",
    "export default { anonymous: true };",
    "export abstract class Shape {",
    "  static count = 0;",
    "  count = 1;",
    "  #secret = 2;",
    "  get size() { return 1; }",
    "  set size(v: number) {}",
    "  handler = () => this.size;",
    "  abstract area(): number;",
    "}",
    "export const Klass = class { method() {} };",
    "function local() { function nested() {} }",
    "",
  ].join("\n");
  await project({ "kinds.ts": text }, async (graph, report) => {
    clean(report);
    const facts = graphStore
      .findSymbols(graph.store, { file: "kinds.ts" })
      .map((s) => `${s.kind} ${s.identity}`)
      .sort();
    assert.deepEqual(
      facts,
      [
        "class Klass",
        "class Shape",
        "constant api",
        "variable counter",
        "constant default",
        "constant left",
        "constant renamed",
        "enum Color",
        "enum-member Color.Green",
        "enum-member Color.Red",
        "function Outer.Inner.deep",
        'function "ambient".amb',
        "function local",
        "function local.[local].nested",
        "getter Shape.size",
        "interface global.Window",
        "method Klass.method",
        "method Shape.area",
        "method api.go",
        "method api.run",
        "module kinds.ts",
        'namespace "ambient"',
        "namespace Outer",
        "namespace Outer.Inner",
        "namespace global",
        "property Shape.#secret",
        "property Shape.count",
        "property Shape.handler",
        "property Shape.static count",
        "property api.[object].data",
        "property default.[object].anonymous",
        "property global.Window.extra",
        "setter Shape.size",
        "type Id",
      ].sort(),
    );
    const color = graph.symbol("kinds.ts", "Color", "enum");
    assert.equal(color.range.start, text.indexOf("export enum Color"));
    // UTF-16 offsets: the non-BMP character counts as two code units.
    assert.equal(
      color.range.start,
      Buffer.byteLength(text.slice(0, color.range.start), "utf16le") / 2,
    );
    assert.notEqual(
      color.range.start,
      Buffer.byteLength(text.slice(0, color.range.start), "utf8"),
    );
  });
});

test("unnamed JSDoc function type parameters do not stop symbol extraction", async () => {
  await project(
    {
      "types.ts": [
        "function accept(ctor: function(new: number, string)) { return ctor; }",
        "function plain() {}",
        "",
      ].join("\n"),
      "use.js": '/// <reference path="types.ts" />\nplain();\n',
    },
    async (graph, report) => {
      clean(report);
      graph.symbol("types.ts", "accept", "function");
      assert.equal(
        graph.target(graph.link("use.js", "plain", "calls")),
        "types.ts#plain",
      );
      assert.deepEqual(
        graphStore.findSymbols(graph.store, {
          file: "types.ts",
          name: "string",
        }),
        [],
      );
    },
  );
});

test("constructor parameter properties are class properties", async () => {
  await project(
    {
      "a.ts": [
        "class Base { constructor(public base: number) {} }",
        "export class A extends Base {",
        "  constructor(public cb: () => void, private readonly id: string, protected override base: number, plain: number) {",
        "    super(base);",
        "  }",
        "}",
        "export function f(a: A) { a.cb(); return a.base; }",
        "",
      ].join("\n"),
    },
    async (graph, report) => {
      clean(report);
      for (const identity of ["A.cb", "A.id", "A.base", "Base.base"])
        graph.symbol("a.ts", identity, "property");
      assert.deepEqual(
        graphStore.findSymbols(graph.store, { file: "a.ts", name: "plain" }),
        [],
      );
      assert.equal(
        graph.target(graph.link("a.ts", "cb", "calls")),
        "a.ts#A.cb",
      );
      const contains = graph
        .links("a.ts", "public cb: () => void", "contains")
        .map(
          (link) =>
            graphStore
              .findSymbols(graph.store)
              .find((s) => s.id === link.sourceId).identity,
        );
      assert.deepEqual(contains, ["A"]);
    },
  );
});

test("usage meaning selects declarations: calls, types and values", async () => {
  await project(
    {
      "merged.ts": [
        "export function fn() {}",
        "export namespace fn { export const extra = 1; }",
        "export const Thing = 1;",
        "export type Thing = string;",
        "export class Box {}",
        "export interface Box { size: number }",
        "",
      ].join("\n"),
      "eq.ts":
        "function eq() {}\nnamespace eq { export const x = 1; }\nexport = eq;\n",
      "use.ts": [
        'import { fn, Thing, Box } from "./merged";',
        'import type { Thing as T } from "./merged";',
        'import eq = require("./eq");',
        "fn();",
        "eq();",
        "new Box();",
        "export const v = Thing;",
        "export const t: T = '';",
        "",
      ].join("\n"),
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("use.ts", "fn", "calls")),
        "merged.ts#fn",
      );
      assert.equal(
        graphStore
          .findSymbols(graph.store)
          .find((s) => s.id === graph.link("use.ts", "fn", "calls").targetId)
          .kind,
        "function",
      );
      assert.equal(
        graph.target(graph.link("use.ts", "eq", "calls")),
        "eq.ts#eq",
      );
      assert.equal(
        graphStore
          .findSymbols(graph.store)
          .find((s) => s.id === graph.link("use.ts", "eq", "calls").targetId)
          .kind,
        "function",
      );
      const box = graph.link("use.ts", "Box", "calls");
      assert.equal(
        graphStore.findSymbols(graph.store).find((s) => s.id === box.targetId)
          .kind,
        "class",
      );
      // `import type` selects the type alias, not the constant.
      const typeImport = graph.link("use.ts", "Thing as T", "imports");
      assert.equal(
        graphStore
          .findSymbols(graph.store)
          .find((s) => s.id === typeImport.targetId).kind,
        "type",
      );
      // A value import binds both meanings: resolved to both.
      assert.equal(
        graph.link("use.ts", "Thing", "imports").resolution,
        "resolved",
      );
      // A value read is not a link; a type position picks the type.
      const typeRef = graph.link("use.ts", "T", "references");
      assert.equal(
        graphStore
          .findSymbols(graph.store)
          .find((s) => s.id === typeRef.targetId).kind,
        "type",
      );
    },
  );
});

test("unresolved reasons say why", async () => {
  await project(
    {
      "package.json": '{"dependencies":{"left-pad":"^1"}}',
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@app/*": ["src/*"] } },
      }),
      "src/use.ts": [
        'import { gone } from "./missing";',
        'import { nope } from "@app/absent";',
        'import pkg from "left-pad";',
        'import { sub } from "#internal";',
        "gone(); nope(); pkg(); sub();",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const reason = (at, kind) =>
        graph.link("src/use.ts", at, kind).data.reason;
      assert.equal(reason('"./missing"'), "missing-module");
      assert.equal(reason("gone", "imports"), "missing-module");
      assert.equal(reason('"@app/absent"'), "unresolved-alias");
      assert.equal(reason("nope", "imports"), "unresolved-alias");
      assert.deepEqual(libraryTarget(graph.link("src/use.ts", '"left-pad"')), {
        ecosystem: "npm",
        unit: "left-pad",
        evidence: "import-path",
      });
      assert.equal(
        libraryTarget(graph.link("src/use.ts", "pkg", "imports")).symbol,
        "default",
      );
      assert.equal(
        libraryTarget(graph.link("src/use.ts", "pkg", "calls")).symbol,
        "default",
      );
      assert.equal(reason('"#internal"'), "unresolved-alias");
      for (const name of ["gone", "nope", "sub"]) {
        const call = graph.link("src/use.ts", name, "calls");
        assert.equal(call.resolution, "unresolved");
        assert.equal(call.targetName, name);
      }
    },
  );
});

test("triple-slash references are import links", async () => {
  await project(
    {
      "globals.d.ts": "declare const shared: number;\n",
      "main.ts": [
        '/// <reference path="./globals.d.ts" />',
        '/// <reference path="./absent.d.ts" />',
        '/// <reference types="node" />',
        '/// <reference lib="es2020" />',
        "export const x = shared;",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const path = graph.link("main.ts", "./globals.d.ts", "imports");
      assert.equal(graph.target(path), "globals.d.ts#globals.d.ts");
      assert.equal(path.data.reference, "path");
      assert.equal(
        graph.link("main.ts", "./absent.d.ts").data.reason,
        "missing-module",
      );
      const types = graph.link("main.ts", "node");
      assert.equal(types.resolution, "unresolved");
      assert.equal(types.data.reason, "external-package");
      assert.deepEqual(libraryTarget(graph.link("main.ts", "es2020")), {
        ecosystem: "typescript-lib",
        unit: "es",
        evidence: "reference-directive",
      });
    },
  );
});

test("TypeScript declarations carry their doc comment as a note, and the file its header", async () => {
  const text = [
    "// SPDX-License-Identifier: MIT",
    "// The shop: carts and totals.",
    "",
    "/**",
    " * A cart.",
    " *",
    " * Not shared between requests.",
    " */",
    "export class Cart {",
    "  /** Adds one item. */",
    "  add(n: number): void {}",
    "}",
    "",
    "// A plain comment.",
    "export function bare(): void {}",
    "",
  ].join("\n");
  await project({ "shop.ts": text }, async (graph, report) => {
    clean(report);
    const note = (identity, kind) =>
      graph.symbol("shop.ts", identity, kind).data?.doc;
    assert.equal(
      note("Cart", "class"),
      "A cart.\n\nNot shared between requests.",
    );
    assert.equal(note("Cart.add", "method"), "Adds one item.");
    assert.equal(note("bare", "function"), undefined);
    const whole = graphStore
      .findSymbols(graph.store, { file: "shop.ts" })
      .find((s) => s.range.start === 0 && s.range.end >= text.length);
    assert.equal(whole?.data?.doc, "The shop: carts and totals.");
  });
});
