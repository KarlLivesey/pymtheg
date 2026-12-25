// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { indexProject, openSqliteGraphStore } from "../dist/graph/index.js";
import { project, registry } from "./graph-typescript-fixture.ts";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphStore from "../dist/graph/store.js";

test("a file nested past the index's limit fails only that file, the same way on every run", async () => {
  const nested = (n) => `export const x = ${"(".repeat(n)}1${")".repeat(n)};\n`;
  // Each `.map(...)` adds two levels to the syntax tree.
  const chain = (n) => `export const y = [1]${".map((v) => v)".repeat(n)};\n`;
  const files = {
    // Past the parser's stack, or past the limit: the same outcome.
    "nested.ts": nested(5000),
    "chain.ts": chain(300),
    "shallow.ts": chain(150),
    "fine.ts": "export function f() {}\nf();\n",
    // A build config that cannot be read states nothing, and stops nothing.
    "package.json": '{"workspaces":["packages/*"]}',
    "packages/deep/package.json": '{"name":"deep","exports":"./dist/a.js"}',
    "packages/deep/deep.config.js": nested(5000),
    "deep.ts": 'import { a } from "deep";\na();\n',
  };
  const outcomes = [];
  for (let run = 0; run < 2; run++)
    await project(files, async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.failed.sort(), [
        "chain.ts",
        "nested.ts",
        "packages/deep/deep.config.js",
      ]);
      assert.equal(
        graph.link("deep.ts", "a", "calls").data.reason,
        "workspace-build-config-unreadable",
      );
      const failure = (path) => {
        const result = graphStore.getFile(graph.store, path).result;
        // A property of the text, not of the environment: not retried.
        assert.equal(result.failureKind, "content", path);
        return result.diagnostics[0].message;
      };
      outcomes.push([failure("nested.ts"), failure("chain.ts")]);
      assert.equal(
        graphStore.getFile(graph.store, "shallow.ts").result.status,
        "clean",
      );
      assert.equal(
        graph.target(graph.link("fine.ts", "f", "calls")),
        "fine.ts#f",
      );
    });
  const limit =
    "This file nests its syntax past this index's nesting limit of 600, so its outcome is the same on every run";
  assert.deepEqual(outcomes[0], [limit, limit]);
  assert.deepEqual(outcomes[1], outcomes[0]);
  // A config the compiler runs out of stack reading is unreadable, as a
  // broken one is, and the index goes on.
  const configs = [];
  for (let run = 0; run < 2; run++)
    await project(
      {
        "tsconfig.json": `{ "x": ${"[".repeat(5000)}${"]".repeat(5000)} }\n`,
        "a.ts": "export const a = 1;\n",
      },
      async (graph) => {
        configs.push(
          graphStore.getFile(graph.store, "a.ts").result.diagnostics[0]
            ?.message,
        );
      },
    );
  assert.match(
    configs[0],
    /^Unreadable TypeScript config tsconfig\.json: nested too deeply to read/,
  );
  assert.equal(configs[1], configs[0]);
});

/** The single `calls` link whose text is `name` on the line containing `marker`. */
function callOn(graph, file, marker, name) {
  const text = graphStore.getFile(graph.store, file).text;
  const lineStart = text.lastIndexOf("\n", text.indexOf(marker)) + 1;
  const lineEnd = text.indexOf("\n", lineStart);
  const found = graphStore
    .links(graph.store)
    .filter(
      (l) =>
        l.file === file &&
        l.kind === "calls" &&
        l.range.start >= lineStart &&
        l.range.end <= lineEnd &&
        text.slice(l.range.start, l.range.end) === name,
    );
  assert.equal(found.length, 1, `one ${name} call on the ${marker} line`);
  return found[0];
}
/** Failed: unresolved, invalid-code, nothing that names a likely answer. */
const failedLink = (link, cause, what) => {
  assert.equal(link.resolution, "unresolved", what);
  assert.equal(link.data.reason, "invalid-code", what);
  assert.equal(link.data.targets, undefined, `${what}: no targets`);
  assert.equal(link.targetId ?? null, null, `${what}: no target`);
  assert.deepEqual(link.candidates ?? [], [], `${what}: no candidates`);
  const { via, ...files } = link.data.cause ?? {};
  assert.deepEqual(files, cause, `${what}: cause`);
  assert.ok(typeof via === "string" && via.length, `${what}: via`);
};
const FLAG = "no-unseen-declarations";
const flagged = (graph, link, target, what) => {
  assert.equal(link.resolution, "resolved", what);
  assert.equal(graph.target(link), target, what);
  assert.ok(link.data.assumes?.includes(FLAG), `${what}: flagged`);
};

