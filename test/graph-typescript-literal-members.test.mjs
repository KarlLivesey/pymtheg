// SPDX-License-Identifier: MIT
// C-41: members of object literals and type literals as link targets. Each
// positive case was unresolved (`local`) before; the negatives keep their
// outcome. The checker's own declaration list decides: one declaration is a
// definite target, several a candidate set, none or an open index nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import {
  MAX_DEPTH,
  MAX_STEPS,
  receiverStatistics,
  setStepBudget,
} from "../dist/graph/languages/typescript/receiver-arms.js";
import ts from "typescript";

const tsconfig = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
  },
  include: ["src"],
});

/**
 * Indexes `files` and returns, for each `calls` link in `file`, keyed by the
 * line it is on, its outcome: the target's `file#identity`, the sorted
 * candidates, or `<resolution>:<reason>`.
 */
async function outcomes(files, file, byName = false) {
  const scratch = await mkdtemp(join(tmpdir(), "c41-members-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  try {
    for (const [path, text] of Object.entries({
      "tsconfig.json": tsconfig,
      ...files,
    })) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(
      store.findSymbols().map((s) => [s.id, `${s.file}#${s.identity}`]),
    );
    const text = store.getFile(file).text;
    const result = {};
    for (const link of store.links()) {
      if (link.file !== file || link.kind !== "calls") continue;
      const start = text.lastIndexOf("\n", link.range.start - 1) + 1;
      const end = text.indexOf("\n", link.range.start);
      const site = text.slice(start, end < 0 ? undefined : end).trim();
      result[byName ? `${site} @${link.targetName}` : site] =
        link.resolution === "resolved"
          ? symbols.get(link.targetId)
          : link.resolution === "ambiguous"
            ? link.candidates.map(({ id }) => symbols.get(id)).sort()
            : `${link.resolution}:${link.data?.reason ?? ""}`;
    }
    return result;
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

test("a call on a member of a type literal links to that member, as an interface member's does", async () => {
  const got = await outcomes(
    {
      "src/api.ts": [
        "export type Api = { query(): void; run: () => void; nested: { go(): void } };",
        "export declare const api: Api;",
        "export declare const inline: { m(): void; maybe?(): void };",
        "export interface Holder { inner: { q(): void } }",
        "export declare const holder: Holder;",
        "export type Box<X> = { get(): X };",
        "export declare const box: Box<number>;",
        "export interface Plain { m(): void }",
        "export declare const plain: Plain;",
        "",
      ].join("\n"),
      "src/use.ts": [
        'import { api, inline, holder, box, plain } from "./api";',
        "api.query();",
        "api.run();",
        "api.nested.go();",
        "inline.m();",
        "inline.maybe?.();",
        "holder.inner.q();",
        "box.get();",
        "plain.m();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "api.query();": "src/api.ts#Api.[type].query",
    "api.run();": "src/api.ts#Api.[type].run",
    "api.nested.go();": "src/api.ts#Api.[type].nested.go",
    "inline.m();": "src/api.ts#inline.[type].m",
    "inline.maybe?.();": "src/api.ts#inline.[type].maybe",
    "holder.inner.q();": "src/api.ts#Holder.inner.[type].q",
    "box.get();": "src/api.ts#Box.[type].get",
    // An interface member, as before.
    "plain.m();": "src/api.ts#Plain.m",
  });
});

test("type literals with the same member names stay distinct; a written union is a candidate set", async () => {
  const got = await outcomes(
    {
      "src/use.ts": [
        "declare const one: { run(): void };",
        "declare const two: { run(): void };",
        "declare const pick: boolean;",
        "one.run();",
        "two.run();",
        "declare const either: { run(): void } | { run(): void };",
        "either.run();",
        "declare const both: { run(): void } & { stop(): void };",
        "both.stop();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "one.run();": "src/use.ts#one.[type].run",
    "two.run();": "src/use.ts#two.[type].run",
    "either.run();": [
      "src/use.ts#either.[type].[|0].run",
      "src/use.ts#either.[type].[|1].run",
    ],
    "both.stop();": "src/use.ts#both.[type].[&1].stop",
  });
});

test("a computed union of identical type literals is never one definite member", async () => {
  // The checker reduces `pick ? one : two` to one of the two identical
  // literal types, so its declaration list names one member: the walk gives both.
  const got = await outcomes(
    {
      "src/use.ts": [
        "declare const one: { run(): void };",
        "declare const two: { run(): void };",
        "declare const pick: boolean;",
        "(pick ? one : two).run();",
        "const chosen = pick ? one : two;",
        "chosen.run();",
        "function choose() { return pick ? one : two; }",
        "choose().run();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "(pick ? one : two).run();": [
      "src/use.ts#one.[type].run",
      "src/use.ts#two.[type].run",
    ],
    "chosen.run();": ["src/use.ts#one.[type].run", "src/use.ts#two.[type].run"],
    "choose().run();": [
      "src/use.ts#one.[type].run",
      "src/use.ts#two.[type].run",
    ],
  });
});

test("members of type literals in parameters and nested type positions are targets", async () => {
  const got = await outcomes(
    {
      "src/use.ts": [
        "export function render(db: { getConfig(): number }, list: { fn(): void }[]) {",
        "  db.getConfig();",
        "}",
        "declare const box: Promise<{ open(): void }>;",
        "declare const nested: { inner: { go(): void }[] };",
        "declare const pair: [{ a(): void }, { b(): void }];",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "db.getConfig();": "src/use.ts#render.[param:db].[type].getConfig",
  });
});

test("object-literal members: equal names stay distinct; spread, computed keys and reduced unions give no wrong definite link", async () => {
  const got = await outcomes(
    {
      "src/objects.ts": [
        "export const one = { run() {} };",
        "export const two = { run() {} };",
        "const base = { start() {} };",
        "export const spread = { ...base, stop() {} };",
        "const key = 'dyn';",
        "export const computed = { [key]() {}, plain() {} };",
        "declare const pick: boolean;",
        "export const chosen = pick ? one : two;",
        "export const nested = { inner: { go() {} } };",
        "",
      ].join("\n"),
      "src/use.ts": [
        'import { one, two, spread, computed, chosen, nested } from "./objects";',
        "one.run();",
        "two.run();",
        "spread.start();",
        "spread.stop();",
        "computed.dyn();",
        "computed.plain();",
        "chosen.run();",
        "nested.inner.go();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    // Equal member names in two literals: two symbols, never merged.
    "one.run();": "src/objects.ts#one.run",
    "two.run();": "src/objects.ts#two.run",
    // The checker reduces `pick ? one : two` to `one`'s type; the producers
    // give both members (a wrong definite `one.run` before C-41).
    "chosen.run();": ["src/objects.ts#one.run", "src/objects.ts#two.run"],
    // A spread member is the spread object's own declaration.
    "spread.start();": "src/objects.ts#base.start",
    "spread.stop();": "src/objects.ts#spread.stop",
    // A computed key the checker knows as one name ('dyn' from a const).
    "computed.dyn();": "src/objects.ts#computed.[key]",
    "computed.plain();": "src/objects.ts#computed.plain",
    "nested.inner.go();": "src/objects.ts#nested.[object].inner.go",
  });
});

test("a member of a literal bound to a name, through a value that can change, is not one definite link", async () => {
  const got = await outcomes(
    {
      "src/use.ts": [
        "let state = { run() {} };",
        "export function reset() { state = { run() {} }; }",
        "state.run();",
        "declare const pick: boolean;",
        "const first = { stop() {} };",
        "const second = { stop() {} };",
        "(pick ? first : second).stop();",
        "(first ?? second).stop();",
        "first.stop();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "state.run();": "unresolved:multiple-object-producers",
    "(pick ? first : second).stop();": [
      "src/use.ts#first.stop",
      "src/use.ts#second.stop",
    ],
    // `first` is never nullish, so the value is always `first`.
    "(first ?? second).stop();": "src/use.ts#first.stop",
    "first.stop();": "src/use.ts#first.stop",
  });
});

test("member symbols of literals leave every contains link resolved", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "c41-contains-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  try {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "tsconfig.json"), tsconfig);
    await writeFile(
      join(root, "src/api.ts"),
      [
        "export type Api = { query(): void; nested: { go(): void } };",
        "export function render(db: { getConfig(): number }) { db.getConfig(); }",
        "export const one = { run() {}, inner: { go() {} } };",
        "export declare const both: { run(): void } & { stop(): void };",
        "",
      ].join("\n"),
    );
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const members = [...symbols.values()].filter((s) =>
      s.identity.includes(".[type]."),
    );
    assert.ok(members.length >= 4, "type-literal member symbols");
    const contains = store.links().filter((l) => l.kind === "contains");
    assert.ok(contains.length > 0);
    for (const link of contains) {
      assert.equal(link.resolution, "resolved", link.targetName);
      assert.ok(symbols.has(link.targetId), link.targetName);
      assert.ok(symbols.has(link.sourceId), link.targetName);
    }
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("no step of a member call's receiver is a value the checker reduced from several producers", async () => {
  // C-41 review: the object a property is read from can itself be computed,
  // and the checker reduces identical types to one arm. The receiver's chain
  // is walked to its producers: one producer keeps the link, several give a
  // candidate set of each arm's member, and a value the walk cannot follow
  // leaves the call unresolved. Interface and object-literal members too.
  const got = await outcomes(
    {
      "src/use.ts": [
        "type Shim = { process: { argv(): string[] } };",
        "declare const nodeShim: Shim;",
        "declare const webShim: { process: { argv(): string[] } };",
        "declare const isNode: boolean;",
        "const shim = isNode ? nodeShim : webShim;",
        "shim.process.argv();",
        "nodeShim.process.argv();",
        "type Api = { shell: { open(): void } };",
        "declare const desktop: Api | undefined;",
        "declare const web: { shell: { open(): void } };",
        "const api = desktop ?? web;",
        "api.shell.open();",
        "declare const pick: boolean;",
        "declare const a: { util: { run(): void } };",
        "declare const b: { util: { run(): void } };",
        "function choose() { if (pick) return a; return b; }",
        "choose().util.run();",
        "const list = [a, b];",
        "list[1].util.run();",
        "for (const x of list) x.util.run();",
        "list.forEach((c) => c.util.run());",
        "declare const f1: () => { run(): void };",
        "declare const f2: () => { run(): void };",
        "(pick ? f1 : f2)().run();",
        "declare const given: { log: { info(m: string): void } } | undefined;",
        "const ctx = given ?? { log: { info() {} } };",
        "ctx.log.info('x');",
        "declare function same<T>(value: T): T;",
        "same(pick ? a : b).util.run();",
        "same(a).util.run();",
        "[a, b][0]!.util.run();",
        "interface IA { run(): void }",
        "interface IB { run(): void }",
        "declare const ia: IA;",
        "declare const ib: IB;",
        "const ichosen = pick ? ia : ib;",
        "ichosen.run();",
        "const csv = { format() {} };",
        "const tsv = { format() {} };",
        "const formats = [csv, tsv];",
        "formats[1]!.format();",
        "for (const f of formats) f.format();",
        "declare function createApi<T>(config: T): { util: T };",
        "const made = createApi({ run() {} });",
        "made.util.run();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.deepEqual(got, {
    "shim.process.argv(); @shim.process.argv": [
      "src/use.ts#Shim.[type].process.argv",
      "src/use.ts#webShim.[type].process.argv",
    ],
    // A written path stays definite.
    "nodeShim.process.argv(); @nodeShim.process.argv":
      "src/use.ts#Shim.[type].process.argv",
    "api.shell.open(); @api.shell.open": [
      "src/use.ts#Api.[type].shell.open",
      "src/use.ts#web.[type].shell.open",
    ],
    "choose().util.run(); @choose": "src/use.ts#choose",
    "choose().util.run(); @(expression).run": [
      "src/use.ts#a.[type].util.run",
      "src/use.ts#b.[type].util.run",
    ],
    // One element: the right one, where the checker names the first.
    "list[1].util.run(); @(expression).run": "src/use.ts#b.[type].util.run",
    "for (const x of list) x.util.run(); @x.util.run": [
      "src/use.ts#a.[type].util.run",
      "src/use.ts#b.[type].util.run",
    ],
    "list.forEach((c) => c.util.run()); @list.forEach": "library:",
    "list.forEach((c) => c.util.run()); @c.util.run": [
      "src/use.ts#a.[type].util.run",
      "src/use.ts#b.[type].util.run",
    ],
    "(pick ? f1 : f2)().run(); @(expression)": "unresolved:no-symbol",
    // Each arm's member is in a function type's return: no symbol.
    "(pick ? f1 : f2)().run(); @(expression).run":
      "unresolved:reduced-receiver",
    // The literal arm's member has no anchor: its producers decide.
    "ctx.log.info('x'); @ctx.log.info": "unresolved:object-producer-unverified",
    "same(pick ? a : b).util.run(); @same": "src/use.ts#same",
    // A generic call whose type argument was inferred from a reduced value.
    "same(pick ? a : b).util.run(); @(expression).run":
      "unresolved:receiver-unverified",
    "same(a).util.run(); @same": "src/use.ts#same",
    "same(a).util.run(); @(expression).run": "src/use.ts#a.[type].util.run",
    "[a, b][0]!.util.run(); @(expression).run": "src/use.ts#a.[type].util.run",
    // Interface members: main linked `IA.run` only.
    "ichosen.run(); @ichosen.run": ["src/use.ts#IA.run", "src/use.ts#IB.run"],
    // Object-literal members: main linked `csv.format`.
    "formats[1]!.format(); @(expression).format": "src/use.ts#tsv.format",
    "for (const f of formats) f.format(); @f.format": [
      "src/use.ts#csv.format",
      "src/use.ts#tsv.format",
    ],
    "const made = createApi({ run() {} }); @createApi": "src/use.ts#createApi",
    // A literal in a call argument has no symbol (further work).
    "made.util.run(); @made.util.run": "unresolved:local",
  });
});

test("anchored object-literal members through elements, iteration and callbacks are each element's", async () => {
  // C-41 review: main linked each of these to `a.setup`, the first element.
  const got = await outcomes(
    {
      "src/use.ts": [
        "const a = { setup() {} };",
        "const b = { setup() {} };",
        "const list = [a, b];",
        "declare const i: number;",
        "list[i].setup();",
        "list[0].setup();",
        "for (const p of list) p.setup();",
        "for (const q of [a, b]) q.setup();",
        "list.forEach((r) => r.setup());",
        "const impl = { run() {} };",
        "declare const given: { run(): void } | undefined;",
        "const api = given ?? impl;",
        "api.run();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.deepEqual(got, {
    "list[i].setup(); @(expression).setup": [
      "src/use.ts#a.setup",
      "src/use.ts#b.setup",
    ],
    "list[0].setup(); @(expression).setup": "src/use.ts#a.setup",
    "for (const p of list) p.setup(); @p.setup": [
      "src/use.ts#a.setup",
      "src/use.ts#b.setup",
    ],
    "for (const q of [a, b]) q.setup(); @q.setup": [
      "src/use.ts#a.setup",
      "src/use.ts#b.setup",
    ],
    "list.forEach((r) => r.setup()); @list.forEach": "library:",
    "list.forEach((r) => r.setup()); @r.setup": [
      "src/use.ts#a.setup",
      "src/use.ts#b.setup",
    ],
    "api.run(); @api.run": [
      "src/use.ts#given.[type].[|0].run",
      "src/use.ts#impl.run",
    ],
  });
});

test("C-66 withholds a class member when the receiver walk cannot follow a producer", async () => {
  const got = await outcomes(
    {
      "src/use.ts": [
        "export class JsonFormatter { format() { return 'json'; } }",
        "class YamlFormatter { format() { return 'yaml'; } }",
        "declare const name: string;",
        "declare const pick: boolean;",
        "declare const written: JsonFormatter;",
        "const byName = new Map([['json', new JsonFormatter()], ['yaml', new YamlFormatter()]]);",
        "byName.get(name)!.format();",
        "byName.get(name)?.['format']();",
        "new JsonFormatter().format();",
        "written.format();",
        "(pick ? new JsonFormatter() : new YamlFormatter()).format();",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.equal(
    got["byName.get(name)!.format(); @(expression).format"],
    "unresolved:receiver-unverified",
  );
  assert.equal(
    got["byName.get(name)?.['format'](); @(expression)"],
    "unresolved:receiver-unverified",
  );
  assert.equal(got["byName.get(name)!.format(); @byName.get"], "library:");
  assert.equal(
    got["new JsonFormatter().format(); @(expression).format"],
    "src/use.ts#JsonFormatter.format",
  );
  assert.equal(
    got["written.format(); @written.format"],
    "src/use.ts#JsonFormatter.format",
  );
  assert.deepEqual(
    got[
      "(pick ? new JsonFormatter() : new YamlFormatter()).format(); @(expression).format"
    ],
    ["src/use.ts#JsonFormatter.format", "src/use.ts#YamlFormatter.format"],
  );
});

test("the walk keeps what the checker narrows, instantiates or types by context", async () => {
  // C-41 review, from the sweep: none of these is a reduced union, and each
  // keeps the checker's single member.
  const got = await outcomes(
    {
      "src/use.ts": [
        "class Filter { toString(): string { return ''; } }",
        "declare const results: (string | Filter)[];",
        "results.map((r) => (typeof r === 'string' ? r : r.toString()));",
        "class Base { start() {} }",
        "class Fast extends Base { ready() {} }",
        "declare function make(): Base;",
        "const adapter = make();",
        "if (adapter instanceof Fast) adapter.ready();",
        "interface Check<T> { toBe(value: T): void }",
        "declare function expect<T>(actual: T): Check<T>;",
        "declare const pick: boolean;",
        "declare const a: { n: number };",
        "declare const b: { n: number };",
        "expect(pick ? a : b).toBe(a);",
        "class Opt<T> { inner!: T; unwrap() { return this.inner; } }",
        "class NonOpt<T> { inner!: T; unwrap() { return this.inner; } }",
        "declare const wrapped: NonOpt<Opt<number>>;",
        "wrapped.unwrap().unwrap();",
        "interface Action { checked?(state: number): boolean; perform(state: number): boolean }",
        "declare function register(action: Action): Action;",
        "register({ checked: (state) => state > 0, perform(state) { return !this.checked!(state); } });",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.deepEqual(got, {
    "results.map((r) => (typeof r === 'string' ? r : r.toString())); @results.map":
      "library:",
    "results.map((r) => (typeof r === 'string' ? r : r.toString())); @r.toString":
      "src/use.ts#Filter.toString",
    "const adapter = make(); @make": "src/use.ts#make",
    "if (adapter instanceof Fast) adapter.ready(); @adapter.ready":
      "src/use.ts#Fast.ready",
    "expect(pick ? a : b).toBe(a); @expect": "src/use.ts#expect",
    "expect(pick ? a : b).toBe(a); @(expression).toBe": "src/use.ts#Check.toBe",
    "wrapped.unwrap().unwrap(); @wrapped.unwrap": "src/use.ts#NonOpt.unwrap",
    "wrapped.unwrap().unwrap(); @(expression).unwrap": "src/use.ts#Opt.unwrap",
    "register({ checked: (state) => state > 0, perform(state) { return !this.checked!(state); } }); @register":
      "src/use.ts#register",
    "register({ checked: (state) => state > 0, perform(state) { return !this.checked!(state); } }); @this.checked":
      "src/use.ts#Action.checked",
  });
});

test("a callback parameter typed by a generic call keeps the declared container's members", async () => {
  // C-41 review, from the sweep: `middleware: (gDM) => gDM().concat(…)`.
  const got = await outcomes(
    {
      "src/use.ts": [
        "declare const pick: boolean;",
        "declare const c1: { m(): void };",
        "declare const c2: { m(): void };",
        "interface Tuple<T> { concat(x: T): Tuple<T> }",
        "declare function configure<M>(options: { seed: M; middleware: (gdm: () => Tuple<M>) => Tuple<M> }): void;",
        "configure({ seed: pick ? c1 : c2, middleware: (gdm) => gdm().concat(c1) });",
        "declare function run<T>(value: T, f: (x: T) => void): void;",
        "run(pick ? c1 : c2, (x) => x.m());",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.deepEqual(got, {
    "configure({ seed: pick ? c1 : c2, middleware: (gdm) => gdm().concat(c1) }); @configure":
      "src/use.ts#configure",
    "configure({ seed: pick ? c1 : c2, middleware: (gdm) => gdm().concat(c1) }); @gdm":
      "unresolved:local",
    "configure({ seed: pick ? c1 : c2, middleware: (gdm) => gdm().concat(c1) }); @(expression).concat":
      "src/use.ts#Tuple.concat",
    "run(pick ? c1 : c2, (x) => x.m()); @run": "src/use.ts#run",
    "run(pick ? c1 : c2, (x) => x.m()); @x.m": "unresolved:receiver-unverified",
  });
});

test("nested type positions have their places; a type literal's overloads are one symbol", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "c41-ids-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  try {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "tsconfig.json"), tsconfig);
    await writeFile(
      join(root, "src/use.ts"),
      [
        "export type Over = { run(): void; run(x: number): void };",
        "declare const o: Over;",
        "o.run();",
        "o.run(1);",
        "declare const box: Promise<{ open(): void }>;",
        "declare const nested: { inner: { go(): void }[] };",
        "declare const pair: [{ a(): void }, { b(): void }];",
        "declare const either: { run(): void } | { stop(): void };",
        "export function render(db: { getConfig(): number }) {}",
        "",
      ].join("\n"),
    );
    await indexProject(root, new LanguageRegistry([typescript]), store);
    const identities = store.findSymbols().map((s) => s.identity);
    for (const identity of [
      "box.[type].[<0>].open",
      "nested.[type].inner.[].go",
      "pair.[type].[#0].a",
      "pair.[type].[#1].b",
      // Inserting a union arm before another shifts its index.
      "either.[type].[|0].run",
      "either.[type].[|1].stop",
    ])
      assert.ok(identities.includes(identity), identity);
    // PR 60's symbol keys carry the nested places and the parameter slot:
    // `kind:identity`, no ordinal (the overload set is one symbol).
    const keys = new Map(
      store.findSymbols().map((s) => [s.identity, [s.key, s.ordinal]]),
    );
    for (const [identity, key] of [
      ["box.[type].[<0>].open", "method:box.[type].[<0>].open"],
      ["nested.[type].inner.[].go", "method:nested.[type].inner.[].go"],
      ["pair.[type].[#1].b", "method:pair.[type].[#1].b"],
      ["either.[type].[|1].stop", "method:either.[type].[|1].stop"],
      ["Over.[type].run", "method:Over.[type].run"],
      [
        "render.[param:db].[type].getConfig",
        "method:render.[param:db].[type].getConfig",
      ],
    ])
      assert.deepEqual(keys.get(identity), [key, 0], identity);
    // Like an interface's overloads: one symbol, which both calls reach.
    assert.equal(
      identities.filter((identity) => identity === "Over.[type].run").length,
      1,
    );
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s.identity]));
    const calls = store
      .links()
      .filter((link) => link.kind === "calls" && link.targetName === "o.run");
    assert.deepEqual(
      calls.map((link) => symbols.get(link.targetId)),
      ["Over.[type].run", "Over.[type].run"],
    );
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("a file's listing shows type-literal members after its other symbols, by position", async () => {
  // C-41 review: a generated schema of type literals added thousands of
  // symbols to one file; at a listing limit they displaced symbols shown
  // before.
  const scratch = await mkdtemp(join(tmpdir(), "c41-listing-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  try {
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "tsconfig.json"), tsconfig);
    await writeFile(
      join(root, "src/schema.ts"),
      [
        "export type Schema = {",
        ...Array.from({ length: 20 }, (_, i) => `  t${i}: { m${i}(): void };`),
        "};",
        "export const config = { load() {} };",
        "export class Service { start() {} stop() {} }",
        "export function helper() {}",
        "",
      ].join("\n"),
    );
    await indexProject(root, new LanguageRegistry([typescript]), store);
    const all = store.symbolsForFile("src/schema.ts", 1000);
    const members = all.filter((symbol) => symbol.data?.typeMember);
    assert.equal(members.length, 40);
    const others = all.filter((symbol) => !symbol.data?.typeMember);
    // Every other symbol comes first, so a limit shows them before members.
    assert.deepEqual(
      store
        .symbolsForFile("src/schema.ts", others.length)
        .map((symbol) => symbol.identity),
      others.map((symbol) => symbol.identity),
    );
    assert.ok(others.some((symbol) => symbol.identity === "config.load"));
    // Members in source order.
    const starts = members.map((symbol) => symbol.range.start);
    assert.deepEqual(
      starts,
      [...starts].sort((a, b) => a - b),
    );
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("a call that is not on a declared member of a literal stays unlinked", async () => {
  const got = await outcomes(
    {
      "src/use.ts": [
        "declare const keyed: { [key: string]: () => void };",
        "declare const mapped: { [K in 'a' | 'b']: () => void };",
        "declare const name: string;",
        "keyed.run();",
        "mapped.a();",
        "export function f(cb: () => void) {",
        "  cb();",
        "  const { factory } = { factory: () => 2 };",
        "  factory();",
        "}",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "keyed.run();": "unresolved:index-signature",
    "mapped.a();": got["mapped.a();"],
    "cb();": "unresolved:local",
    "factory();": "unresolved:local",
  });
  assert.ok(
    typeof got["mapped.a();"] === "string" &&
      got["mapped.a();"].startsWith("unresolved"),
    `mapped type member: ${got["mapped.a();"]}`,
  );
});

/**
 * C-41 review 2: for every step kind the walk follows, a value with two
 * producers never gives a definite link to one producer's member. Each case
 * is one file; `pick`, `k`, `one`, `two`, `a`, `b` as the reviewer's fixture.
 */
const TWO_PRODUCERS = {
  // B1: array methods and iterators.
  "find on a literal": "[a, b].find((x) => !!k)!.run();",
  "find on a const array":
    "const list = [a, b];\nlist.find((x) => !!k)!.run();",
  at: "const list = [a, b];\nlist.at(-1)!.run();",
  "filter then index":
    "const list = [a, b];\nlist.filter((x) => !!k)[0]!.run();",
  pop: "const list = [a, b];\nlist.pop()!.run();",
  "slice then index": "const list = [a, b];\nlist.slice(1)[0]!.run();",
  "values iterator": "const list = [a, b];\nlist.values().next().value!.run();",
  entries: "const list = [a, b];\nfor (const [, f] of list.entries()) f.run();",
  reduce: "const list = [a, b];\nlist.reduce((x, y) => y).run();",
  "spread then sort": "const list = [a, b];\n[...list].sort()[0]!.run();",
  "Array.from": "const list = [a, b];\nArray.from(list)[0]!.run();",
  "object literals in an array":
    "const formats = [one, two];\nformats.find((f) => !!k)!.run();",
  // B2: parameter defaults.
  "a default and a call": "function use(x = a) { x.run(); }\nuse(b);\nuse();",
  "a destructured default":
    "function opts({ h = a } = {}) { h.run(); }\nopts({ h: b });\nopts();",
  "a constructor parameter property":
    "class P { constructor(private h = one) {} go() { this.h.run(); } }\nnew P(two);",
  // B3: fields and properties.
  "a field written elsewhere":
    "class S { h = a; swap() { this.h = b; } go() { this.h.run(); } }",
  "a property written elsewhere":
    "const state = { h: a };\nstate.h = b;\nstate.h.run();",
  "a field set in constructor branches":
    "class S { h; constructor() { if (pick) this.h = one; else this.h = two; } go() { this.h.run(); } }",
  // B4: generic calls.
  "two arguments to one type parameter":
    "declare function either<T>(x: T, y: T): T;\neither(a, b).run();",
  "two object literals to one type parameter":
    "declare function either<T>(x: T, y: T): T;\neither(one, two).run();",
  "an optional first argument":
    "declare function orElse<T>(x: T | undefined, y: T): T;\norElse(pick ? one : undefined, two).run();",
  "a rest parameter":
    "declare function firstOf<T>(...xs: T[]): T;\nfirstOf(one, two).run();",
  "an array argument":
    "declare function head<T>(xs: T[]): T;\nconst list = [a, b];\nhead(list).run();",
  "a Set of the elements":
    "const list = [a, b];\nnew Set(list).values().next().value!.run();",
  // B5: await and promise callbacks.
  "await of a generic result":
    "declare function load<T>(v: T): Promise<T>;\nasync function go() { (await load(pick ? a : b)).run(); }",
  "a promise callback":
    "declare function load<T>(v: T): Promise<T>;\nload(pick ? a : b).then((v) => v.run());",
  // Review round 2, reviewer B: promises and arrays of two shims.
  "Promise.all":
    "async function go() { const [x] = await Promise.all([a, b]); x.run(); }",
  "Promise.resolve": "Promise.resolve(pick ? a : b).then((x) => x.run());",
  "filter then forEach":
    "const list = [a, b];\nlist.filter((x) => !!k).forEach((x) => x.run());",
  // Producers added after creation.
  "an array pushed to":
    "const plugins = [one];\nplugins.push(two);\nfor (const x of plugins) x.run();",
  "a field set through a setter":
    "class L { private logger = one; setLogger(l: typeof two) { this.logger = l; } go() { this.logger.run(); } }",
  "a property reassigned":
    "const config = { r: one };\nconfig.r = two;\nconfig.r.run();",
  "defaults spread under options":
    "declare const opts: { r?: { run(): void } };\nconst merged = { ...{ r: one }, ...opts };\nmerged.r!.run();",
  "a spread of a choice":
    "const merged = { ...(pick ? { r: one } : { r: two }) };\nmerged.r.run();",
  "as const": "([pick ? one : two] as const)[0].run();",
  // Review round 3, reviewer B: writes the walk does not follow.
  "a write through a computed key":
    "const state = { h: one, g: one };\nexport function set(k: keyof typeof state) { state[k] = two; }\nstate.h.run();",
  "a class field written through a computed key":
    'class C { h = one; g = one; go() { this.h.run(); } }\nconst c = new C();\nexport function set(k: "h" | "g") { c[k] = two; }',
  "Object.assign to an object":
    "const state = { h: one };\nObject.assign(state, { h: two });\nstate.h.run();",
  "Object.assign to this":
    "class C { h = one; constructor(opts: { h?: typeof two }) { Object.assign(this, opts); } go() { this.h.run(); } }",
  // Kinds the first round already covered, kept as a guard.
  "a conditional": "(pick ? a : b).run();",
  "nullish coalescing":
    "declare const maybe: typeof a | undefined;\n(maybe ?? b).run();",
  "an element by computed index":
    "const list = [a, b];\nlist[k.length]!.run();",
  "for-of": "const list = [a, b];\nfor (const x of list) x.run();",
  forEach: "const list = [a, b];\nlist.forEach((x) => x.run());",
  "a reassigned let": "let x = a;\nif (pick) x = b;\nx.run();",
  "an inferred return":
    "function choose() { if (pick) return a; return b; }\nchoose().run();",
};

test("no step kind gives a definite link to one of two producers", async () => {
  const header = [
    "declare const pick: boolean;",
    "declare const k: string;",
    "const one = { run() {} };",
    "const two = { run() {} };",
    "declare const a: { run(): void };",
    "declare const b: { run(): void };",
    "",
  ].join("\n");
  const failures = [];
  for (const [kind, body] of Object.entries(TWO_PRODUCERS)) {
    const got = await outcomes(
      { "src/use.ts": header + body + "\n" },
      "src/use.ts",
      true,
    );
    for (const [key, outcome] of Object.entries(got)) {
      if (!/@.*\brun$/.test(key)) continue;
      if (typeof outcome === "string" && outcome.startsWith("src/"))
        failures.push(`${kind}: ${key} -> ${outcome}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("an unverified receiver keeps the interface declaration and withholds the class member", async () => {
  // The class fallback is withheld even when there is only one class in
  // the fixture. The interface declaration keeps the C-41 behavior.
  const got = await outcomes(
    {
      "src/use.ts": [
        "interface Unsubscribable { unsubscribe(): void }",
        "class Store { getState() { return 1; } }",
        "declare function subscribe(): Unsubscribable;",
        "let sub: any;",
        "[1].forEach(() => { sub = subscribe(); });",
        "declare const list: Unsubscribable[];",
        "list.reduce((x, y) => y).unsubscribe();",
        "declare const stores: Store[];",
        "Array.from(stores)[0]!.getState();",
        "async function inspect() {",
        "  for await (const store of stores) store.getState();",
        "}",
        "",
      ].join("\n"),
    },
    "src/use.ts",
    true,
  );
  assert.equal(
    got["list.reduce((x, y) => y).unsubscribe(); @(expression).unsubscribe"],
    "src/use.ts#Unsubscribable.unsubscribe",
  );
  assert.equal(
    got["Array.from(stores)[0]!.getState(); @(expression).getState"],
    "src/use.ts#Store.getState",
  );
  assert.equal(
    got["for await (const store of stores) store.getState(); @store.getState"],
    "unresolved:receiver-unverified",
  );
});

/**
 * tsc's own answer for the one `.run` call in `file`: the declarations
 * `getSymbolAtLocation` gives for its name, each as `<owner>.run`.
 */
function tscDeclarations(files, file) {
  const scratch = mkdtempSync(join(tmpdir(), "c41-tsc-"));
  try {
    for (const [path, text] of Object.entries({
      "tsconfig.json": tsconfig,
      ...files,
    })) {
      mkdirSync(dirname(join(scratch, path)), { recursive: true });
      writeFileSync(join(scratch, path), text);
    }
    const config = ts.getParsedCommandLineOfConfigFile(
      join(scratch, "tsconfig.json"),
      {},
      { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} },
    );
    const program = ts.createProgram(config.fileNames, config.options);
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(join(scratch, file));
    const found = [];
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "run"
      ) {
        const symbol = checker.getSymbolAtLocation(node.expression.name);
        for (const declaration of symbol?.declarations ?? []) {
          let owner = declaration.parent;
          while (
            owner &&
            !ts.isVariableDeclaration(owner) &&
            !ts.isClassDeclaration(owner) &&
            !ts.isInterfaceDeclaration(owner) &&
            !ts.isTypeLiteralNode(owner)
          )
            owner = owner.parent;
          found.push(
            `${owner && !ts.isTypeLiteralNode(owner) ? owner.name.text : "{}"}.run`,
          );
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found.sort();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * C-41 review 3: four more shapes. `head` is this branch's outcome for the
 * `.run` call (`set` for a candidate set, `unresolved` for any unresolved
 * reason), `tsc` the checker's own declaration list for it.
 */
const ROUND_3 = {
  // 1. A defaulted parameter whose function escapes other than by a direct
  //    call: the default is not the only producer.
  "default; export specifier": {
    body: "function report(x = one) { x.run(); }\nreport(two);\nexport { report };",
    tsc: ["one.run"],
    head: "unresolved",
  },
  "default; export default object": {
    body: "function report(x = one) { x.run(); }\nreport(two);\nexport default { report };",
    tsc: ["one.run"],
    head: "unresolved",
  },
  "default; shorthand in a local object": {
    body: "function report(x = one) { x.run(); }\nreport(two);\nconst api = { report };\napi.report();",
    tsc: ["one.run"],
    head: "unresolved",
  },
  "default; JavaScript module.exports": {
    file: "src/use.js",
    text: "const one = { run() {} };\nconst two = { run() {} };\nfunction report(x = one) { x.run(); }\nreport(two);\nmodule.exports = { report };\n",
    tsc: ["one.run"],
    head: "unresolved",
  },
  // 2. A generic helper returning a shorthand property: the instantiated
  //    member, never the type parameter's constraint.
  "generic shorthand return; interface constraint": {
    body: "interface Store { run(): void }\nfunction useStore<S extends Store>(store: S) { const current = store; return { current }; }\nuseStore(one).current.run();",
    tsc: ["one.run"],
    head: "src/use.ts#one.run",
  },
  "generic shorthand return; type-literal constraint": {
    body: "function useStore<S extends { run(): void }>(store: S) { const current = store; return { current }; }\nuseStore(one).current.run();",
    tsc: ["one.run"],
    head: "src/use.ts#one.run",
  },
  // 3. An accessor pair: the getter's returns, as for a getter alone.
  "class getter and setter": {
    body: "class T { dark = pick; get theme() { return this.dark ? one : two; } set theme(t) {} go() { this.theme.run(); } }",
    tsc: ["one.run"],
    head: "set",
  },
  "class getter alone": {
    body: "class T { dark = pick; get theme() { return this.dark ? one : two; } go() { this.theme.run(); } }",
    tsc: ["one.run"],
    head: "set",
  },
  "object-literal getter and setter": {
    body: "const o = { get theme() { return pick ? one : two; }, set theme(t) {} };\no.theme.run();",
    tsc: ["one.run"],
    head: "set",
  },
  // 4. Logical assignment, as its plain form.
  "??= as a receiver": {
    body: "declare let current: typeof one | undefined;\n(current ??= two).run();",
    tsc: ["one.run"],
    head: "set",
  },
  "||= as a receiver": {
    body: "declare let current: typeof one | undefined;\n(current ||= two).run();",
    tsc: ["one.run"],
    head: "set",
  },
  "&&= as a receiver (guard: the right side, as `&&`)": {
    body: "declare let current: typeof one | undefined;\n(current &&= two)!.run();",
    tsc: ["two.run"],
    head: "src/use.ts#two.run",
  },
};

test("review 3: escaping defaults, generic shorthand returns, accessor pairs and logical assignment", async () => {
  const header = [
    "declare const pick: boolean;",
    "const one = { run() {} };",
    "const two = { run() {} };",
    "",
  ].join("\n");
  const got = {};
  const want = {};
  for (const [
    kind,
    { body, file = "src/use.ts", text, tsc, head },
  ] of Object.entries(ROUND_3)) {
    const files = {
      [file]: text ?? header + body + "\n",
      ...(file.endsWith(".js") && {
        "tsconfig.json": JSON.stringify({
          compilerOptions: { allowJs: true, checkJs: true, strict: true },
          include: ["src"],
        }),
      }),
    };
    const links = await outcomes(files, file, true);
    const run = Object.entries(links).filter(([key]) => /@.*\brun$/.test(key));
    const outcome = run.length === 1 ? run[0][1] : run;
    got[kind] = {
      head: Array.isArray(outcome)
        ? "set"
        : typeof outcome === "string" && !outcome.startsWith("src/")
          ? "unresolved"
          : outcome,
      tsc: tscDeclarations(files, file),
    };
    want[kind] = { head, tsc };
  }
  assert.deepEqual(got, want);
});

test("review 3: the walk's work per call is bounded by a count of computed expressions", async () => {
  // Self-assigned `let`s, each choosing twice from the one before: every
  // result is touched by a cycle, so none is cached and the work doubles
  // per level (reviewer B: 327,679 expressions at 16 levels; tens of
  // millions at 24). The walk stops at the budget, decided by the count.
  // A module: a script's top-level `let` is not followed at all.
  const file = (k) =>
    [
      "export {};",
      "declare const pick: boolean;",
      "let l0 = { run() {} };",
      "l0 = l0;",
      ...Array.from(
        { length: k },
        (_, i) =>
          `let l${i + 1} = pick ? l${i} : l${i};\nl${i + 1} = l${i + 1};`,
      ),
      `l${k}.run();`,
      "",
    ].join("\n");
  const seen = [];
  for (let k = 10; k <= 24; k += 2) {
    receiverStatistics.maxSteps = 0;
    const cuts = receiverStatistics.budgetCuts;
    const before = receiverStatistics.expressions;
    const got = await outcomes({ "src/use.ts": file(k) }, "src/use.ts");
    const spent = receiverStatistics.expressions - before;
    const steps = receiverStatistics.maxSteps;
    const cut = receiverStatistics.budgetCuts > cuts;
    seen.push({ k, steps, spent, cut });
    // Cut exactly when the count passes the budget; never more work.
    assert.equal(cut, steps > MAX_STEPS, JSON.stringify(seen.at(-1)));
    assert.ok(spent <= MAX_STEPS + 1, JSON.stringify(seen.at(-1)));
    assert.match(got[`l${k}.run();`], /^unresolved:/);
  }
  assert.ok(
    seen.some(({ cut }) => cut) && seen.some(({ cut }) => !cut),
    JSON.stringify(seen),
  );
});

test("review 3: a long alias chain has the same outcome first or last in a process, top-level or nested", async () => {
  // The depth limit is a count low enough that the walk cannot exhaust the
  // stack at it: the outcome does not depend on what ran before or on how
  // deeply the call is nested.
  const aliases = (n) => [
    "const a0 = { run() {} };",
    ...Array.from({ length: n }, (_, i) => `const a${i + 1} = a${i};`),
  ];
  const nested = (body, levels) =>
    `${"(() => ".repeat(levels)}{ ${body} }${")".repeat(levels)};`;
  const file = (n, levels) =>
    [
      ...aliases(n),
      levels ? nested(`a${n}.run();`, levels) : `a${n}.run();`,
      "",
    ].join("\n");
  const run = async (n, levels) => {
    const got = await outcomes({ "src/use.ts": file(n, levels) }, "src/use.ts");
    const [key] = Object.keys(got).filter((site) => site.includes(`a${n}.run`));
    return got[key];
  };
  // In one file, a shorter chain walked first caches its links: the longer
  // one still counts them at their depth, so the order does not matter.
  const both = async (first, second) => {
    const got = await outcomes(
      {
        "src/use.ts": [
          ...aliases(Math.max(first, second)),
          `a${first}.run();`,
          `a${second}.run();`,
          "",
        ].join("\n"),
      },
      "src/use.ts",
    );
    return [first, second].map((n) => got[`a${n}.run();`]);
  };
  const [early, late] = await both(60, 150);
  const [lateFirst, earlyAfter] = await both(150, 60);
  assert.deepEqual([early, late], [earlyAfter, lateFirst]);
  assert.equal(early, "src/use.ts#a0.run");
  assert.equal(late, "unresolved:receiver-unverified");
  const short = 40;
  const long = 520;
  assert.ok(2 * short < MAX_DEPTH && long > MAX_DEPTH);
  const order = [
    [long, 60],
    [short, 0],
    [long, 0],
    [short, 60],
    [long, 60],
    [long, 0],
  ];
  const got = [];
  for (const [n, levels] of order) got.push([n, levels, await run(n, levels)]);
  assert.deepEqual(
    got,
    order.map(([n, levels]) => [
      n,
      levels,
      n === short ? "src/use.ts#a0.run" : "unresolved:receiver-unverified",
    ]),
  );
});

test("review 3: a value reassigned from a spread of itself is a cycle, not a stack overflow", async () => {
  // Zustand's persist middleware: `options = { ...options, ...newOptions }`;
  // the array form `list = [...list, two]`. The walk returned to the same
  // literal through its spread without a guard and overflowed the stack,
  // leaving the file partial (`compiler-limit`).
  const scratch = await mkdtemp(join(tmpdir(), "c41-spread-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  try {
    for (const [path, text] of Object.entries({
      "tsconfig.json": tsconfig,
      "src/use.ts": [
        "export {};",
        "const one = { run() {} };",
        "const two = { run() {} };",
        "let options = { storage: one, name: 'a' };",
        "export function setOptions(next: Partial<typeof options>) {",
        "  options = { ...options, ...next };",
        "  if (next.storage) options.storage = two;",
        "}",
        "export function clear() { options.storage.run(); }",
        "let list = [one];",
        "export function add() { list = [...list, two]; }",
        "export function first() { list[0]!.run(); }",
        "",
      ].join("\n"),
    })) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.partial, []);
    const symbols = new Map(
      store.findSymbols().map((s) => [s.id, `${s.file}#${s.identity}`]),
    );
    const runs = store
      .links()
      .filter(
        (link) => link.kind === "calls" && /\brun$/.test(link.targetName),
      );
    assert.equal(runs.length, 2);
    for (const link of runs) {
      assert.notEqual(link.data?.reason, "compiler-limit");
      // Never one producer's member: both, or unresolved.
      if (link.resolution === "resolved")
        assert.fail(`definite ${symbols.get(link.targetId)}`);
    }
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

/**
 * C-41 review 4 (both reviewers): a binding, element or member written
 * where the walk cannot account for it gives no definite target from the
 * walk (deny by default). `head` as in ROUND_3.
 */
const ROUND_4 = {
  // In-place array operations: an element is no longer its literal index.
  "array reverse": {
    body: "const a = [one, two];\na.reverse();\na[0]!.run();",
    head: "set",
  },
  "array reverse, second": {
    body: "const a = [one, two];\na.reverse();\na[1]!.run();",
    head: "set",
  },
  "array sort": {
    body: "const a = [one, two];\na.sort(() => 0);\na[0]!.run();",
    head: "set",
  },
  "array shift": {
    body: "const a = [one, two];\na.shift();\na[0]!.run();",
    head: "set",
  },
  "array copyWithin": {
    body: "const a = [one, two];\na.copyWithin(0, 1);\na[0]!.run();",
    head: "set",
  },
  "array splice inserting nothing": {
    body: "const a = [one, two];\na.splice(0, 1);\na[0]!.run();",
    head: "set",
  },
  "array read-only methods keep the index": {
    body: "const a = [one, two];\na.map((x) => x);\na.slice(1);\na[0]!.run();",
    head: "src/use.ts#one.run",
  },
  "array passed to a function": {
    body: "function swap(l: (typeof one)[]) { l[0] = two; }\nconst a = [one];\nswap(a);\na[0]!.run();",
    head: "unresolved",
  },
  "array aliased": {
    body: "const a = [one];\nconst b = a;\nb[0] = two;\na[0]!.run();",
    head: "unresolved",
  },
  "array let reassigned": {
    body: "let a = [one];\na = [two];\na[0]!.run();",
    head: "unresolved",
  },
  // Bindings written after they are bound: every value assigned.
  "parameter default reassigned": {
    body: "function f(x = one) { x = two; x.run(); }\nf();",
    head: "set",
  },
  "parameter default, another parameter written": {
    body: "function f(x = one, n = 0) { n++; x.run(); }\nf();",
    head: "src/use.ts#one.run",
  },
  "parameter default destructured and reassigned": {
    body: "function f({ x = one }: { x?: typeof one } = {}) { if (pick) x = two; x.run(); }\nf();",
    head: "set",
  },
  "parameter written by destructuring": {
    body: "function f(x = one) { [x] = [two]; x.run(); }\nf();",
    head: "unresolved",
  },
  "parameter default with undefined passed": {
    body: "function f(x = one) { x.run(); }\nf(undefined);\nf(two);",
    head: "set",
  },
  "parameter default with only undefined passed": {
    body: "function f(x = one) { x.run(); }\nf(undefined);",
    head: "src/use.ts#one.run",
  },
  "parameter default with a maybe-undefined argument": {
    body: "declare const maybe: typeof two | undefined;\nfunction f(x = one) { x.run(); }\nf(maybe);",
    head: "set",
  },
  "for-of variable reassigned": {
    body: "for (let x of [one]) { x = two; x.run(); }",
    head: "set",
  },
  "callback parameter reassigned": {
    body: "[one].forEach((x) => { x = two; x.run(); });",
    head: "set",
  },
  "destructured default reassigned": {
    body: "declare const source: { x?: typeof one };\nlet { x = one } = source;\nx = two;\nx.run();",
    head: "set",
  },
  "for await": {
    body: "async function g() { for await (const x of [Promise.resolve(one), Promise.resolve(two)]) x.run(); }",
    head: "unresolved",
  },
  "?? on a type parameter with a nullable constraint": {
    body: "function read<T extends typeof one | undefined>(x: T) { (x ?? two).run(); }\nread(undefined);",
    head: "set",
  },
  // Members written through a name the checker gives another symbol.
  "shorthand member written": {
    body: "const state = { one };\nstate.one = two;\nstate.one.run();",
    head: "set",
  },
  "shorthand member through Object.assign": {
    body: "const state = { one };\nObject.assign(state, { one: two });\nstate.one.run();",
    head: "unresolved",
  },
  "shorthand member through a computed key": {
    body: 'const state = { one };\nconst key: keyof typeof state = "one";\nstate[key] = two;\nstate.one.run();',
    head: "unresolved",
  },
  "member written through a typed alias": {
    body: "const state = { h: one };\nconst alias: { h: typeof one } = state;\nalias.h = two;\nstate.h.run();",
    head: "unresolved",
  },
  "member written through a parameter": {
    body: "const state = { h: one };\nfunction set(s: { h: typeof one }) { s.h = two; }\nset(state);\nstate.h.run();",
    head: "unresolved",
  },
  "member written through any": {
    body: "const state = { h: one };\nconst loose: any = state;\nloose.h = two;\nstate.h.run();",
    head: "unresolved",
  },
  "member written through a record": {
    body: 'const state = { h: one };\nconst map: Record<string, typeof one> = state;\nmap["h"] = two;\nstate.h.run();',
    head: "unresolved",
  },
  "class field written through a parameter": {
    body: "class S { h = one; }\nfunction set(s: { h: typeof one }) { s.h = two; }\nconst s = new S();\nset(s);\ns.h.run();",
    head: "unresolved",
  },
  "another object's member of the same name": {
    body: "const a = { h: one };\nconst b = { h: one };\nb.h = two;\na.h.run();",
    head: "src/use.ts#one.run",
  },
  "another class's this-write of the same name": {
    body: "class A { h = one; }\nclass B { h = one; set() { this.h = two; } }\nnew A().h.run();",
    head: "src/use.ts#one.run",
  },
  "a subclass's this-write": {
    body: "class A { h = one; }\nclass B extends A { set() { this.h = two; } }\nnew A().h.run();",
    // Never `one.run` alone.
    head: "unresolved",
  },
  // Spreads of open types may carry the member.
  "spread of a record": {
    body: "const extra: Record<string, typeof two> = { h: two };\nconst state = { h: one, ...extra };\nstate.h.run();",
    head: "unresolved",
  },
  "spread of a type parameter": {
    body: "function f<T extends object>(extra: T) { const state = { h: one, ...extra }; state.h.run(); }\nf({ h: two });",
    head: "unresolved",
  },
  // A generic call's object-literal arguments, together.
  "generic call with literal arguments": {
    body: "declare function either<T>(x: T, y: T): T;\neither({ r: one }, { r: two }).r.run();",
    head: "unresolved",
  },
  // The checker's narrowing of a written union stands.
  "instanceof on a cast": {
    body: "class Cat { run() {} }\nclass Robot { run() {} }\ndeclare const x: unknown;\nconst v = x as Cat | Robot | string;\nif (v instanceof Cat) v.run();",
    head: "src/use.ts#Cat.run",
  },
  "instanceof on a declared union": {
    body: "class Cat { run() {} }\nclass Robot { run() {} }\ndeclare const v: Cat | Robot;\nif (v instanceof Robot) v.run();",
    head: "src/use.ts#Robot.run",
  },
  // A JavaScript expando member: `describe.only = { run }`.
  "JavaScript expando member": {
    file: "src/use.js",
    text: [
      "const run = () => {};",
      "const describe = () => {};",
      "describe.each = run;",
      "describe.only = { run };",
      "const make = () => { const t = () => {}; t.each = run; return t; };",
      "const test = make();",
      "test.only = make();",
      "describe.only.run();",
      "",
    ].join("\n"),
    head: "src/use.js#run",
  },
  // The escape check: a write through `any` elsewhere reaches only an
  // object that may escape.
  "a write through any elsewhere does not reach an object that never escapes": {
    body: 'const state = { h: one };\ndeclare const loose: any;\nloose[pick ? "h" : "g"] = two;\nloose.h = two;\nstate.h.run();',
    head: "src/use.ts#one.run",
  },
  "a write through any reaches an object passed to a function": {
    body: "const state = { h: one };\nfunction keep(x: object) { void x; }\nkeep(state);\ndeclare const loose: any;\nloose.h = two;\nstate.h.run();",
    head: "unresolved",
  },
  "a write through any reaches an object whose method passes `this` on": {
    body: "function keep(x: object) { void x; }\nconst state = { h: one, leak() { keep(this); } };\ndeclare const loose: any;\nloose.h = two;\nstate.h.run();",
    head: "unresolved",
  },
  "a write through any elsewhere does not reach a class whose instances never escape":
    {
      body: "class S { h = one; }\nconst s = new S();\ndeclare const loose: any;\nloose.h = two;\ns.h.run();",
      head: "src/use.ts#one.run",
    },
  "a write through any reaches a class whose instance is passed on": {
    body: "class S { h = one; }\nfunction keep(x: object) { void x; }\nconst s = new S();\nkeep(s);\ndeclare const loose: any;\nloose.h = two;\ns.h.run();",
    head: "unresolved",
  },
  "a write through any reaches a class whose method passes `this` on": {
    body: "function keep(x: object) { void x; }\nclass S { h = one; leak() { keep(this); } }\nconst s = new S();\ndeclare const loose: any;\nloose.h = two;\ns.h.run();",
    head: "unresolved",
  },
  // Guards the mutation pass found without a test (review round 4).
  "more producers than the arm limit": {
    body:
      Array.from({ length: 17 }, (_, i) => `const o${i} = { run() {} };`).join(
        "\n",
      ) +
      "\ndeclare const n: number;\n(" +
      Array.from({ length: 16 }, (_, i) => `n === ${i} ? o${i} : `).join("") +
      "o16).run();",
    head: "unresolved",
  },
  "void as a producer": {
    body: "(pick ? one : void 0)!.run();",
    head: "src/use.ts#one.run",
  },
  "yield's value is its signature's": {
    body: "function* g(): Generator<number, void, typeof one> { const x = yield 1; x.run(); }",
    head: "src/use.ts#one.run",
  },
  "await of one producer": {
    body: "async function f() { const x = await Promise.resolve(one); x.run(); }",
    head: "src/use.ts#one.run",
  },
  "await of a choice": {
    body: "async function f() { const x = await (pick ? Promise.resolve(one) : Promise.resolve(two)); x.run(); }",
    head: "unresolved",
  },
  "await of an array literal": {
    body: "async function f() { (await [one, two])[1]!.run(); }",
    head: "unresolved",
  },
  "a string key is a member": {
    body: 'const state = { h: one, g: two };\nstate["h"].run();',
    head: "src/use.ts#one.run",
  },
  "new on a choice of classes": {
    body: "class A { run() {} }\nclass B { run() {} }\nnew (pick ? A : B)().run();",
    head: "set",
  },
  "JavaScript expando assigned twice": {
    file: "src/use.js",
    text: [
      "const one = { run() {} };",
      "const two = { run() {} };",
      "function f() {}",
      "f.x = one;",
      "f.x = two;",
      "f.x.run();",
      "",
    ].join("\n"),
    head: "set",
  },
  "a class field with a written type is the written member": {
    body: "class S { h: { run(): void } = two; }\nnew S().h.run();",
    head: "src/use.ts#S.h.[type].run",
  },
};

test("review 4: writes the walk cannot account for give no definite target", async () => {
  const header = [
    "declare const pick: boolean;",
    "const one = { run() {} };",
    "const two = { run() {} };",
    "",
  ].join("\n");
  const got = {};
  const want = {};
  for (const [
    kind,
    { body, file = "src/use.ts", text, head },
  ] of Object.entries(ROUND_4)) {
    const files = {
      [file]: text ?? header + body + "\nexport {};\n",
      ...(file.endsWith(".js") && {
        "tsconfig.json": JSON.stringify({
          compilerOptions: { allowJs: true, checkJs: true, strict: true },
          include: ["src"],
        }),
      }),
    };
    const links = await outcomes(files, file, true);
    const run = Object.entries(links).filter(([key]) => /@.*\brun$/.test(key));
    const outcome = run.length === 1 ? run[0][1] : run;
    got[kind] = Array.isArray(outcome)
      ? "set"
      : typeof outcome === "string" && !outcome.startsWith("src/")
        ? "unresolved"
        : outcome;
    want[kind] = head;
  }
  assert.deepEqual(got, want);
});

test("review 4: a type parameter reached from outside its generic body supplies no member", async () => {
  // The walk reaches `v`, typed `T`, from the call `make(one)`: `T`'s
  // constraint is not what the call holds.
  const got = await outcomes(
    {
      "src/use.ts": [
        "const one = { run() {} };",
        "function make<T extends { run(): void }>(v: T) { return { get: () => v }; }",
        "make(one).get().run();",
        "export {};",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.notEqual(got["make(one).get().run();"], "src/use.ts#make.[type].run");
  assert.doesNotMatch(got["make(one).get().run();"], /\[type\]/);
});

test("review 4: without strictNullChecks, ?? never rules out its right side", async () => {
  const files = (strict) => ({
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
      },
      include: ["src"],
    }),
    "src/use.ts": [
      "const one = { run() {} };",
      "const two = { run() {} };",
      "declare const maybe: typeof one | undefined;",
      "(maybe ?? two).run();",
      "const sure = one;",
      "(sure ?? two).run();",
      "export {};",
      "",
    ].join("\n"),
  });
  const loose = await outcomes(files(false), "src/use.ts");
  const strict = await outcomes(files(true), "src/use.ts");
  assert.deepEqual(loose["(maybe ?? two).run();"], [
    "src/use.ts#one.run",
    "src/use.ts#two.run",
  ]);
  assert.deepEqual(loose["(sure ?? two).run();"], [
    "src/use.ts#one.run",
    "src/use.ts#two.run",
  ]);
  assert.deepEqual(strict["(maybe ?? two).run();"], [
    "src/use.ts#one.run",
    "src/use.ts#two.run",
  ]);
  assert.equal(strict["(sure ?? two).run();"], "src/use.ts#one.run");
});

test("review 4: the step budget cuts exactly when the count passes it", async () => {
  const files = {
    "src/use.ts": [
      "declare const pick: boolean;",
      "const one = { run() {} };",
      "const two = { run() {} };",
      "const a = pick ? one : two;",
      "const b = pick ? a : one;",
      "b.run();",
      "export {};",
      "",
    ].join("\n"),
  };
  receiverStatistics.maxSteps = 0;
  const free = await outcomes(files, "src/use.ts");
  const count = receiverStatistics.maxSteps;
  assert.ok(count > 1, String(count));
  try {
    setStepBudget(count);
    const at = await outcomes(files, "src/use.ts");
    setStepBudget(count - 1);
    const under = await outcomes(files, "src/use.ts");
    assert.deepEqual(at, free);
    assert.deepEqual(free["b.run();"], [
      "src/use.ts#one.run",
      "src/use.ts#two.run",
    ]);
    assert.equal(under["b.run();"], "unresolved:receiver-unverified");
  } finally {
    setStepBudget();
  }
});

test("review 4: the literal-member and array-element cycle checks stop a cycle before the depth limit", async () => {
  // Without the cycle check each would still end, at the depth limit: the
  // cut it counts tells them apart.
  const before = receiverStatistics.depthCuts;
  const got = await outcomes(
    {
      "src/use.ts": [
        "export {};",
        "const one = { run() {} };",
        "const two = { run() {} };",
        "let options = { storage: one };",
        "export function set() { options = { ...options }; }",
        "export function use() { options.storage.run(); }",
        "let list = [one];",
        "export function add() { list = [...list, two]; }",
        "export function first() { list[0]!.run(); }",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.equal(receiverStatistics.depthCuts, before);
  assert.equal(
    got["export function use() { options.storage.run(); }"],
    "unresolved:receiver-unverified",
  );
  assert.equal(
    got["export function first() { list[0]!.run(); }"],
    "unresolved:receiver-unverified",
  );
});

test("review 4: a write in a file outside the caller's import chain changes the caller's link on re-index", async () => {
  // The walk scans every non-declaration file of the program for writes to
  // a member: `other.ts` is not imported by `use.ts`.
  const scratch = await mkdtemp(join(tmpdir(), "c41-reindex-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const run = async () => {
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(
      store.findSymbols().map((s) => [s.id, `${s.file}#${s.identity}`]),
    );
    const link = store
      .links()
      .find(
        (item) =>
          item.file === "src/use.ts" &&
          item.kind === "calls" &&
          /\brun$/.test(item.targetName),
      );
    return link.resolution === "resolved"
      ? symbols.get(link.targetId)
      : link.resolution === "ambiguous"
        ? link.candidates.map(({ id }) => symbols.get(id)).sort()
        : `${link.resolution}:${link.data?.reason ?? ""}`;
  };
  try {
    await write("tsconfig.json", tsconfig);
    await write(
      "src/state.ts",
      "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
    );
    await write(
      "src/use.ts",
      'import { state } from "./state";\nstate.h.run();\n',
    );
    await write(
      "src/other.ts",
      'import { state, two } from "./state";\nexport function reset() { void state; void two; }\n',
    );
    assert.equal(await run(), "src/state.ts#one.run");
    await write(
      "src/other.ts",
      'import { state, two } from "./state";\nexport function reset() { state.h = two; }\n',
    );
    assert.deepEqual(await run(), [
      "src/state.ts#one.run",
      "src/state.ts#two.run",
    ]);
    await write(
      "src/other.ts",
      'import { state, two } from "./state";\nexport function reset() { void state; void two; }\n',
    );
    assert.equal(await run(), "src/state.ts#one.run");
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test("review 4: a generic class reached through an import is generic", async () => {
  const got = await outcomes(
    {
      "src/box.ts": "export class Box<T> { constructor(public v: T) {} }\n",
      "src/use.ts": [
        'import { Box } from "./box";',
        "declare const pick: boolean;",
        "const one = { run() {} };",
        "const two = { run() {} };",
        "new Box(pick ? one : two).v.run();",
        "export {};",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  const outcome = got["new Box(pick ? one : two).v.run();"];
  assert.ok(
    Array.isArray(outcome) || /^unresolved:/.test(outcome),
    JSON.stringify(outcome),
  );
});

test("review 4: an exported object used by name in another file never escapes", async () => {
  const files = (extra) => ({
    "src/state.ts":
      "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
    "src/use.ts": 'import { state } from "./state";\nstate.h.run();\n',
    "src/other.ts": [
      'import { state as s, two } from "./state";',
      "declare const loose: any;",
      "loose.h = two;",
      extra,
      "export function f() { s.h.run(); }",
      "",
    ].join("\n"),
  });
  const kept = await outcomes(files(""), "src/use.ts");
  assert.equal(kept["state.h.run();"], "src/state.ts#one.run");
  // Passed on in the importing file: it escapes there.
  const passed = await outcomes(
    files("export const copy = [s];"),
    "src/use.ts",
  );
  assert.equal(passed["state.h.run();"], "unresolved:receiver-unverified");
});

test("review 4: an object re-exported through a barrel never escapes while its importers only reach into it", async () => {
  const files = (extra) => ({
    "src/state.ts":
      "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
    "src/barrel.ts": 'export * from "./state";\n',
    "src/use.ts": 'import { state } from "./barrel";\nstate.h.run();\n',
    "src/other.ts": [
      'import { state, two } from "./barrel";',
      "declare const loose: any;",
      "loose.h = two;",
      extra,
      "export function f() { state.h.run(); }",
      "",
    ].join("\n"),
  });
  const kept = await outcomes(files(""), "src/use.ts");
  assert.equal(kept["state.h.run();"], "src/state.ts#one.run");
  const passed = await outcomes(
    files("export const copy = [state];"),
    "src/use.ts",
  );
  assert.equal(passed["state.h.run();"], "unresolved:receiver-unverified");
});

/**
 * C-41 review 4, the mutation pass: each rule of the escape check, with a
 * call it must keep (`one.run`, a write through `any` elsewhere cannot reach
 * the object) or deny (the object may escape, so that write may reach it).
 */
const ESCAPES = (() => {
  const head = [
    "const one = { run() {} };",
    "const two = { run() {} };",
    "declare const loose: any;",
    "function keep(x: unknown) { void x; }",
    "loose.h = two;",
    'loose["h"] = two;',
  ].join("\n");
  const module = (body) => `${head}\n${body}\nexport {};\n`;
  const kept = "src/use.ts#one.run";
  return [
    // A literal stored as a member of a contained object.
    [
      "nested, contained",
      {
        "src/use.ts": module(
          "const outer = { inner: { h: one }, other: {} };\nouter.inner.h.run();",
        ),
      },
      kept,
    ],
    [
      "nested, inner passed on",
      {
        "src/use.ts": module(
          "const outer = { inner: { h: one } };\nkeep(outer.inner);\nouter.inner.h.run();",
        ),
      },
      "unresolved",
    ],
    [
      "nested, outer spread",
      {
        "src/use.ts": module(
          "const outer = { inner: { h: one } };\nconst copy = { ...outer };\nvoid copy;\nouter.inner.h.run();",
        ),
      },
      "unresolved",
    ],
    [
      "nested, inner destructured",
      {
        "src/use.ts": module(
          "const outer = { inner: { h: one } };\nconst { inner } = outer;\nkeep(inner);\nouter.inner.h.run();",
        ),
      },
      "unresolved",
    ],
    [
      "nested, a computed read passed on",
      {
        "src/use.ts": module(
          'declare const k: string;\nconst outer = { inner: { h: one } };\nkeep(outer[k as "inner"]);\nouter.inner.h.run();',
        ),
      },
      "unresolved",
    ],
    [
      "nested, another member passed on",
      {
        "src/use.ts": module(
          'const outer = { inner: { h: one }, other: {} };\nkeep(outer.other);\nkeep(outer["other"]);\nouter.inner.h.run();',
        ),
      },
      kept,
    ],
    [
      "nested in an expando, contained",
      {
        "src/use.ts": module(
          "function f() {}\nf.inner = { h: one };\nf.inner.h.run();",
        ),
      },
      kept,
    ],
    [
      "nested in an expando, function passed on",
      {
        "src/use.ts": module(
          "function f() {}\nf.inner = { h: one };\nkeep(f);\nf.inner.h.run();",
        ),
      },
      "unresolved",
    ],
    // Names the escape check cannot follow.
    [
      "a script's global",
      {
        "src/a.ts":
          "const one = { run() {} };\nconst two = { run() {} };\nconst state = { h: one };\nstate.h.run();\n",
        "src/b.ts":
          "declare const loose: any;\nloose.h = two;\nfunction keep(x: unknown) { void x; }\nkeep(state);\n",
      },
      "unresolved",
      "src/a.ts",
    ],
    [
      "a default-exported class",
      {
        "src/use.ts": `${head}\nexport default class S { h = one; }\nconst s = new S();\ns.h.run();\n`,
      },
      "unresolved",
    ],
    // Exports, imports and re-exports.
    [
      "exported under another name, passed on by an importer",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nconst state = { h: one };\nexport { state as s };\n",
        "src/use.ts": 'import { s } from "./state";\ns.h.run();\n',
        "src/other.ts":
          'import { s, two } from "./state";\ndeclare const loose: any;\nloose.h = two;\nexport const copy = [s];\n',
      },
      "unresolved",
    ],
    [
      "exported under another name, only reached into",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nconst state = { h: one };\nexport { state as s };\n",
        "src/use.ts": 'import { s } from "./state";\ns.h.run();\n',
        "src/other.ts":
          'import { s, two } from "./state";\ndeclare const loose: any;\nloose.h = two;\nexport function f() { s.h.run(); }\n',
      },
      "src/state.ts#one.run",
    ],
    [
      "re-exported from an importing file's own binding",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
        "src/use.ts": 'import { state } from "./state";\nstate.h.run();\n',
        "src/other.ts":
          'import { state, two } from "./state";\ndeclare const loose: any;\nloose.h = two;\nexport { state };\n',
      },
      "unresolved",
    ],
    [
      "the default export",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nconst state = { h: one };\nstate.h.run();\nexport default state;\n",
        "src/other.ts":
          'import { two } from "./state";\ndeclare const loose: any;\nloose.h = two;\n',
      },
      "unresolved",
      "src/state.ts",
    ],
    [
      "through a namespace import, passed on",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
        "src/use.ts": 'import { state } from "./state";\nstate.h.run();\n',
        "src/other.ts":
          'import * as ns from "./state";\ndeclare const loose: any;\nloose.h = ns.two;\nexport const copy = [ns.state];\n',
      },
      "unresolved",
    ],
    [
      "through `export * as`",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
        "src/barrel.ts": 'export * as ns from "./state";\n',
        "src/use.ts":
          'import { state, two } from "./state";\ndeclare const loose: any;\nloose.h = two;\nstate.h.run();\n',
      },
      "unresolved",
    ],
    [
      "re-exported under another name, passed on",
      {
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };\n",
        "src/barrel.ts": 'export { state as s2 } from "./state";\n',
        "src/use.ts": 'import { state } from "./state";\nstate.h.run();\n',
        "src/other.ts":
          'import { s2 } from "./barrel";\nimport { two } from "./state";\ndeclare const loose: any;\nloose.h = two;\nexport const copy = [s2];\n',
      },
      "unresolved",
    ],
    // Classes.
    [
      "a class used in place, by instanceof and for a static",
      {
        "src/use.ts": module(
          "class S { h = one; static n = 0; }\ndeclare const x: object;\nif (x instanceof S) void S.n;\nnew S().h.run();",
        ),
      },
      kept,
    ],
    [
      "a subclass's instance passed on",
      {
        "src/use.ts": module(
          "class S { h = one; }\nclass T extends S {}\nkeep(new T());\nnew S().h.run();",
        ),
      },
      "unresolved",
    ],
    [
      "a class passed as a value",
      {
        "src/use.ts": module(
          "class S { h = one; }\nkeep(S);\nnew S().h.run();",
        ),
      },
      "unresolved",
    ],
    // Names and values reached through an import, an export or an expando.
    [
      "an imported choice",
      {
        "src/a.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\ndeclare const pick: boolean;\nexport const chosen = pick ? one : two;\n",
        "src/use.ts": 'import { chosen } from "./a";\nchosen.run();\n',
      },
      "set",
    ],
    [
      "an imported choice as a shorthand member",
      {
        "src/a.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\ndeclare const pick: boolean;\nexport const chosen = pick ? one : two;\n",
        "src/use.ts":
          'import { chosen } from "./a";\nconst state = { chosen };\nstate.chosen.run();\n',
      },
      "set",
    ],
    [
      "a default-exported choice",
      {
        "src/a.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\ndeclare const pick: boolean;\nexport default pick ? one : two;\n",
        "src/use.ts": 'import chosen from "./a";\nchosen.run();\n',
      },
      "set",
    ],
    [
      "a CommonJS export of a choice",
      {
        "tsconfig.json":
          '{"compilerOptions":{"allowJs":true,"checkJs":true,"strict":true},"include":["src"]}',
        "src/a.js":
          "const one = { run() {} };\nconst two = { run() {} };\nexports.chosen = Math.random() > 0.5 ? one : two;\n",
        "src/use.js": 'const a = require("./a");\na.chosen.run();\n',
      },
      "set",
      "src/use.js",
    ],
    [
      "an expando whose function is passed on",
      {
        "src/use.ts": module(
          "function f() {}\nf.x = one;\nkeep(f);\nloose.x = two;\nf.x.run();",
        ),
      },
      "unresolved",
    ],
    [
      "a write through a type-parameter receiver",
      {
        "src/use.ts": module(
          "const state = { h: one };\nfunction setH<T extends { h: unknown }>(x: T) { x.h = two; }\nsetH(state);\nstate.h.run();",
        ),
      },
      "unresolved",
    ],
    [
      "a class implementing an interface",
      {
        "src/use.ts": module(
          "interface I { h: typeof one }\nclass S implements I { h = one; }\nconst s = new S();\ns.h.run();",
        ),
      },
      kept,
    ],
  ];
})();

test("review 4: the escape check, rule by rule", async () => {
  const got = {};
  const want = {};
  for (const [name, files, head, file = "src/use.ts"] of ESCAPES) {
    const links = await outcomes(files, file, true);
    const run = Object.entries(links).filter(([key]) => /@.*\brun$/.test(key));
    const outcome = run.length === 1 ? run[0][1] : run;
    got[name] = Array.isArray(outcome)
      ? "set"
      : typeof outcome === "string" && !outcome.startsWith("src/")
        ? "unresolved"
        : outcome;
    want[name] = head;
  }
  assert.deepEqual(got, want);
});

test("array callbacks and borrowed methods can write a receiver", async () => {
  const header =
    "export {};\nconst one = { run() {} };\nconst two = { run() {} };\n";
  const cases = [
    "const list = [one];\nlist.forEach((_value, _index, array) => { array[0] = two; });\nlist[0]!.run();",
    "const list = [one];\nlist.reduce((value, _item, _index, array) => { array[0] = two; return value; }, one);\nlist[0]!.run();",
    "const state = { item: one };\nconst writer = { replace(this: any) { this.item = two; } };\nwriter.replace.call(state);\nstate.item.run();",
    "const writer = { item: one, replace() { this.item = two; } };\nconst state = { item: one, replace: writer.replace };\nstate.replace();\nstate.item.run();",
    "const writer = { item: one, replace() { (this).item = two; } };\nconst state = { item: one, replace: writer.replace };\nstate.replace();\nstate.item.run();",
  ];
  const actual = [];
  for (const body of cases) {
    const links = await outcomes(
      { "src/use.ts": header + body },
      "src/use.ts",
      true,
    );
    const outcome = Object.entries(links).find(([key]) =>
      key.endsWith(".run"),
    )?.[1];
    actual.push(outcome);
  }
  assert.deepEqual(
    actual,
    cases.map(() => "unresolved:receiver-unverified"),
  );
});

test("whole-module uses can let a named export escape", async () => {
  const actual = [];
  for (const other of [
    'import * as ns from "./state";\nfunction mutate(m: any) { m.state.h = m.two; }\nmutate(ns);',
    'import("./state").then((m: any) => { m.state.h = m.two; });',
    'const ns = require("./state");\nfunction mutate(m) { m.state.h = m.two; }\nmutate(ns);',
  ]) {
    const links = await outcomes(
      {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            allowJs: true,
            checkJs: true,
            strict: true,
            target: "ES2022",
          },
          include: ["src"],
        }),
        "src/state.ts":
          "export const one = { run() {} };\nexport const two = { run() {} };\nexport const state = { h: one };",
        "src/use.ts": 'import { state } from "./state";\nstate.h.run();',
        [other.includes("require(") ? "src/other.js" : "src/other.ts"]: other,
      },
      "src/use.ts",
      true,
    );
    actual.push(links["state.h.run(); @state.h.run"]);
  }
  assert.deepEqual(actual, Array(3).fill("unresolved:receiver-unverified"));
});

test("a method assigned to an expando can expose its receiver", async () => {
  const file = "src/use.ts";
  const links = await outcomes(
    {
      [file]:
        "export {};\nconst one = { run() {} }; const two = { run() {} };\nfunction api() {}\napi.h = one;\napi.leak = function (this: unknown) { return this; };\nconst loose: any = api.leak();\nloose.h = two;\napi.h.run();",
    },
    file,
    true,
  );
  assert.equal(
    links["api.h.run(); @api.h.run"],
    "unresolved:receiver-unverified",
  );
});

test("callable fields and class receiver assignments can expose the instance", async () => {
  const setup =
    "export {};\nconst one = { run() {} }; const two = { run() {} };\n";
  const snippets = [
    "class S { h = one; leak = function (this: unknown) { return this; }; }\nconst s = new S();",
    "class S { h = one; leak!: () => unknown; constructor() { this.leak = function (this: unknown) { return this; }; } }\nconst s = new S();",
    "class S { h = one; leak!: () => unknown; init() { this.leak = function (this: unknown) { return this; }; } }\nconst s = new S();\ns.init();",
    "function leak(this: unknown) { return this; }\nconst s = { h: one, leak };",
    "class Base { leak() { return this; } }\nclass S extends Base { h = one; }\nconst s = new S();",
    "class Base { leak = function (this: unknown) { return this; }; }\nclass Middle extends Base {}\nclass S extends Middle { h = one; }\nconst s = new S();",
    "const mixin = { leak() { return this; } };\nconst s = { h: one, ...mixin };",
    "class S { h = one; constructor(public leak: () => unknown) {} }\nconst s = new S(function (this: unknown) { return this; });",
  ];
  const actual = [];
  for (const snippet of snippets) {
    const links = await outcomes(
      {
        "src/use.ts":
          setup +
          snippet +
          "\nconst loose: any = s.leak();\nloose.h = two;\ns.h.run();",
      },
      "src/use.ts",
      true,
    );
    actual.push(links["s.h.run(); @s.h.run"]);
  }
  assert.deepEqual(
    actual,
    snippets.map(() => "unresolved:receiver-unverified"),
  );
  const clean = await outcomes(
    {
      "src/use.ts":
        setup +
        "class S { h = one; }\nconst s = new S();\ndeclare const loose: any;\nloose.h = two;\ns.h.run();",
    },
    "src/use.ts",
    true,
  );
  assert.equal(clean["s.h.run(); @s.h.run"], "src/use.ts#one.run");
});

test("spread receiver containment is bounded independently of lookup order", async () => {
  const header =
    "export {};\nconst one = { run() {} }; const two = { run() {} };\ndeclare const loose: any; loose.h = two;\nconst o0 = { h: one };\n";
  const chain = Array.from(
    { length: 12 },
    (_, index) => `const o${index + 1} = { ...o${index}, h: one };\n`,
  ).join("");
  for (const calls of [
    "o2.h.run();\no12.h.run();",
    "o12.h.run();\no2.h.run();",
  ]) {
    const links = await outcomes(
      { "src/use.ts": header + chain + calls },
      "src/use.ts",
      true,
    );
    assert.equal(links["o2.h.run(); @o2.h.run"], "src/use.ts#one.run");
    assert.equal(
      links["o12.h.run(); @o12.h.run"],
      "unresolved:receiver-unverified",
    );
  }
});
