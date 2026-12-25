// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.ts";
import * as graphStore from "../dist/graph/store.js";

test("a directly invoked function literal owns its body and receives the call", async () => {
  const source = `function local() {}
function run() {}
(function run() { local(); })();
((() => 1) as () => number)();
(() => () => 2)()();`;
  await project(
    { "direct.ts": source, "direct.cjs": "(() => 3)();" },
    async (graph, report) => {
      clean(report);
      const call = graph.link(
        "direct.ts",
        "(function run() { local(); })",
        "calls",
      );
      const literal = graph.symbol(
        "direct.ts",
        "[function literal].run",
        "function",
      );
      assert.equal(call.targetId, literal.id);
      assert.deepEqual(graph.links("direct.ts", "run", "references"), []);
      assert.equal(
        graph.link("direct.ts", "local", "calls").sourceId,
        literal.id,
      );
      assert.notEqual(
        literal.id,
        graph.symbol("direct.ts", "run", "function").id,
      );
      for (const [file, expression] of [
        ["direct.ts", "((() => 1) as () => number)"],
        ["direct.ts", "(() => () => 2)"],
        ["direct.cjs", "(() => 3)"],
      ]) {
        const direct = graph.link(file, expression, "calls");
        assert.equal(direct.resolution, "resolved");
        assert.match(graph.target(direct), /\[function literal\]/);
      }
      assert.equal(
        graph.link("direct.ts", "(() => () => 2)()", "calls").resolution,
        "unresolved",
      );
      await graph.write("direct.ts", "// added line\n" + source);
      clean(await graph.reindex());
      assert.equal(
        graph.symbol("direct.ts", "[function literal].run", "function").id,
        literal.id,
      );
    },
  );
});

test("calls to a constant factory can select its single returned literal", async () => {
  await project(
    {
      "api.ts": `export const make = <N extends number>(n: N) => (delta: number) => n + delta;
export const block = (n: number) => { return (delta: number) => n + delta; };
export const setup = (n: number) => { const base = n + 1; return () => base; };
export const wrapped = function(n: number) { return function(delta: number) { return n + delta; }; };
export let mutable = () => () => 1;
export const choice = (flag: boolean) => flag ? () => 1 : () => 2;
export const promised = async () => () => 1;
const apply = (x: number) => x + 1;
export const formatted = (x?: number) => ((x as number) ? () => x : (apply as typeof apply));
export const inverted = (x?: number) => (!x ? () => x : apply);
export const build = (<T>(x?: number) => x ? () => x : apply) as {
  <T>(): typeof apply;
  <T>(x: number): () => number;
};
export const defaulted = (x = 1) => x ? () => 0 : apply;
export const rest = (...xs: number[]) => xs ? () => 0 : apply;
let changed = apply;
export const unstable = (x?: number) => x ? () => 0 : changed;
changed = () => 0;
export const generator = function*() { return () => 1; };
export const branches = (flag: boolean) => { if (flag) return () => 1; return () => 2; };
export interface Row { (name: string): void; (name: number): void }
export interface Other { (name: string): void }
export type Handler = (event: string) => void;
export type Outer = (n: number) => (event: string) => void;
export declare function each(rows: number[]): Row;
export declare function table(text: TemplateStringsArray): Row;
export declare function handler(): (Handler & { off: true }) | undefined;
export declare const outer: Outer;
export declare function either(): Row | Handler;
export declare const flag: boolean, row: Row, other: Other;
export const picked = () => { return flag ? row : other; };
export declare function wrap<T extends (name: string) => void>(run: T): T & { more: 1 };`,
      "use.ts": `import * as api from "./api";
import { make, wrapped } from "./api";
api.make(1)(2);
make(3)(4);
api.block(5)(6);
api.setup(2)();
wrapped(7)(8);
api.mutable()();
api.choice(true)();
api.promised()();
api.build<string>()(2);
api.formatted()(2);
api.inverted()();
api.build<number>(1)();
api.defaulted()();
api.rest()();
api.unstable()();
api.generator()();
api.branches(true)();
api.each([1])("a");
api.table\`x\`("a");
api.handler()?.("e");
api.outer(1)("e");
api.either()("e");
api.picked()("e");
api.wrap(api.flag ? api.row : api.other)("e");`,
    },
    async (graph, report) => {
      clean(report);
      const target = "api.ts#make.[function literal].(anonymous function)";
      assert.equal(
        graph.target(graph.link("use.ts", "api.build<string>()", "calls")),
        "api.ts#apply",
      );
      assert.equal(
        graph.target(graph.link("use.ts", "api.formatted()", "calls")),
        "api.ts#apply",
      );
      assert.equal(
        graph.target(graph.link("use.ts", "api.make(1)", "calls")),
        target,
      );
      assert.equal(
        graph.target(graph.link("use.ts", "make(3)", "calls")),
        target,
      );
      for (const [call, factory] of [
        ["api.block(5)", "block"],
        ["api.setup(2)", "setup"],
        ["wrapped(7)", "wrapped"],
      ])
        assert.equal(
          graph.target(graph.link("use.ts", call, "calls")),
          `api.ts#${factory}.[function literal].(anonymous function)`,
        );
      // The named type that the first call is written to give.
      for (const [call, type] of [
        ["api.each([1])", "Row"],
        ["api.table`x`", "Row"],
        ["api.handler()", "Handler"],
      ])
        assert.equal(
          graph.target(graph.link("use.ts", call, "calls")),
          `api.ts#${type}`,
        );
      for (const call of [
        // A signature that a type gives, one of two, one that was inferred.
        "api.outer(1)",
        "api.either()",
        "api.picked()",
        "api.wrap(api.flag ? api.row : api.other)",
        "api.mutable()",
        "api.choice(true)",
        "api.promised()",
        "api.build<number>(1)",
        "api.inverted()",
        "api.defaulted()",
        "api.rest()",
        "api.unstable()",
        "api.generator()",
        "api.branches(true)",
      ])
        assert.equal(
          graph.link("use.ts", call, "calls").resolution,
          "unresolved",
        );
    },
  );
});

