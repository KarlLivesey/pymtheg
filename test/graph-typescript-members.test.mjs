// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.ts";
import * as graphStore from "../dist/graph/store.js";
import { possibleCalls } from "../dist/graph/command-possible.js";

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

test("package members use their declarations through returns and re-exports", async () => {
  await project(
    {
      "package.json":
        '{"dependencies":{"browser-kit":"^2","uncaptured-kit":"^1"}}',
      "tsconfig.json":
        '{"compilerOptions":{"paths":{"browser-kit":["./vendor/kit/index.d.ts"]}}}',
      "vendor/kit/package.json": '{"name":"browser-kit","types":"index.d.ts"}',
      "vendor/kit/index.d.ts": `export interface Page { locator(selector: string): Locator }
      export type Locator = { click(): void };
      export interface A { run(): void; one(): void }
      export interface B { run(): void; two(): void }
      export declare function page(): Page;`,
      "barrel.ts": `export { page as open } from 'browser-kit';
      export type { A, B } from 'browser-kit';
      export type { Page as UnknownPage } from 'uncaptured-kit';`,
      "main.ts": `import { open, type A, type B, type UnknownPage } from './barrel';
      open().locator('input[name="lastName"]').click();
      declare const union: A | B;
      declare const both: A & B;
      declare const page: UnknownPage;
      declare function fetchPage(): UnknownPage;
      declare const unknown: any;
      union.run(); both.run(); both.one(); page.locator('input');
      fetchPage().locator('input'); unknown.locator('input');`,
    },
    async (graph, report) => {
      clean(report);
      const call = (name) =>
        graphStore
          .links(graph.store)
          .find(
            (link) =>
              link.file === "main.ts" &&
              link.kind === "calls" &&
              link.targetName === name,
          );
      assert.deepEqual(libraryTarget(call("(expression).click")), {
        ecosystem: "npm",
        unit: "browser-kit",
        symbol: "Locator.click",
        evidence: "declaring-owner",
      });
      assert.equal(libraryTarget(call("both.one")).symbol, "A.prototype.one");
      for (const name of ["union.run", "both.run"]) {
        const match = call(name);
        assert.equal(match.resolution, "resolved");
        assert.deepEqual(match.libraries.map(({ symbol }) => symbol).sort(), [
          "A.prototype.run",
          "B.prototype.run",
        ]);
      }
      for (const text of ["page.locator", "(expression).locator"])
        assert.deepEqual(libraryTarget(call(text)), {
          ecosystem: "npm",
          unit: "uncaptured-kit",
          evidence: "import-path",
        });
      assert.equal(call("unknown.locator").data.reason, "any-receiver");
    },
  );
});

test("writes to a module binding withhold only the affected member names", async () => {
  await project(
    {
      "package.json": '{"dependencies":{"patched-fs":"^1"}}',
      "use.cjs": `const fs = require('node:fs');
        const alias = fs;
        alias.readFileSync('x'); fs.statSync('x'); fs.unlinkSync('x'); fs.existsSync('x');
        fs.writeFileSync('x');
        fs.readFileSync = () => 'fake';
        alias.writeFileSync = () => null;
        Object.assign(fs, { statSync: () => null });
        delete fs['unlinkSync'];
        function unrelated(fs) { fs.existsSync = () => false; }`,
      "typed.ts": `import * as fs from 'patched-fs';
        fs.statSync('x'); fs.statSync = () => null;
        fs.existsSync('x');`,
      "types/patched-fs/package.json":
        '{"name":"patched-fs","types":"index.d.ts"}',
      "types/patched-fs/index.d.ts": `declare module 'patched-fs' {
        export function statSync(path: string): unknown;
        export function existsSync(path: string): boolean;
      }`,
      "tsconfig.json":
        '{"compilerOptions":{"typeRoots":["./types"],"types":["patched-fs"]},"files":["typed.ts"]}',
      "jsconfig.json": '{"files":["use.cjs"]}',
    },
    async (graph, report) => {
      clean(report);
      const call = (file, name) => graph.link(file, name, "calls");
      for (const name of [
        "readFileSync",
        "statSync",
        "unlinkSync",
        "writeFileSync",
      ])
        assert.deepEqual(libraryTarget(call("use.cjs", name)), {
          ecosystem: "node",
          unit: "fs",
          evidence: "import-path",
        });
      assert.equal(
        libraryTarget(call("use.cjs", "existsSync")).symbol,
        "existsSync",
      );
      assert.deepEqual(libraryTarget(call("typed.ts", "statSync")), {
        ecosystem: "npm",
        unit: "patched-fs",
        evidence: "import-path",
      });
      assert.equal(
        libraryTarget(call("typed.ts", "existsSync")).symbol,
        "existsSync",
      );
    },
  );
});

