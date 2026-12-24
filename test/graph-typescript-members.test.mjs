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
        ["port.run();", "any-receiver"],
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
      // What the checker names is still shown, as possible.
      assert.deepEqual(
        callOn("legacy.old();").data.targets.map(({ key }) => key),
        ["method:legacy.old"],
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
        assert.ok(call.data.targets.length, `${at}: shown as possible`);
      }
    },
  );
});
