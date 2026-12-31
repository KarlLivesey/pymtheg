// SPDX-License-Identifier: MIT
import { knownCallers } from "../dist/graph/known-callers.js";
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
      // Two that were nothing once share no object; a symbol names no member.
      "plain.ts": `let list: string[] | undefined = ['a'];
        list.push('b'); list = undefined;
        let hooks: { push?: unknown } | undefined = {};
        hooks.push = () => {}; hooks = undefined;
        declare const key: unique symbol;
        const made = ['a'];
        const again: any = made;
        again[key] = 1; again.shift = () => 'b';
        made.pop(); made.shift();`,
      // An assertion around it hides no write.
      "asserted.ts": `const one = { run() {} }, two = { run() {} };
        let now = one, then = one, loop = one, some = one, first = one;
        (now as unknown) = two; (<unknown>then) = two;
        for ((loop as unknown) of [two]) void 0;
        const get = () => now, last = () => then, each = () => loop;
        get().run(); last().run(); each().run();
        // A default in a pattern is given only where there is nothing else.
        ({ handler: (some!) = one } = { handler: two }); [first = one] = [two];
        const either = () => some, begin = () => first;
        either().run(); begin().run();
        export {};`,
      "types/patched-fs/package.json":
        '{"name":"patched-fs","types":"index.d.ts"}',
      "types/patched-fs/index.d.ts": `declare module 'patched-fs' {
        export function statSync(path: string): unknown;
        export function existsSync(path: string): boolean;
      }`,
      "tsconfig.json":
        '{"compilerOptions":{"typeRoots":["./types"],"types":["patched-fs"]},"files":["typed.ts","plain.ts","asserted.ts"]}',
      "jsconfig.json": '{"files":["use.cjs"]}',
    },
    async (graph, report) => {
      clean(report);
      const call = (file, name) => graph.link(file, name, "calls");
      assert.deepEqual(
        graphStore
          .linksForFile(graph.store, "asserted.ts")
          .filter(
            ({ kind, targetName }) =>
              kind === "calls" && targetName.endsWith("run"),
          )
          .map(({ data }) => data.reason ?? data.targets.length),
        [2, 2, ...Array(3).fill("receiver-unverified")],
      );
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
      assert.deepEqual(
        ["push", "pop", "shift"].map(
          (name) => call("plain.ts", name).libraries?.[0]?.symbol,
        ),
        ["Array.prototype.push", "Array.prototype.pop", undefined],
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
    "class Disk implements Saver { persist() {} }",
    "declare const anySaver: Saver, both: Saver | Disk;",
    "both.persist();",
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
      // A call through the declared member is a possible call of the value; one
      // that leads there for certain is not, and takes no room.
      const may = (name, limit) =>
        possibleCalls(graph.store, graph.symbol("use.ts", name), limit).map(
          (call) => [call.matchKind, call.link.targetName],
        );
      assert.deepEqual(may("saver.persist", 10), [
        ["interface-method", "both.persist"],
        ["interface-method", "anySaver.persist"],
      ]);
      assert.deepEqual(may("Disk.persist", 1), [
        ["interface-method", "anySaver.persist"],
      ]);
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
    "declare function both<T, U>(one: T, other: U): T & U;",
    "declare const pushed: { push(item: number): number };",
    "let joined = both([1], pushed);",
    "joined.push(1);",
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
      assert.equal(
        knownCallers(callOn("legacy.old();").data),
        "Possible: legacy.old, which the compiler names. It may be something else too.",
      );
      // A member of two types: the array's own `push` stands beside it.
      const joined = callOn("joined.push(1);");
      assert.equal(joined.resolution, "unresolved");
      assert.equal(
        knownCallers(joined.data),
        "Possible: pushed.[type].push, Array.prototype.push (es), which the compiler names. It may be something else too.",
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
    function oldest() {}
    const defined = { resolveOldest: oldest };
    Reflect.defineProperty(defined, "resolveOldest", { value() {} });
    defined.resolveOldest();
    const taken = { resolveOldest: oldest };
    Reflect.deleteProperty(taken, "resolveOldest");
    taken.resolveOldest();
    const inherits = { resolveOldest: oldest };
    Reflect.setPrototypeOf(inherits, backup());
    inherits.resolveOldest();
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
        "defined.resolveOldest",
        "taken.resolveOldest",
        "inherits.resolveOldest",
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
    // One of the same name is another.
    apart: [
      `import { apart } from "../lib/other.js";\nimport { Y } from "../lib/kinds.js";\napart(new Y());\n`,
      ["X"],
    ],
    broken: ["broken(new Y());\nconst = ;\n", ["X"]],
    passed: [
      'import { passed } from "../lib/passed.js";\nimport { Y } from "../lib/kinds.js";\nconst on = (item) => passed(item);\non(new Y());\n',
      ["X", "Y"],
    ],
    // What a function gives back of what it was handed is each caller's own.
    returned: [
      'import { returned } from "../lib/returned.js";\nimport { Y } from "../lib/kinds.js";\nfunction same(item) { return item; }\nconst value = same(new Y());\nreturned(value);\n',
      ["X"],
    ],
  };
  const files = {
    "tsconfig.json":
      '{"compilerOptions":{"allowJs":true,"module":"nodenext"},"include":["lib","use","own"]}',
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
    "lib/steps.js": "export function steps(next) { next(); }\n",
    "use/steps.js":
      'import { steps } from "../lib/steps.js";\nsteps([][Symbol.iterator]);\nclass Own { #go() {} run() { steps(this.#go); } }\nvoid Own;\n',
    "lib/trims.js": "export function trims(text) { text.trim(); }\n",
    "use/trims.js":
      'import { trims } from "../lib/trims.js";\ntrims(" a");\ntrims(globalThis.other);\n',
  };
  for (const [name, [second, , extension = "js"]] of Object.entries(ways)) {
    files[`lib/${name}.js`] = starts(name);
    files[`use/${name}-first.js`] = call(name, "new X()");
    files[`use/${name}-second.${extension}`] = second;
  }
  // Values that reach a function another way: through a result of another
  // file's function, an object, a default.
  const run =
    'import { given } from "./made.js";\nfunction run(plugin) { plugin.start(); }\nrun(given(1));\n';
  const own = {
    made: [
      `import { made } from "./made.js";\n${run}run(made(1));\n`,
      ["X", "Y"],
    ],
    kept: [`${run}const kit = { run };\nkit.run(new Y());\n`, ["X", "Y"]],
    replaced: [
      `${run.replace("plugin)", "plugin = /** @type {any} */ (new Y()))")}run(undefined);\n`,
      ["X", "Y"],
    ],
    // What it gives rests on the call, which is not followed.
    generic: [
      `${run.replace("plugin", "plugin: any")}function pick<T>(value: T, other: any): T { return value; }\nconst kept: any = { item: new Y() };\nrun(pick(kept.item, {}));\n`,
      ["X"],
      "ts",
    ],
  };
  for (const [name, [text, , extension = "js"]] of Object.entries(own))
    files[`own/${name}.${extension}`] =
      `import { X, Y } from "../lib/kinds.js";\nvoid [X, Y];\n${text}`;
  files["own/made.ts"] =
    'import { X, Y } from "../lib/kinds.js";\nexport function made(on: any): any { void on; return new Y(); }\nexport function given(on: any): any { void on; return new X(); }\n';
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
  });
  for (const name of ["inside", "later"]) delete files[`lib/${name}.js`];
  // Two function types alike but for what they give two calls on.
  files["lib/deep.js"] =
    "export function deep(make) { make()().start(); }\nexport function keep(any) { any.none(); }\n";
  for (const kind of ["X", "Y"])
    files[`use/deep-${kind}.ts`] =
      `import { deep, keep } from "../lib/deep.js";\nimport { ${kind} } from "../lib/kinds.js";\ninterface Factory${kind} { (): ${kind} }\ndeclare const make: Factory${kind};\nkeep(new ${kind}());\nkeep(make);\ndeep(() => make);\n`;
  await project(files, async (graph) => {
    const file = {
      inside: "lib/inside.ts",
      later: "lib/later.cjs",
    };
    const targets = (link) =>
      link.data.targets?.map(({ key }) => key.replace("method:", "")) ?? [];
    // Functions alone have no name here: which one the compiler gives them, and
    // how it numbers it, is not the same elsewhere.
    const { types } = JSON.parse(
      graphStore.getFile(graph.store, "use/steps.js").result.data.handed,
    );
    assert.deepEqual(
      types.map(({ id }) => id.split(" ")[0]),
      ["", ""],
    );
    assert.deepEqual(targets(graph.link("lib/deep.js", "start", "calls")), [
      "X.start",
      "Y.start",
    ]);
    for (const [name, [, kinds]] of Object.entries(ways)) {
      const link = graph.link(file[name] ?? `lib/${name}.js`, "start", "calls");
      const said = JSON.stringify(link.data);
      assert.deepEqual(
        targets(link),
        kinds.map((kind) => `${kind}.start`),
        `${name} ${said}`,
      );
      // However many callers are known: other code can call it too.
      assert.equal(link.resolution, "unresolved", said);
      assert.ok(
        link.data.callers.from.some(
          ({ file }) => file === `use/${name}-first.js`,
        ),
        said,
      );
    }
    assert.equal(
      knownCallers(graph.link("lib/called.js", "start", "calls").data),
      "Possible: X.start, Y.start, by what the project shows (use/called-first.js#use, use/called-second.js#use). Other code may call called too.",
    );
    const names = Array.from({ length: 10 }, (_, at) => `k${at}`);
    assert.equal(
      knownCallers({
        targets: names.map((name) => ({ file: "a.ts", key: `method:${name}` })),
        callers: { of: ["run"], from: [{ file: "a.ts" }], more: true },
      }),
      "Possible: k0, k1, k2, k3, k4, k5, k6, k7 and 2 more, by what the project shows (a.ts and more). Other code may call run too.",
    );
    // A name of the graph alone is no name to call it by.
    for (const name of ["default", "outer.[local].inner"])
      assert.match(
        knownCallers({ callers: { of: [name], from: [{ file: "a.ts" }] } }),
        /Other code may call it too\.$/,
      );
    for (const [name, [, kinds, extension = "js"]] of Object.entries(own)) {
      const link = graph.link(`own/${name}.${extension}`, "start", "calls");
      const said = `${name} ${JSON.stringify(link.data)}`;
      assert.deepEqual(
        targets(link),
        kinds.map((kind) => `${kind}.start`),
        said,
      );
      assert.equal(link.resolution, "unresolved", said);
    }
    // It hands over nothing that is known, and is not named.
    assert.deepEqual(
      graph.link("lib/missing.js", "start", "calls").data.callers,
      {
        of: ["missing"],
        from: [{ file: "use/missing-first.js", symbol: "use" }],
      },
    );
    const written = graph.link("lib/written.js", "start", "calls");
    assert.equal(written.resolution, "unresolved");
    // What it may be in a library says why it is no answer.
    const [trimmed] = graph.link("lib/trims.js", "trim", "calls").data
      .possibleLibraries;
    assert.equal(trimmed.symbol, "String.prototype.trim");
    assert.equal(trimmed.reason, "callers-not-all-known");
  });
});