test("checkout member chains use typed declarations and preserve open receivers", async () => {
  const source = [
    "class A { run() {} }",
    "class B { run() {} }",
    "class Holder { x = { y: new A() }; use() { this.x.y.run(); } }",
    "const chain = { b: { c() {} } };",
    'const one = { nested: { run: () => "one" as const } };',
    'const two = { nested: { run: () => "two" as const } };',
    "declare const choose: boolean;",
    "const either = choose ? one : two;",
    "function make() { return { nested: { run() {} } }; }",
    "async function later() { return new A(); }",
    "function save() {}",
    "const api = { load() {}, save, [7]() {} };",
    "function local() {",
    "  const write = () => {};",
    "  const ops = { write };",
    "  ops.write();",
    "}",
    "declare const maybe: { b: A } | undefined;",
    "declare const variant: { b: A | B };",
    "declare const openReceiver: A | Record<string, () => void>;",
    "declare const unchecked: any;",
    "declare const opaque: unknown;",
    "declare const dict: { [key: string]: () => void };",
    "declare const record: Record<string, () => void>;",
    "declare const fromLib: string | undefined;",
    "declare const key: string;",
    "declare const inferred: { run: () => void };",
    "type Run = typeof inferred.run;",
    "inferred.run();",
    "chain.b.c();",
    "either.nested.run();",
    "make().nested.run();",
    "async function then() { (await later()).run(); }",
    'maybe?.b["run"]();',
    'maybe?.["b"]["run"]();',
    "variant.b.run();",
    "openReceiver.run();",
    "unchecked.run();",
    "opaque.run();",
    "dict.missing();",
    'dict["literal"]();',
    "record.missing();",
    "api.load();",
    "api.save();",
    "api[7]();",
    "api[key]();",
    "fromLib?.trim();",
    'fromLib?.["trim"]();',
    // An `any` parameter is what its visible calls pass in.
    "function start(app: any) { app.run(); }",
    "start(new A());",
    "export function open(port: any) { port.run(); }",
    "open(new A());",
    // A member of a written type, whatever value flows in.
    "type Checker = { htmlEqual(a: string): void };",
    "interface Config { test?: (args: { check: Checker }) => void }",
    "function makeSuite() { return { test: (config: Config) => config }; }",
    "const suite = makeSuite();",
    "Object.assign(suite, (globalThis as any).extra);",
    "suite.test({ test({ check }) { check.htmlEqual('x'); } });",
    // An object literal's function value implements its written type's member.
    "interface Saver { persist(): void }",
    "const saver: Saver = { persist() {} };",
    "declare const anySaver: Saver;",
    "anySaver.persist();",
  ].join("\n");
  await project(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, target: "es2022" },
      }),
      "use.ts": source,
    },
    async (graph, report) => {
      clean(report);
      const calls = graphStore
        .links(graph.store)
        .filter((link) => link.kind === "calls");
      const callOn = (line) => {
        const start = source.indexOf(line);
        const end = start + line.length;
        return calls
          .filter((link) => link.range.start >= start && link.range.end <= end)
          .sort((a, b) => b.range.end - a.range.end)[0];
      };
      for (const [line, identity] of [
        ["this.x.y.run();", "A.run"],
        ["chain.b.c();", "chain.[object].b.c"],
        ["make().nested.run();", "make.[return].[object].nested.run"],
        ["(await later()).run();", "A.run"],
        ['maybe?.b["run"]();', "A.run"],
        ['maybe?.["b"]["run"]();', "A.run"],
        ["api.load();", "api.load"],
        ["api.save();", "save"],
        ["api[7]();", "api.[7]"],
        ["ops.write();", "local.[local].ops.[object].write"],
        // C-41: the receiver's declaration writes the type literal.
        ["inferred.run();", "inferred.[type].run"],
        ["app.run();", "A.run"],
        // Exported, but no other file calls it and no package shows it.
        ["port.run();", "A.run"],
        ["check.htmlEqual('x');", "Checker.[type].htmlEqual"],
      ])
        assert.equal(graph.target(callOn(line)), `use.ts#${identity}`, line);
      assert.deepEqual(graph.candidates(callOn("variant.b.run();")), [
        "use.ts#A.run",
        "use.ts#B.run",
      ]);
      assert.deepEqual(graph.candidates(callOn("either.nested.run();")), [
        "use.ts#one.[object].nested.run",
        "use.ts#two.[object].nested.run",
      ]);
      for (const line of ["fromLib?.trim();", 'fromLib?.["trim"]();'])
        assert.deepEqual(libraryTarget(callOn(line)), {
          ecosystem: "typescript-lib",
          unit: "es",
          symbol: "String.prototype.trim",
          evidence: "declaring-owner",
        });
      for (const [line, reason] of [
        ["openReceiver.run();", "index-signature"],
        ["unchecked.run();", "any-receiver"],
        ["opaque.run();", "unknown-receiver"],
        ["dict.missing();", "index-signature"],
        ['dict["literal"]();', "index-signature"],
        ["record.missing();", "index-signature"],
        ["api[key]();", "no-symbol"],
      ]) {
        const call = callOn(line);
        assert.equal(call.resolution, "unresolved", line);
        assert.equal(call.data.reason, reason, line);
        assert.deepEqual(call.candidates, [], line);
      }
      assert.equal(
        graph.target(graph.link("use.ts", "inferred.run", "references")),
        "use.ts#inferred.[type].run",
      );
      assert.equal(
        graph.target(graph.link("use.ts", "persist", "implements")),
        "use.ts#Saver.persist",
      );
      // A call through the declared member is a possible call of the value.
      assert.deepEqual(
        possibleCalls(
          graph.store,
          graph.symbol("use.ts", "saver.persist"),
          10,
        ).map((call) => [call.matchKind, call.link.targetName]),
        [["interface-method", "anySaver.persist"]],
      );
    },
  );
});