const BROKEN_FILES = {
  "tsconfig.json": '{ "compilerOptions": { "allowJs": true } }\n',
  // One syntax error in one function body: the whole file has failed.
  "maths.ts": [
    "export const pi = 3.14;",
    "export const phi = 1.618;",
    "export function absolute(x: number) {",
    "  return x < 0 ? -x : x +;",
    "}",
    "export class Shape { area() { return 0; } }",
    "",
  ].join("\n"),
  "other.ts": "export const other = () => 1;\n",
  "barrel.ts": 'export * from "./maths";\nexport * from "./other";\n',
  "globals.js":
    "function scriptHelper() {}\nfunction RangeError() {}\nvar broken = (;\n",
  "use.ts": [
    'import { pi, phi, absolute } from "./maths";',
    'import { other } from "./barrel";',
    'import { Shape as ViaBarrel } from "./barrel";',
    'import { Shape } from "./maths";',
    'import { gone } from "./nowhere";',
    "absolute(phi); // absolute",
    "other(); // other",
    "class Square extends Shape {}",
    "new Square().area(); // inherited",
    "new ViaBarrel(); // via-barrel",
    "scriptHelper(); // global",
    'new TypeError("x"); // library',
    'new RangeError("x"); // redeclared library',
    "export const area = pi;",
    "",
  ].join("\n"),
};

test("a syntax error fails the whole file; every link into it fails and names the file", async () => {
  await project(BROKEN_FILES, async (graph, report) => {
    assert.ok(report.failed.includes("maths.ts"));
    assert.ok(report.failed.includes("globals.js"));
    assert.deepEqual(
      graphStore.findSymbols(graph.store, { file: "maths.ts" }),
      [],
    );
    const maths = { file: "maths.ts" };
    for (const edge of graph.links("use.ts", '"./maths"', "imports"))
      failedLink(edge, maths, "import");
    for (const name of ["pi", "phi", "absolute"])
      failedLink(
        graph.links("use.ts", name, "imports")[0],
        maths,
        `binding ${name}`,
      );
    failedLink(
      callOn(graph, "use.ts", "// absolute", "absolute"),
      maths,
      "call",
    );
    // Through `export *` from the failed file, and through a base in it.
    failedLink(
      callOn(graph, "use.ts", "// via-barrel", "ViaBarrel"),
      maths,
      "through export *",
    );
    failedLink(
      callOn(graph, "use.ts", "// inherited", "area"),
      maths,
      "inherited from a class in the failed file",
    );
    // A global the failed script might have declared.
    failedLink(
      callOn(graph, "use.ts", "// global", "scriptHelper"),
      { file: "globals.js" },
      "script global",
    );
    // A library global: named, flagged like a checkout answer, unless the
    // failed script declares the same name.
    const library = callOn(graph, "use.ts", "// library", "TypeError");
    assert.equal(library.resolution, "library");
    assert.equal(library.libraries[0].symbol, "TypeError");
    assert.ok(library.data.assumes?.includes(FLAG), "library: flagged");
    failedLink(
      callOn(graph, "use.ts", "// redeclared library", "RangeError"),
      { file: "globals.js" },
      "library global the failed script redeclares",
    );
    // Missing is not broken: an ordinary unresolved import.
    const missing = graph.link("use.ts", '"./nowhere"', "imports");
    assert.equal(missing.data.reason, "missing-module");
    assert.equal(missing.data.cause, undefined);
    // Unrelated links of the same program: resolved, flagged.
    flagged(
      graph,
      callOn(graph, "use.ts", "// other", "other"),
      "other.ts#other",
      "unrelated",
    );
    // Where and why, like a compiler error.
    const failure = graphStore.getFile(graph.store, "maths.ts");
    assert.equal(failure.result?.status ?? failure.status, "failed");
  });
});