test("qualified TypeScript types use the compiler's namespace declaration", async () => {
  await project(
    {
      "global.ts": `export type A = ReadonlyArray<number>;
export type B = globalThis.ReadonlyArray<number>;
export type C = globalThis.UnknownType<number>;`,
      "shadowed.ts": `export namespace globalThis {
  export type ReadonlyArray<T> = T;
}
export type A = globalThis.ReadonlyArray<number>;`,
      "runtime.ts": `declare const receiver: Math | Record<string, unknown>;
receiver.max(1, 2);`,
    },
    async (graph, report) => {
      clean(report);
      const bare = graph.link("global.ts", "ReadonlyArray", "references");
      const qualified = graph.link(
        "global.ts",
        "globalThis.ReadonlyArray",
        "references",
      );
      assert.equal(libraryTarget(bare).symbol, "ReadonlyArray");
      assert.deepEqual(libraryTarget(qualified), libraryTarget(bare));
      assert.equal(
        graph.link("global.ts", "globalThis.UnknownType", "references")
          .resolution,
        "unresolved",
      );
      assert.equal(
        graph.target(
          graph.link("shadowed.ts", "globalThis.ReadonlyArray", "references"),
        ),
        "shadowed.ts#globalThis.ReadonlyArray",
      );
      assert.equal(
        graph.link("runtime.ts", "max", "calls").resolution,
        "unresolved",
      );
    },
  );
});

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

test("relative imports resolve to the module; a missing relative file stays unresolved", async () => {
  await project(
    {
      "a.ts": "export function f() {}\n",
      "b.ts":
        'import { f } from "./a";\nimport { g } from "./missing";\nf();\ng();\n',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(graph.target(graph.link("b.ts", '"./a"')), "a.ts#a.ts");
      assert.equal(graph.target(graph.link("b.ts", "f", "imports")), "a.ts#f");
      const missing = graph.link("b.ts", '"./missing"');
      assert.equal(missing.resolution, "unresolved");
      assert.equal(missing.targetName, "./missing");
      assert.equal(missing.data.reason, "missing-module");
      assert.equal(graph.link("b.ts", "g", "calls").resolution, "unresolved");
    },
  );
});