test("object-member calls account for every explicit producer and withhold opaque ones", async () => {
  const source = [
    "declare const flag: boolean, key: number;",
    "function createLogger(on: boolean) {",
    "  if (!on) return { log() {} };",
    "  return { log(m: string) { console.log(m); } };",
    "}",
    'createLogger(true).log("x");',
    "function make(flag) { if (flag) return { run() { return 1 } }; return { run() { return 2 } } }",
    "make(flag).run()",
    "function readMode(mode: number) {",
    "  switch (mode) {",
    '    case 0: return { read() { return "first"; } };',
    '    default: return { read() { return "second"; } };',
    "  }",
    "}",
    "readMode(key).read();",
    // Redux Toolkit's anySignal returns a no-op clear for the empty input
    // and a cleanup function otherwise (query/utils/signals.ts:25,37).
    "function anySignal(signals: AbortSignal[]) {",
    "  const controller = new AbortController();",
    "  const signal = controller.signal;",
    "  if (!signals.length) return { signal, clear: () => {} };",
    "  return { signal, clear: () => controller.abort() };",
    "}",
    "const composedSignal = anySignal([]);",
    "composedSignal?.clear();",
    "const choice = flag ? { take() { return 1; } } : { take() { return 2; } };",
    "choice.take();",
    "const nullable = flag ? { pick() { return 1; } } : null;",
    "const otherwise = nullable ?? { pick() { return 2; } };",
    "otherwise.pick();",
    "const viaOr = nullable || { pick() { return 3; } };",
    "viaOr.pick();",
    "function reassigned() {",
    "  let lr = { run() { return 1; } };",
    "  lr = { run() { return 2; } };",
    "  lr.run();",
    "}",
    "function mutateAlias() {",
    "  const holder = { inner: { next() { return 1; } } };",
    "  const alias = holder;",
    "  alias.inner = { next() { return 2; } };",
    "  holder.inner.next();",
    "}",
    "class Changing {",
    "  state = { update() { return 1; } };",
    "  set() { this.state = { update() { return 2; } }; }",
    "  call() { this.state.update(); }",
    "}",
    "function values(index: number) {",
    "  const first = { item() { return 1; } };",
    "  const second = { item() { return 2; } };",
    "  const list = [first, second];",
    "  list[index]!.item();",
    "  list[0]!.item();",
    "  const direct = [{ item() { return 1; } }, { item() { return 2; } }];",
    "  direct[index]!.item();",
    "}",
    "let legacy = { old() { return 1; } };",
    "legacy = { old() { return 2; } };",
    "legacy.old();",
    "const legacyFirst = { inspect() { return 1; } };",
    "const legacySecond = { inspect() { return 2; } };",
    "const legacyList = [legacyFirst, legacySecond];",
    "legacyList[key].inspect();",
    "const legacyChoice = flag ? legacyFirst : legacySecond;",
    "legacyChoice.inspect();",
  ].join("\n");
  await project(
    {
      "use.ts": source,
      "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    },
    async (graph, report) => {
      clean(report);
      const calls = graphStore
        .links(graph.store)
        .filter((link) => link.kind === "calls");
      const symbols = new Map(
        graphStore
          .findSymbols(graph.store)
          .map((symbol) => [symbol.id, symbol]),
      );
      const callOn = (line) => {
        const start = source.indexOf(line);
        const end = start + line.length;
        return calls
          .filter((link) => link.range.start >= start && link.range.end <= end)
          .sort((a, b) => b.range.end - a.range.end)[0];
      };
      for (const [line, expected] of [
        [
          'createLogger(true).log("x");',
          ["log() {}", "log(m: string) { console.log(m); }"],
        ],
        ["make(flag).run()", ["run() { return 1 }", "run() { return 2 }"]],
        [
          "readMode(key).read();",
          ['read() { return "first"; }', 'read() { return "second"; }'],
        ],
        [
          "composedSignal?.clear();",
          ["clear: () => {}", "clear: () => controller.abort()"],
        ],
        ["choice.take();", ["take() { return 1; }", "take() { return 2; }"]],
        ["otherwise.pick();", ["pick() { return 1; }", "pick() { return 2; }"]],
        ["viaOr.pick();", ["pick() { return 1; }", "pick() { return 3; }"]],
      ]) {
        const call = callOn(line);
        assert.equal(call.resolution, "resolved", line);
        const declarations = call.candidates
          .map(({ id }) => symbols.get(id).range)
          .map(({ start, end }) => source.slice(start, end))
          .sort();
        assert.deepEqual(declarations, expected.sort(), line);
      }
      for (const [line, reason] of [
        ["lr.run();", "multiple-object-producers"],
        // C-41 review 2: the walk counts every write to a member
        // (`alias.inner = …`, `this.state = …` in another method): two
        // producers, one of them without an anchor.
        ["holder.inner.next();", "multiple-object-producers"],
        ["this.state.update();", "multiple-object-producers"],
        ["list[index]!.item();", "object-producer-unverified"],
        ["list[0]!.item();", "object-producer-unverified"],
      ]) {
        const call = callOn(line);
        assert.equal(call.resolution, "unresolved", line);
        assert.equal(call.data.reason, reason, line);
      }
      assert.equal(callOn("direct[index]!.item();").resolution, "unresolved");
      // Members of literals bound to names (anchored): before C-41 the
      // checker's single declaration stood, a wrong definite link when the
      // receiver's value chose. Now the receiver's chain is walked to its
      // producers (C-41): `legacyList[key]` gives both elements' members,
      // and `legacy` is a script's top-level `let`, which any file can
      // assign.
      const outcome = (line) => {
        const call = callOn(line);
        return call.targetId
          ? graph.target(call)
          : call.resolution === "resolved"
            ? graph.candidates(call)
            : `${call.resolution}:${call.data.reason}`;
      };
      assert.deepEqual(
        Object.fromEntries(
          [
            "legacy.old();",
            "legacyList[key].inspect();",
            "legacyChoice.inspect();",
          ].map((line) => [line, outcome(line)]),
        ),
        {
          "legacy.old();": "unresolved:receiver-unverified",
          "legacyChoice.inspect();": [
            "use.ts#legacyFirst.inspect",
            "use.ts#legacySecond.inspect",
          ],
          // An element access the producers cannot follow: the checker's
          // answer stands.
          "legacyList[key].inspect();": [
            "use.ts#legacyFirst.inspect",
            "use.ts#legacySecond.inspect",
          ],
        },
      );
    },
  );
});

test("static object destructuring follows factory members and reachable defaults", async () => {
  // Redux Toolkit's ownRequestResult tests take gate from setup().
  const source = `
    import { serviceKey } from "./keys";
    declare const flag: boolean;
    declare function submit(value: unknown): void;
    declare const service: Function & { gate: unknown };
    Object.defineProperty(service, "name", { value: "service" });
    Object.defineProperty(service, serviceKey, { value: "service metadata" });
    function createDeferredQueue() { return { resolveOldest() {} }; }
    function setup() { const gate = createDeferredQueue(); return { gate }; }
    function nested() { return { layer: { item: createDeferredQueue() } }; }
    function maybeQueue() { return { gate: flag ? createDeferredQueue() : undefined }; }
    function maybeMissing() { return flag ? { gate: createDeferredQueue() } : {}; }
    function nullableQueue() { return { gate: flag ? createDeferredQueue() : null }; }
    function backup() { return { resolveOldest() { return 2; } }; }
    const other = { resolveOldest() {} };
    other.resolveOldest = () => {};
    const { gate } = setup();
    submit(gate);
    gate.resolveOldest();
    const { layer: { item: renamed } } = nested();
    renamed.resolveOldest();
    const { gate: defaulted = backup() } = maybeQueue();
    defaulted.resolveOldest();
    const { gate: missing = backup() } = maybeMissing();
    missing.resolveOldest();
    const { gate: nullable = backup() } = nullableQueue();
    nullable?.resolveOldest();
    let { gate: reassigned } = setup();
    reassigned = backup();
    reassigned.resolveOldest();
    function mutable() { return { changing: createDeferredQueue() }; }
    const holder = mutable();
    holder.changing = backup();
    const { changing } = holder;
    changing.resolveOldest();
    function reflectiveSetup() { return { reflected: createDeferredQueue() }; }
    const reflective = reflectiveSetup();
    Reflect.set({ reflected: createDeferredQueue() }, "reflected", backup(), reflective);
    const { reflected } = reflective;
    reflected.resolveOldest();
    const extended = {};
    Object.assign(extended, { added: backup() });
    const { added = createDeferredQueue() } = extended as { added?: ReturnType<typeof createDeferredQueue> };
    added.resolveOldest();
  `;
  await project(
    {
      "keys.ts": 'export const serviceKey = "metadata";',
      "use.ts": source,
      "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    },
    async (graph, report) => {
      clean(report);
      const primary =
        "use.ts#createDeferredQueue.[return].[object].resolveOldest";
      const backup = "use.ts#backup.[return].[object].resolveOldest";
      const callAt = (expression) => {
        const end = source.indexOf(`${expression}();`) + expression.length;
        const call = graphStore
          .links(graph.store)
          .find((link) => link.kind === "calls" && link.range.end === end);
        assert.ok(call, expression);
        return call;
      };
      for (const at of [
        "gate.resolveOldest",
        "renamed.resolveOldest",
        "nullable?.resolveOldest",
      ]) {
        const call = callAt(at);
        assert.equal(call.resolution, "resolved", at);
        assert.equal(graph.target(call), primary, at);
      }
      for (const at of [
        "defaulted.resolveOldest",
        "missing.resolveOldest",
        "reassigned.resolveOldest",
      ]) {
        const call = callAt(at);
        assert.equal(call.resolution, "resolved", at);
        assert.deepEqual(graph.candidates(call), [backup, primary], at);
      }
      for (const at of [
        "changing.resolveOldest",
        "reflected.resolveOldest",
        "added.resolveOldest",
      ]) {
        const call = callAt(at);
        assert.equal(call.resolution, "unresolved", at);
        assert.equal(call.data.reason, "object-producer-unverified", at);
      }
    },
  );
});

test("what every caller in the project hands over settles an untyped parameter", async () => {
  const call = (of, value) =>
    `import { ${of} } from "../lib/${of}.js";\nimport { X, Y } from "../lib/kinds.js";\nexport function use() { ${of}(${value}); }\n`;
  /** A function that starts what it is handed. */
  const starts = (name) =>
    `export function ${name}(plugin) { plugin.start(); }\n`;
  // Each function is called with an X from one file, and used in one more way.
  const ways = {
    called: [call("called", "new Y()"), ["X", "Y"]],
    missing: [call("missing", "globalThis.other"), ["X"]],
    spread: [call("spread", "...[new Y()]"), ["X"]],
    handed: [
      'import { handed } from "../lib/handed.js";\nqueueMicrotask(handed);\n',
      ["X"],
    ],
    applied: [
      'import { applied } from "../lib/applied.js";\napplied.call(null, 1);\n',
      ["X"],
    ],
    renamed: [
      'import { renamed as other } from "../lib/renamed.js";\nimport { Y } from "../lib/kinds.js";\nother(new Y());\n',
      ["X", "Y"],
    ],
    named: [
      'import { again } from "../lib/named-again.js";\nimport { Y } from "../lib/kinds.js";\nagain(new Y());\n',
      ["X", "Y"],
    ],
    whole: [
      'import * as all from "../lib/whole.js";\nimport { Y } from "../lib/kinds.js";\nall.whole(new Y());\n',
      ["X", "Y"],
    ],
    anywhere: [
      'import * as all from "../lib/anywhere.js";\nObject.values(all);\n',
      ["X"],
    ],
    kept: [
      'import kit from "../lib/kept-in.js";\nimport { Y } from "../lib/kinds.js";\nkit.kept(new Y());\n',
      ["X", "Y"],
    ],
    taken: [
      'import { Y } from "../lib/kinds.js";\nconst { taken } = await import("../lib/taken.js");\ntaken(new Y());\n',
      ["X"],
    ],
    loaded: ['Object.values(await import("../lib/loaded.js"));\n', ["X"]],
    member: [
      'import { Y } from "../lib/kinds.js";\n(await import("../lib/member.js")).member(new Y());\n',
      ["X", "Y"],
    ],
    grouped: [
      'import { group } from "../lib/group.js";\nObject.values(group);\n',
      ["X"],
    ],
    regrouped: [
      'import { again } from "../lib/regroup.js";\nObject.values(again);\n',
      ["X"],
    ],
    defaulted: [
      'import group from "../lib/default-group.js";\nObject.values(group);\n',
      ["X"],
    ],
    // From a bundle, whose functions are not in the graph.
    bundled: [
      `import { bundled } from "../lib/bundled.js"; import { Y } from "../lib/kinds.js"; export function all() { ${"void 0; ".repeat(3000)} function inner(item) { item.start(); } inner(1); bundled(new Y()); }\n`,
      ["X", "Y"],
    ],
    // Which overload answers is an order nobody wrote: an X or a Y.
    ordered: [
      'import { ordered } from "../lib/ordered.js";\nimport { both } from "../lib/merge.js";\nordered(both.open());\n',
      ["X"],
    ],
    // A value there is, and nothing here says which.
    ambient: [
      'import { ambient } from "../lib/ambient.js";\ndeclare const sink: any;\nambient(sink);\n',
      ["X"],
      "ts",
    ],
    shared: [
      'import { shared } from "../lib/shared.js";\nnamespace Kit { export let sink: any; }\nshared(Kit.sink);\nnamespace Kit { shared(sink); }\n',
      ["X"],
      "ts",
    ],
    // Under a name of the importer's own, or on through another module.
    standard: [
      `import start from "../lib/standard.js";\nimport { Y } from "../lib/kinds.js";\nstart(new Y());\n`,
      ["X", "Y"],
    ],
    again: [
      `import { default as go } from "../lib/again.js";\nimport { Y } from "../lib/kinds.js";\ngo(new Y());\n`,
      ["X", "Y"],
    ],
    onward: [
      `import { one } from "../lib/onward-as.js";\nimport { Y } from "../lib/kinds.js";\none(new Y());\n`,
      ["X", "Y"],
    ],
    inside: [
      `import { Kit } from "../lib/inside.js";\nimport { Y } from "../lib/kinds.js";\nKit.inside(new Y());\n`,
      ["X", "Y"],
    ],
    later: [
      `const { Y } = require("../lib/kinds.js");\nfunction later() { const lib = require("../lib/later.cjs"); lib.go(new Y()); }\nlater();\n`,
      ["X", "Y"],
      "cjs",
    ],
    // By an import that is not followed.
    alias: [
      `import { alias } from "@/alias.js";\nimport { Y } from "../lib/kinds.js";\nalias(new Y());\n`,
      ["X"],
    ],
    rooted: [`import * as all from "lib/rooted";\nall.rooted(1);\n`, ["X"]],
    fresh: [
      `import { fresh } from "../lib/fresh.js?fresh";\nfresh(1);\n`,
      ["X"],
    ],
    built: [`import { built } from "inner";\nbuilt(1);\n`, ["X"]],
    created: [
      `import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("../lib/created.js").created(1);\n`,
      ["X"],
    ],
    actual: [
      `import { other } from "../lib/other.js";\nother.requireActual("../lib/actual.js").actual(1);\n`,
      ["X"],
    ],
    beside: [
      `import { beside } from "../lib/beside.js";\nbeside(1);\n`,
      ["X"],
      "ts",
    ],
    // One of the same name is another. (Only X, and all is known.)
    apart: [
      `import { apart } from "../lib/other.js";\nimport { Y } from "../lib/kinds.js";\napart(new Y());\n`,
      ["X"],
    ],
    // A default stands in for what is undefined.
    replaced: [
      `import { replaced } from "../lib/replaced.js";\nreplaced(undefined);\n`,
      ["X", "Y"],
    ],
    perhaps: [
      `import { perhaps } from "../lib/perhaps.js";\nimport { X } from "../lib/kinds.js";\nfunction outer(plugin?: X) { perhaps(plugin); }\nouter(new X());\nouter();\n`,
      ["X", "Y"],
      "ts",
    ],
    // What a generic function gives rests on its call.
    generic: [
      `import { generic } from "../lib/generic.js";\nimport { Y } from "../lib/kinds.js";\nfunction pick<T>(value: T, other: any): T { return value; }\nconst kept: any = { item: new Y() };\ngeneric(pick(kept.item, {}));\n`,
      ["X"],
      "ts",
    ],
    broken: ["broken(new Y());\nconst = ;\n", ["X"]],
    passed: [
      'import { passed } from "../lib/passed.js";\nimport { Y } from "../lib/kinds.js";\nconst on = (item) => passed(item);\non(new Y());\n',
      ["X", "Y"],
    ],
    returned: [
      'import { returned } from "../lib/returned.js";\nimport { Y } from "../lib/kinds.js";\nfunction same(item) { return item; }\nconst value = same(new Y());\nreturned(value);\n',
      ["X", "Y"],
    ],
  };
  const files = {
    "tsconfig.json":
      '{"compilerOptions":{"allowJs":true,"module":"nodenext"},"include":["lib","use","pkg","inner","shows"]}',
    "package.json": '{"type":"module"}',
    "lib/kinds.ts":
      "export class X { start() {} }\nexport class Y { start() {} }\n",
    "lib/named-again.js": 'export { named as again } from "./named.js";\n',
    "lib/merge.ts":
      'import type { X, Y } from "./kinds.js";\ntype Merge<U> = (U extends unknown ? (arg: U) => void : never) extends (arg: infer I) => void ? I : never;\nexport declare const both: Merge<{ open(): X } | { open(): Y }>;\n',
    "lib/group.js": 'export * as group from "./grouped.js";\n',
    "lib/regroup.js":
      'import * as again from "./regrouped.js";\nexport { again };\n',
    "lib/default-group.js":
      'import * as all from "./defaulted.js";\nexport default all;\n',
    "lib/kept-in.js":
      'import { kept } from "./kept.js";\nexport default { kept };\n',
    // Written to: only a plain assignment is a value.
    "lib/written.js":
      "export function written(plugin) { plugin.start(); ({ plugin } = globalThis); }\n",
    "use/written.js": call("written", "new X()"),
    "lib/trims.js": "export function trims(text) { text.trim(); }\n",
    "use/trims.js":
      'import { trims } from "../lib/trims.js";\ntrims(" a");\ntrims(globalThis.other);\n',
    // Shown to users: by an entry led from its output, or an entry with no
    // source here. The other file of the package is not.
    "pkg/package.json":
      '{"name":"kit","type":"module","exports":{".":"./dist/index.js"}}',
    "pkg/tsconfig.json":
      '{"compilerOptions":{"module":"nodenext","rootDir":"src","outDir":"dist","declaration":true},"include":["src"]}',
    "pkg/src/index.ts": 'export { shown } from "./shown.js";\n',
    "pkg/src/shown.ts":
      'import { X } from "../../lib/kinds.js";\nexport function shown(plugin: any) { plugin.start(); }\nexport function inner(plugin: any) { plugin.start(); }\nshown(new X()); inner(new X());\n',
  };
  for (const [name, [second, , extension = "js"]] of Object.entries(ways)) {
    files[`lib/${name}.js`] = starts(name);
    files[`use/${name}-first.js`] = call(name, "new X()");
    files[`use/${name}-second.${extension}`] = second;
  }
  // Packages whose entry shows a function in another way, or is not all led to
  // sources; the last shows only what it exports.
  const starting = "function run(plugin) { plugin.start(); }\n";
  const packages = {
    object: [
      { main: "index.js" },
      { "index.js": `${starting}module.exports = { run };\n` },
    ],
    required: [
      { main: "index.js" },
      {
        "index.js": 'module.exports = require("./run");\n',
        "run.js": `${starting}module.exports = { run };\n`,
      },
    ],
    spread: [
      { main: "index.js" },
      {
        "index.js": 'module.exports = { ...require("./run") };\n',
        "run.js": `${starting}module.exports = { run };\n`,
      },
    ],
    equals: [
      { main: "index.ts" },
      {
        "index.ts": `${starting.replace("plugin)", "plugin: any)")}export = run;\n`,
      },
    ],
    declared: [
      { main: "dist/index.js", types: "index.d.ts" },
      {
        "index.d.ts": "export {};\n",
        "src.js": `${starting}module.exports = { run };\n`,
      },
    ],
    committed: [
      { main: "dist/index.js" },
      {
        "dist/index.js": `${starting}module.exports = { run };\n`,
        "src.js": `${starting}module.exports = { run };\n`,
      },
    ],
    hidden: [
      { main: "index.js" },
      {
        "index.js":
          'const { run } = require("./run");\nexports.go = () => run(new (require("../../lib/kinds.js").X)());\n',
        "run.js": `${starting}module.exports = { run };\n`,
      },
    ],
  };
  for (const [name, [entry, sources]] of Object.entries(packages)) {
    files[`shows/${name}/package.json`] = JSON.stringify({ name, ...entry });
    for (const [path, text] of Object.entries(sources))
      files[`shows/${name}/${path}`] = text;
    const source = Object.keys(sources).at(-1);
    files[`shows/${name}/test.js`] =
      `import kit from "./${source.replace(".ts", ".js")}";\nimport { X } from "../../lib/kinds.js";\nkit${name === "equals" ? "" : ".run"}(new X());\n`;
  }
  const called = (
    name,
    take = `import { ${name} } from "../lib/${name}.js";`,
  ) => `${take}\nimport { X } from "../lib/kinds.js";\n${name}(new X());\n`;
  Object.assign(files, {
    "lib/standard.js": `export default ${starts("standard").slice(7)}`,
    "use/standard-first.js": called(
      "standard",
      'import standard from "../lib/standard.js";',
    ),
    "lib/again.js": `export default ${starts("again").slice(7)}`,
    "use/again-first.js": called(
      "again",
      'import again from "../lib/again.js";',
    ),
    "lib/onward-as.js":
      'import { onward as own } from "./onward.js";\nexport { own as one };\n',
    "lib/inside.ts":
      "export namespace Kit { export function inside(plugin: any) { plugin.start(); } }\n",
    "use/inside-first.js": called(
      "inside",
      'import { Kit } from "../lib/inside.js";\nconst { inside: other } = {};',
    ).replace("\ninside(", "\nKit.inside("),
    "use/later-first.js":
      'import later from "../lib/later.cjs";\nimport { X } from "../lib/kinds.js";\nlater.go(new X());\n',
    "lib/later.cjs": `${starts("later").slice(7)}module.exports = { go: later };\n`,
    "lib/other.js":
      "export const other = globalThis.other;\nexport function apart(plugin) { void plugin; }\n",
    "lib/beside.js": `import { X } from "./kinds.js";\n${starts("beside")}beside(new X());\n`,
    "lib/beside.d.ts": "export function beside(plugin: any): void;\n",
    "lib/replaced.js":
      'import { Y } from "./kinds.js";\nexport function replaced(plugin = /** @type {any} */ (new Y())) { plugin.start(); }\n',
    "lib/perhaps.ts":
      'import { Y } from "./kinds.js";\nexport function perhaps(plugin: any = new Y()) { plugin.start(); }\n',
    // Another package of the checkout, whose entry is built.
    "inner/package.json":
      '{"name":"inner","private":true,"type":"module","main":"dist/index.js"}',
    "inner/built.js": starts("built"),
    "use/built-first.js": called(
      "built",
      'import { built } from "../inner/built.js";',
    ),
  });
  for (const name of ["inside", "later", "perhaps", "built"])
    delete files[`lib/${name}.js`];
  await project(files, async (graph) => {
    const file = {
      inside: "lib/inside.ts",
      later: "lib/later.cjs",
      perhaps: "lib/perhaps.ts",
      built: "inner/built.js",
    };
    // Only the module itself is read where a declaration file is beside it.
    const first = { beside: "lib/beside.js" };
    const targets = (link) =>
      link.data.targets?.map(({ key }) => key.replace("method:", "")) ?? [];
    for (const [name, [, kinds]] of Object.entries(ways)) {
      const link = graph.link(file[name] ?? `lib/${name}.js`, "start", "calls");
      const said = JSON.stringify(link.data);
      assert.deepEqual(
        targets(link),
        kinds.map((kind) => `${kind}.start`),
        `${name} ${said}`,
      );
      const open = kinds.length === 1 && name !== "apart";
      assert.equal(link.resolution, open ? "unresolved" : "resolved", said);
      assert.equal(!!link.data.callers.unknown, open, said);
      assert.equal(
        !!link.data.assumes?.includes("no-callers-in-unread-files"),
        !open,
        said,
      );
      assert.ok(
        link.data.callers.from.some(
          ({ file }) => file === (first[name] ?? `use/${name}-first.js`),
        ),
        said,
      );
    }
    assert.deepEqual(
      graph.link("lib/missing.js", "start", "calls").data.callers.unknown,
      [
        {
          file: "use/missing-second.js",
          why: "globalThis has no member other",
        },
      ],
    );
    const written = graph.link("lib/written.js", "start", "calls");
    assert.equal(written.resolution, "unresolved");
    // What it may be in a library says why it is no answer.
    const [trimmed] = graph.link("lib/trims.js", "trim", "calls").data
      .possibleLibraries;
    assert.equal(trimmed.symbol, "String.prototype.trim");
    assert.equal(trimmed.reason, "callers-not-all-known");
    for (const [name, [, sources]] of Object.entries(packages)) {
      const file = `shows/${name}/${Object.keys(sources).at(-1)}`;
      const { data, resolution } = graph.link(file, "start", "calls");
      assert.deepEqual(targets({ data }), ["X.start"], name);
      const said = JSON.stringify(data);
      assert.equal(
        resolution,
        name === "hidden" ? "resolved" : "unresolved",
        said,
      );
    }
    const [shown, inner] = graph
      .links("pkg/src/shown.ts", "start", "calls")
      .sort((a, b) => a.range.start - b.range.start);
    assert.equal(shown.resolution, "unresolved");
    assert.deepEqual(shown.data.callers.unknown, [
      { file: "pkg/src/index.ts", why: "shown by the package" },
    ]);
    assert.equal(graph.target(inner), "lib/kinds.ts#X.start");
  });
});