test("a failed file reports its first syntax error with line, column, message and text", async () => {
  await project(
    { "bad.ts": "export const a = 1;\nexport const b = (;\n" },
    async (graph, report) => {
      assert.ok(report.failed.includes("bad.ts"));
      const result = graphStore.getFile(graph.store, "bad.ts");
      const diagnostics =
        result.result?.diagnostics ?? result.diagnostics ?? [];
      assert.ok(diagnostics.length > 0, "diagnostics");
      assert.equal(
        diagnostics[0].message,
        'Syntax error at line 2, column 19: Expression expected. Found: ";".',
      );
      const starts = diagnostics.map((d) => d.range.start);
      assert.deepEqual(
        starts,
        [...starts].sort((a, b) => a - b),
      );
    },
  );
});

test("a name through export * from two failed files names both; fixing them restores everything with no flags", async () => {
  const files = {
    "a.ts": "export function fromA() {}\nconst x = (;\n",
    "b.ts": "export function fromB() {}\nconst y = (;\n",
    "barrel.ts": 'export * from "./a";\nexport * from "./b";\n',
    "use.ts": 'import { fromA } from "./barrel";\nfromA(); // call\n',
  };
  await project(files, async (graph) => {
    failedLink(
      callOn(graph, "use.ts", "// call", "fromA"),
      { files: ["a.ts", "b.ts"] },
      "two causes",
    );
    // Fixed: resolved, and no assumption left anywhere.
    await graph.write("a.ts", "export function fromA() {}\n");
    await graph.write("b.ts", "export function fromB() {}\n");
    const report = await graph.reindex();
    assert.deepEqual(report.failed ?? [], []);
    const call = callOn(graph, "use.ts", "// call", "fromA");
    assert.equal(graph.target(call), "a.ts#fromA");
    for (const link of graphStore.links(graph.store)) {
      assert.equal(link.data?.assumes, undefined, link.targetName);
      assert.equal(link.data?.cause, undefined, link.targetName);
    }
  });
});

test("only programs that would include a failed file are flagged", async () => {
  await project(
    {
      "one/tsconfig.json": '{ "include": ["*.ts"] }\n',
      "one/broken.ts": "export const lost = (;\n",
      "one/a.ts": "export function f() {}\nf(); // one\n",
      "two/tsconfig.json": '{ "include": ["*.ts"] }\n',
      // Includes the failed file through an import: flagged too.
      "two/b.ts":
        'import { lost } from "../one/broken";\nexport function g() {}\ng(); // two\n',
      "three/tsconfig.json": '{ "include": ["*.ts"] }\n',
      "three/c.ts": "export function h() {}\nh(); // three\n",
    },
    async (graph) => {
      flagged(
        graph,
        callOn(graph, "one/a.ts", "// one", "f"),
        "one/a.ts#f",
        "one",
      );
      flagged(
        graph,
        callOn(graph, "two/b.ts", "// two", "g"),
        "two/b.ts#g",
        "two",
      );
      failedLink(
        graph.link("two/b.ts", "lost", "imports"),
        { file: "one/broken.ts" },
        "shared failed file",
      );
      const clean = callOn(graph, "three/c.ts", "// three", "h");
      assert.equal(graph.target(clean), "three/c.ts#h");
      assert.equal(clean.data.assumes, undefined);
    },
  );
});