test("barrel chains resolve to the original declaration, never to a same-named look-alike", async () => {
  await project(
    {
      "impl.ts": "export function tool() {}\n",
      "decoy.ts": "export function tool() {}\n",
      "level1.ts": 'export * from "./impl";\n',
      "level2.ts": 'export { tool as renamed } from "./level1";\n',
      "use.ts": 'import { renamed } from "./level2";\nrenamed();\n',
    },
    async (graph, report) => {
      clean(report);
      const call = graph.link("use.ts", "renamed", "calls");
      assert.equal(graph.target(call), "impl.ts#tool");
      assert.notEqual(graph.target(call), "decoy.ts#tool");
      assert.equal(
        graph.target(graph.link("level2.ts", "tool as renamed")),
        "impl.ts#tool",
      );
    },
  );
});

test("tsconfig paths aliases resolve or stay unresolved when their targets are missing", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@core/*": ["src/core/*"], "@nope/*": ["src/absent/*"] },
        },
      }),
      "src/core/log.ts": "export function log() {}\n",
      "src/app.ts":
        'import { log } from "@core/log";\nimport { other } from "@nope/log";\nlog();\nother();\n',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("src/app.ts", "log", "calls")),
        "src/core/log.ts#log",
      );
      const unknown = graph.link("src/app.ts", '"@nope/log"');
      assert.equal(unknown.resolution, "unresolved");
      assert.equal(unknown.data.reason, "unresolved-alias");
    },
  );
});

test("default imports under another name resolve; a named import of a default-only export does not", async () => {
  await project(
    {
      "maker.ts": "export default class Maker {}\n",
      "a.ts": 'import Built from "./maker";\nnew Built();\n',
      "b.ts": 'import { Maker } from "./maker";\nnew Maker();\n',
      "anon.ts": "export default function () {}\n",
      "c.ts": 'import run from "./anon";\nrun();\n',
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("a.ts", "Built", "calls")),
        "maker.ts#Maker",
      );
      assert.equal(
        graph.link("b.ts", "Maker", "calls").resolution,
        "unresolved",
      );
      assert.equal(
        graph.link("b.ts", "Maker", "imports").resolution,
        "unresolved",
      );
      assert.equal(
        graph.target(graph.link("c.ts", "run", "calls")),
        "anon.ts#default",
      );
    },
  );
});

test("namespace imports and export * as ns resolve member calls to the original declaration", async () => {
  await project(
    {
      "math.ts": "export function add() {}\n",
      "barrel.ts": 'export * as math from "./math";\n',
      "a.ts": 'import * as m from "./math";\nm.add();\nm.subtract();\n',
      "b.ts": 'import { math } from "./barrel";\nmath.add();\n',
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("a.ts", "* as m")),
        "math.ts#math.ts",
      );
      assert.equal(
        graph.target(graph.link("a.ts", "add", "calls")),
        "math.ts#add",
      );
      // Not exported by the module: the checker has no declaration, so no guess.
      assert.equal(
        graph.link("a.ts", "subtract", "calls").resolution,
        "unresolved",
      );
      assert.equal(
        graph.target(graph.link("b.ts", "add", "calls")),
        "math.ts#add",
      );
    },
  );
});

test("calls follow the checker: locals shadow imports, unions give candidates, any stays unresolved", async () => {
  const chain = `class Child { run() {} save() {} }
    class Owner { child() { return new Child(); } }
    async function make() { return new Owner(); }
    let owner;
    owner = await make();
    function use() { owner.child().run(); owner.child().save(); }
    use();`;
  await project(
    {
      "chain.mjs": chain,
      "reassigned.mjs": chain.replace("use();", "owner = other; use();"),
      "helper.mjs": `class Service { run() {} stop() {} }
        export function visit(cb) { const service = new Service(); return cb(service); }
        export function expose(cb, extra) { cb(new Service()); cb(extra); }`,
      "caller.mjs": `import { visit, expose } from "./helper.mjs";
        visit(async item => { item.run(); item.stop(); });
        expose(other => other.run());`,
      "lib.ts":
        "export function format() {}\nexport class A { go() {} }\nexport class B { go() {} }\nexport interface Port { go(): void }\n",
      "use.ts": [
        'import { format, A, B, Port } from "./lib";',
        "export function direct() { format(); }",
        "export function shadowed() { const format = () => 1; format(); }",
        "export function union(x: A | B) { x.go(); }",
        "export function single(x: A) { x.go(); }",
        "export function iface(x: Port) { x.go(); }",
        "export function untyped(x: any) { x.go(); }",
        "",
      ].join("\n"),
    },
    async (graph) => {
      for (const name of ["run", "save"])
        assert.equal(
          graph.target(graph.link("chain.mjs", name, "calls")),
          `chain.mjs#Child.${name}`,
        );
      assert.equal(
        graph.link("reassigned.mjs", "run", "calls").resolution,
        "unresolved",
      );
      const [known, open] = graph
        .links("caller.mjs", "run", "calls")
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(graph.target(known), "helper.mjs#Service.run");
      assert.equal(
        graph.target(graph.link("caller.mjs", "stop", "calls")),
        "helper.mjs#Service.stop",
      );
      assert.equal(open.resolution, "unresolved");
      assert.equal(open.data.reason, "any-receiver");
      assert.deepEqual(open.candidates, []);
      const calls = graph.links("use.ts", "format", "calls");
      assert.equal(calls.length, 2);
      const [direct, shadowed] = calls.sort(
        (a, b) => a.range.start - b.range.start,
      );
      assert.equal(graph.target(direct), "lib.ts#format");
      assert.equal(shadowed.resolution, "unresolved");
      assert.equal(shadowed.data.reason, "local");
      const go = graph
        .links("use.ts", "go", "calls")
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(go.length, 4);
      assert.equal(go[0].resolution, "resolved");
      assert.deepEqual(graph.candidates(go[0]), ["lib.ts#A.go", "lib.ts#B.go"]);
      assert.equal(graph.target(go[1]), "lib.ts#A.go");
      assert.equal(graph.target(go[2]), "lib.ts#Port.go");
      assert.equal(go[3].resolution, "unresolved");
      assert.equal(go[3].targetName, "x.go");
    },
  );
});

test("overloads are one symbol with a definite target; repeated JS declarations keep ordinals", async () => {
  await project(
    {
      "over.ts": [
        "export function pick(a: string): string;",
        "export function pick(a: number): number;",
        "export function pick(a: any) { return a; }",
        "export class K {",
        "  constructor(a: string);",
        "  constructor(a: any) {}",
        "  m(a: string): void;",
        "  m(a: number): void;",
        "  m(a: any) {}",
        "}",
        'pick("x");',
        "pick(1);",
        'new K("x").m(1);',
        "",
      ].join("\n"),
      "repeat.js": "function twice() {}\nfunction twice() {}\ntwice();\n",
    },
    async (graph) => {
      const pick = graph.symbol("over.ts", "pick", "function");
      assert.equal(
        graphStore.findSymbols(graph.store, { file: "over.ts", name: "pick" })
          .length,
        1,
      );
      for (const call of graph.links("over.ts", "pick", "calls"))
        assert.equal(call.targetId, pick.id);
      graph.symbol("over.ts", "K.constructor", "constructor");
      assert.equal(
        graph.target(graph.link("over.ts", "m", "calls")),
        "over.ts#K.m",
      );
      // Two complete JS declarations are not overloads: two ordinals, candidates.
      const twice = graphStore.findSymbols(graph.store, {
        file: "repeat.js",
        name: "twice",
      });
      assert.deepEqual(twice.map((s) => s.ordinal).sort(), [0, 1]);
      const call = graph.link("repeat.js", "twice", "calls");
      assert.equal(call.resolution, "resolved");
    },
  );
});

test("declaration merging gives candidates; type positions select the type declaration", async () => {
  await project(
    {
      "merge.ts": [
        "export interface Opts { a: string }",
        "export interface Opts { b: string }",
        "export namespace Shape { export const unit = 1; }",
        "export interface Shape { size: number }",
        "",
      ].join("\n"),
      "use.ts": [
        'import { Opts, Shape } from "./merge";',
        "export const o: Opts = { a: '', b: '' };",
        "export const s: Shape = { size: Shape.unit };",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const opts = graph.link("use.ts", "Opts", "references");
      assert.equal(opts.resolution, "resolved");
      assert.equal(graph.candidates(opts).length, 2);
      const shapeImport = graph.link("use.ts", "Shape", "imports");
      assert.deepEqual(graph.candidates(shapeImport), [
        "merge.ts#Shape",
        "merge.ts#Shape",
      ]);
      const shapeType = graph.links("use.ts", "Shape", "references");
      assert.equal(shapeType.length, 1);
      assert.equal(
        graphStore
          .findSymbols(graph.store)
          .find((s) => s.id === shapeType[0].targetId).kind,
        "interface",
      );
    },
  );
});

test("JSX components link to the component; intrinsic elements and unknown components do not resolve", async () => {
  await project(
    {
      "ui.tsx": [
        "export function Card() { return <div />; }",
        "export const Panel = () => <section><Card /></section>;",
        "export function Page() { return <Panel><Missing /></Panel>; }",
        "",
      ].join("\n"),
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("ui.tsx", "Card", "calls")),
        "ui.tsx#Card",
      );
      assert.equal(graph.symbol("ui.tsx", "Panel").kind, "function");
      assert.equal(
        graph.target(graph.link("ui.tsx", "Panel", "calls")),
        "ui.tsx#Panel",
      );
      assert.equal(graph.links("ui.tsx", "div").length, 0);
      assert.equal(graph.links("ui.tsx", "section").length, 0);
      const missing = graph.link("ui.tsx", "Missing", "calls");
      assert.equal(missing.resolution, "unresolved");
      assert.equal(missing.data.jsx, true);
    },
  );
});

test("extends and implements resolve to checkout definitions and named outside imports", async () => {
  await project(
    {
      "types.ts":
        "export interface Shape { area(): number }\nexport class Base {}\nexport interface Named { name: string }\nexport interface Both extends Named, Shape {}\n",
      "impl.ts": [
        'import { Shape, Base } from "./types";',
        'import { EventEmitter as Emitter } from "events";',
        "export class Sq extends Base implements Shape { area() { return 1; } }",
        "export class Ev extends Emitter {}",
        "",
      ].join("\n"),
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("impl.ts", "Base", "extends")),
        "types.ts#Base",
      );
      assert.equal(
        graph.target(graph.link("impl.ts", "Shape", "implements")),
        "types.ts#Shape",
      );
      const external = graph.link("impl.ts", "Emitter", "extends");
      assert.deepEqual(libraryTarget(external), {
        ecosystem: "node",
        unit: "events",
        symbol: "EventEmitter",
        evidence: "import-binding",
      });
      assert.equal(external.targetName, "Emitter");
      assert.equal(
        graph.target(graph.link("types.ts", "Named", "extends")),
        "types.ts#Named",
      );
    },
  );
});

test("deferred dynamic imports resolve literal modules and keep ordinary calls", async () => {
  const config = JSON.stringify({
    compilerOptions: {
      module: "preserve",
      moduleResolution: "bundler",
      target: "ES2022",
      allowJs: true,
      checkJs: true,
    },
  });
  const source = (specifier) => `
    import.defer("${specifier}").then(ns => ns.run());
    const loader = { defer() {} };
    loader.defer();
  `;
  await project(
    {
      "tsconfig.json": config,
      "main.js": source("./dep.js"),
      "dep.js": "export function run() {}",
      "other.js": "export function run() {}",
    },
    async (graph, report) => {
      clean(report);
      assert.deepEqual(report.failed, []);
      assert.equal(
        graph
          .target(graph.link("main.js", '"./dep.js"', "imports"))
          ?.split("#")[0],
        "dep.js",
      );
      assert.equal(
        graph.target(graph.link("main.js", "run", "calls")),
        "dep.js#run",
      );
      assert.equal(
        graph.target(graph.link("main.js", "defer", "calls")),
        "main.js#loader.defer",
      );
      await graph.write("main.js", source("./other.js"));
      const warm = await graph.reindex();
      clean(warm);
      assert.deepEqual(warm.failed, []);
      assert.equal(
        graph.target(graph.link("main.js", "run", "calls")),
        "other.js#run",
      );
    },
  );
});

test("deferred dynamic imports withhold targets for missing and failed modules", async () => {
  for (const [reason, dependency] of [
    ["missing-module", {}],
    ["invalid-code", { "dep.js": "export const = ;" }],
  ]) {
    await project(
      {
        ...dependency,
        "main.js": 'import.defer("./dep.js").then(ns => ns.run());',
      },
      (graph, report) => {
        clean(report);
        assert.deepEqual(
          report.failed,
          reason === "invalid-code" ? ["dep.js"] : [],
        );
        const imported = graph.link("main.js", '"./dep.js"', "imports");
        assert.equal(imported.resolution, "unresolved");
        assert.equal(imported.data?.reason, reason);
        assert.equal(graph.target(graph.link("main.js", "run", "calls")), null);
      },
    );
  }
});