test("the program flag and the bundler assumption together", async () => {
  await project(
    {
      "package.json": '{ "type": "module" }\n',
      "dep.cjs": "module.exports = { real() {} };\n",
      "broken.js": "const lost = (;\n",
      "a.js":
        '/// <reference path="broken.js" />\nexport const d = require("./dep.cjs");\nd.real(); // real\n',
    },
    async (graph) => {
      const link = callOn(graph, "a.js", "// real", "real");
      assert.equal(link.resolution, "resolved");
      assert.deepEqual(link.data.assumes, ["bundler-require", FLAG]);
    },
  );
});

test("TypeScript-only syntax in a JS file is a syntax error: the file fails", async () => {
  await project(
    {
      "tsonly.js":
        "export enum E { A = 1 }\nexport interface I { m(): void }\nexport function f(x: number) { return x as number; }\n",
      "use.js": 'import { f } from "./tsonly.js";\nf(1); // f\n',
    },
    async (graph, report) => {
      assert.ok(report.failed.includes("tsonly.js"));
      assert.deepEqual(
        graphStore.findSymbols(graph.store, { file: "tsonly.js" }),
        [],
      );
      failedLink(
        callOn(graph, "use.js", "// f", "f"),
        { file: "tsonly.js" },
        "f",
      );
    },
  );
});

test("the first syntax error's position is tsc's: a byte-order mark is not a column", async () => {
  await project({ "bom.ts": "﻿let a = ;\n" }, async (graph, report) => {
    assert.ok(report.failed.includes("bom.ts"));
    assert.match(
      graphStore.getFile(graph.store, "bom.ts").result.diagnostics[0].message,
      /^Syntax error at line 1, column 9: Expression expected\./,
    );
  });
});

test("a file typed by a failed file: what the compiler chose with it fails, what it did not decide stands", async () => {
  await project(
    {
      "bad.ts": "export class Base { m() {} }\nconst x = (;\n",
      "use.ts": [
        'import { Base } from "./bad";',
        "class Local { lm() {} }",
        "class Q { add(x: Base): number { return 1; } }",
        "declare const q: Q;",
        "declare const b: Base;",
        "q.add(b); // single-signature",
        "interface O { f(x: Base): void; }",
        "interface O { f(x: string): void; }",
        "declare const o: O;",
        "o.f(b); // overloaded",
        "function gen<T>(v: T): T { return v; }",
        "gen(b).toString(); // generic-result",
        "function plain(x: Base): Local { return new Local(); }",
        "plain(b).lm(); // plain-result",
        "declare function visit(cb: (x: Local, y: Base) => void): void;",
        "visit(function(this: void, x, y) { x.lm(); y.m(); }); // callback",
        "declare function send(this: void, cb: (this: void, y: Base) => void): void;",
        "send(y => y.m()); // declared",
        "declare function identity<T>(this: void, value: T): T;",
        "identity(b).m(); // inferred",
        "class A { m() {} }",
        "class B { m() {} }",
        // More than one overload is left, or a parameter was not read.
        "declare function pick(x: string): A;",
        "declare function pick(x: number): B;",
        "const picked = [pick(b)];",
        "for (const one of picked) one.m(); // picked",
        "declare function take(x: Base): A;",
        "declare function take(x: number): B;",
        "take(1).m(); // parameter",
        "declare const locals: Local[];",
        "locals.reduce((x) => x, b).lm(); // reduced",
        // One is left: `b` decides nothing.
        "locals.filter((x) => b.has(x))[0].lm(); // filtered",
        // Computed from an unread type; written beside one.
        "type Kind<T> = [T] extends [string] ? A : B;",
        "declare const kind: Kind<Base>;",
        "kind.m(); // computed",
        "declare function get<T>(): Promise<Kind<T>>;",
        "get<Base>().then((x) => x.m()); // awaited",
        // Every overload gives the builder, so its members stand.
        "class Builder<T> { on(x: string): Builder<string>; on(x: T): Builder<T>; on(): any {} }",
        "new Builder<number>().on(b).on(b); // builder",
        "class Box<T> { a!: A; t!: T; }",
        "declare const box: Box<Base>;",
        "box.a.m(); // beside",
        // Not followed to where it was made, and typed by the unread file.
        "type Open<T> = { run(): void; value?: T };",
        "declare const opens: AsyncIterable<Open<Base>>;",
        "for await (const open of opens) open.run(); // unfollowed",
        // `Two` may take `m` and `own` from the unread base; `Three` has its own.
        "interface Two extends A, Base { own(): void; }",
        "declare const two: Two;",
        "two.m(); // base",
        "two.own(); // own",
        "class Three extends Base { mine() {} }",
        "class Four extends Three {}",
        "new Four().mine(); // below",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const bad = { file: "bad.ts" };
      const at = (marker, name) => callOn(graph, "use.ts", marker, name);
      flagged(graph, at("// single-signature", "add"), "use.ts#Q.add", "one");
      failedLink(at("// overloaded", "f"), bad, "overloaded");
      failedLink(at("// generic-result", "toString"), bad, "generic result");
      flagged(graph, at("// plain-result", "lm"), "use.ts#Local.lm", "plain");
      flagged(graph, at("// callback", "lm"), "use.ts#Local.lm", "local");
      for (const marker of ["// callback", "// declared", "// inferred"])
        failedLink(at(marker, "m"), bad, marker);
      for (const marker of [
        "picked",
        "parameter",
        "computed",
        "awaited",
        "base",
      ])
        failedLink(at(`// ${marker}`, "m"), bad, marker);
      failedLink(at("// reduced", "lm"), bad, "reduced");
      failedLink(at("// unfollowed", "run"), bad, "unfollowed");
      flagged(graph, at("// filtered", "lm"), "use.ts#Local.lm", "filtered");
      flagged(graph, at("// beside", "m"), "use.ts#A.m", "beside");
      const [built] = graph
        .links("use.ts", "on", "calls")
        .filter((link) => link.resolution !== "resolved");
      assert.equal(built, undefined, "builder");
      flagged(graph, at("// own", "own"), "use.ts#Two.own", "own");
      flagged(graph, at("// below", "mine"), "use.ts#Three.mine", "below");
    },
  );
});

test("what holds an unread type decides nothing, and a type a failed file also declares names no one member", async () => {
  await project(
    {
      "data.ts": [
        "export const id = 123;",
        "export type Key = string;",
        "export interface Data { key: number }",
        "declare global {",
        "  interface Router { run(): void }",
        "  interface Own { twice(x: number): void }",
        "}",
        "const broken = ;",
        "",
      ].join("\n"),
      "use.ts": [
        'import { id, type Data, type Key } from "./data";',
        "class A { run() {} }",
        "class B { run() {} }",
        // An argument holds an unread type, at any depth.
        "declare function pick(o: { key: string }): A;",
        "declare function pick(o: { key: number }): B;",
        "pick({ key: id }).run(); // property",
        "const options = { key: id };",
        "pick(options).run(); // options",
        "declare function get<T>(o: T): T extends { key: string } ? A : B;",
        "get(options).run(); // conditional",
        "declare function on(key: string, then: (v: { a: A }) => void): void;",
        "declare function on(key: number, then: (v: { a: B }) => void): void;",
        "on(id, ({ a }) => a.run()); // callback",
        "declare function tag(s: TemplateStringsArray, v: string): A;",
        "declare function tag(s: TemplateStringsArray, v: number): B;",
        "tag`${id}`.run(); // tagged",
        "let later;",
        "later = pick(options);",
        "later.run(); // later",
        // The compiler reads it as another type, which a candidate refuses.
        "declare function select(k: string): A;",
        "declare function select(k: PropertyKey): B;",
        "declare const key: keyof Data;",
        "select(key).run(); // key",
        "declare function choose(v: { key: number }): A;",
        "declare function choose(v: object): B;",
        "declare const copy: { [K in keyof Data]: Data[K] };",
        "choose(copy).run(); // mapped",
        "type Name = keyof Data & string;",
        "declare function name(): Name;",
        "declare function emit(v: 'key'): A;",
        "declare function emit(v: string): B;",
        "export const send = (event: Name) => emit(event).run(); // event",
        "const named = name();",
        "emit(named).run(); // named",
        "emit(String(id)).run(); // plain",
        "declare function check(p: (v?: Data) => v is Data): A;",
        "declare function check(p: (v?: Data) => boolean): B;",
        "const defined = (v?: Data) => v !== undefined;",
        "check(defined).run(); // predicate",
        // A candidate's constraint or parameter does.
        "declare function keyed(v: { [K in keyof Data]: number }): A;",
        "declare function keyed(v: object): B;",
        'const supplied = { key: 1, extra: "text" };',
        "keyed(supplied).run(); // keys",
        "declare function bound<T extends Key>(o: T): A;",
        "declare function bound(o: number): B;",
        "bound(1).run(); // constraint",
        "interface Param { key: Key }",
        "declare function hold(o: Param): A;",
        "declare function hold(o: { key: number }): B;",
        "hold({ key: 1 }).run(); // parameter",
        // Read types on both sides: the choice stands.
        "pick({ key: 1 }).run(); // read",
        "declare global {",
        "  interface Base { run(): void }",
        "  interface Router extends Base { own(): void }",
        "  interface Own { twice(): void }",
        "}",
        "export function go(r: Router, o: Own) {",
        "  r.run(); // inherited",
        "  r.own(); // own",
        "  o.twice(); // twice",
        "}",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const at = (marker, name) =>
        callOn(graph, "use.ts", `// ${marker}`, name);
      for (const marker of [
        "property",
        "options",
        "conditional",
        "callback",
        "tagged",
        "later",
        "key",
        "mapped",
        "event",
        "named",
        "predicate",
        "keys",
        "constraint",
        "parameter",
        "inherited",
      ])
        failedLink(at(marker, "run"), { file: "data.ts" }, marker);
      failedLink(at("twice", "twice"), { file: "data.ts" }, "twice");
      flagged(graph, at("read", "run"), "use.ts#B.run", "read");
      flagged(graph, at("plain", "run"), "use.ts#B.run", "plain");
      flagged(graph, at("own", "own"), "use.ts#global.Router.own", "own");
    },
  );
});

test("a config edit re-decides JavaScript syntax failures, and the update matches a cold index", async () => {
  const config = (experimentalDecorators) =>
    JSON.stringify({
      compilerOptions: { allowJs: true, experimentalDecorators, types: [] },
      include: ["*.js"],
    });
  const files = {
    "tsconfig.json": config(false),
    "syntax.js": "export function f() {}\ntype Token = number;\n",
    "decorated.js": "export class C { method(@tag value) { return value; } }\n",
    "main.js": 'import { f } from "./syntax.js";\nf();\n',
  };
  await project(files, async (graph, report) => {
    assert.deepEqual(report.failed.sort(), ["decorated.js", "syntax.js"]);
    assert.deepEqual((await graph.reindex()).failed.sort(), [
      "decorated.js",
      "syntax.js",
    ]);
    await graph.write("tsconfig.json", config(true));
    const changed = await graph.reindex();
    assert.deepEqual(changed.failed, ["syntax.js"]);
    const cold = join(dirname(graph.database), "cold.sqlite");
    const store = openSqliteGraphStore(cold, graph.store.projectId);
    try {
      await indexProject(
        graph.root,
        registry(),
        graphStore.graphStorage(store),
      );
    } finally {
      graphStore.close(store);
    }
    assert.deepEqual(
      compareRows(storeRows(graph.database), storeRows(cold)),
      [],
    );
  });
});
