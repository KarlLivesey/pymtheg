// SPDX-License-Identifier: MIT
// Members of object literals and type literals as link targets. The
// checker's own declaration list decides: one declaration is a definite
// target, several a candidate set, none or an open index nothing; a value
// with several producers never gives a definite link to one of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { selectSymbols } from "../dist/graph/command-queries-select.js";
import { queryView } from "../dist/graph/command-queries-view.js";
import { shownName } from "../dist/shared/symbol-names.js";
import * as graphStore from "../dist/graph/store.js";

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
 * Indexes `files` once and returns, for each file, its `calls` links keyed
 * by the line they are on (with ` @<callee>` when `byName`): the target's
 * `file#identity`, the sorted candidates, or `<resolution>:<reason>`.
 */
async function indexOutcomes(files, byName = false) {
  const scratch = await mkdtemp(join(tmpdir(), "ts-members-"));
  const root = join(scratch, "project");
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "members");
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
      languageRegistry([typescript]),
      graphStore.graphStorage(store),
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(
      graphStore
        .findSymbols(store)
        .map((s) => [s.id, `${s.file}#${s.identity}`]),
    );
    const result = {};
    // By position: the last call on a line is its outermost member call.
    const calls = graphStore
      .links(store)
      .filter((link) => link.kind === "calls")
      .sort((a, b) => a.range.start - b.range.start);
    for (const link of calls) {
      const text = graphStore.getFile(store, link.file).text;
      const start = text.lastIndexOf("\n", link.range.start - 1) + 1;
      const end = text.indexOf("\n", link.range.start);
      const site = text.slice(start, end < 0 ? undefined : end).trim();
      (result[link.file] ??= {})[
        byName ? `${site} @${link.targetName}` : site
      ] = link.targetId
        ? symbols.get(link.targetId)
        : link.resolution === "resolved"
          ? link.candidates.map(({ id }) => symbols.get(id)).sort()
          : `${link.resolution}:${link.data?.reason ?? ""}`;
    }
    return result;
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
const outcomes = async (files, file, byName) =>
  (await indexOutcomes(files, byName))[file] ?? {};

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
        "export function f() {",
        "  const { query, run: go } = api;",
        "  query();",
        "  go();",
        "}",
        'export function g({ query: ask }: import("./api").Api) {',
        "  ask();",
        "}",
        'import * as space from "./gone";',
        "export async function h(own: any) {",
        '  const { late, named: by } = await import("./gone");',
        "  late();",
        "  by();",
        '  const all = await import("./gone");',
        "  const { through } = all;",
        "  through();",
        "  const { member } = space;",
        "  member();",
        "  const { loose } = own;",
        "  loose();",
        "}",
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
    // A const destructured name is the member it takes.
    "query();": "src/api.ts#Api.[type].query",
    "go();": "src/api.ts#Api.[type].run",
    // So is one destructured from a parameter with a written type.
    "ask();": "src/api.ts#Api.[type].query",
    // The member of a module that is not found is not the name it is given.
    "late();": "unresolved:missing-module",
    "by();": "unresolved:missing-module",
    "through();": "unresolved:missing-module",
    "member();": "unresolved:missing-module",
    "loose();": "src/use.ts#h.[local].loose",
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
        "type Service<T> = T extends true ? { run(): void } : { run(): void };",
        "declare const yes: Service<true>, no: Service<false>, mixed: Service<boolean>;",
        "yes.run();",
        "no.run();",
        "mixed.run();",
        // A chain: each other end is visibly an object, or one can be `any`.
        "type Chain<T> = T extends 1 ? { ask(): void } : T extends 2 ? { tell(): void } : T extends 3 ? { hear(): void } : never;",
        "declare const ask: Chain<1>, tell: Chain<2>;",
        "ask.ask();",
        "tell.tell();",
        "type Loose<T> = T extends 1 ? { ask(): void } : T extends 2 ? any : never;",
        "declare const loose: Loose<1>;",
        "loose.ask();",
        "function use(fn: (opts: { next: { (): void; (n: number): void }; at: { n: 1 } }) => void) {}",
        "use((opts) => opts.next());",
        "type Open<T> = T extends true ? any : { run(): void };",
        "function call<T>(service: Open<T>) {",
        "  service.run();",
        "}",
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
    "yes.run();": "src/use.ts#Service.[type].[true].run",
    "no.run();": "src/use.ts#Service.[type].[false].run",
    "mixed.run();": [
      "src/use.ts#Service.[type].[false].run",
      "src/use.ts#Service.[type].[true].run",
    ],
    "ask.ask();": "src/use.ts#Chain.[type].[true].ask",
    "tell.tell();": "src/use.ts#Chain.[type].[false].[true].tell",
    "loose.ask();": "unresolved:local",
    "use((opts) => opts.next());": "src/use.ts#use.[inline].[type].next",
    "service.run();": "unresolved:local",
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
        "export function make() {",
        "  function go() {}",
        "  let moved = () => {};",
        "  moved = () => {};",
        "  return { go, moved };",
        "}",
        "",
      ].join("\n"),
      "src/use.ts": [
        'import { one, two, spread, computed, chosen, nested, make } from "./objects";',
        "one.run();",
        "two.run();",
        "spread.start();",
        "spread.stop();",
        "computed.dyn();",
        "computed.plain();",
        "chosen.run();",
        "nested.inner.go();",
        "const made = make();",
        "made.go();",
        "made.moved();",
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
    "const made = make();": "src/objects.ts#make",
    // A factory's shorthand member, from another file: its declaring file
    // writes `go` nowhere; `moved` is reassigned there.
    "made.go();": "src/objects.ts#make.[return].[object].go",
    "made.moved();": "unresolved:local",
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
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "c41");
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
        // In types that no declaration names, what a call can go to.
        "export declare const list: Array<() => { send(): void; size: number }>;",
        "export declare const made: Array<() => {",
        "  close(): void;",
        "  baseUrl(): string;",
        "  size: number;",
        "}>;",
        "made[0]!().close();",
        "export const close = () => {};",
        "export const baseUrl = () => 'x';",
        "export function start(on: (o: object) => void) {",
        "  on({ open() {}, shut() {} });",
        "}",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(root, "src/doc.js"),
      "/** @type {{ invoke(): void }} */\nconst rpc = JSON.parse('');\nrpc.invoke();\n",
    );
    const report = await indexProject(
      root,
      languageRegistry([typescript]),
      graphStore.graphStorage(store),
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.failed, []);
    const symbols = new Map(
      graphStore.findSymbols(store).map((s) => [s.id, s]),
    );
    const members = [...symbols.values()].filter((s) =>
      s.identity.includes(".[type]."),
    );
    assert.ok(members.length >= 4, "type-literal member symbols");
    const inline = [...symbols.values()].filter((s) => s.data?.anonymous);
    assert.deepEqual(inline.map(shownName).sort(), [
      "list › send (inline type)",
      "made › baseUrl (inline type)",
      "made › close (inline type)",
    ]);
    // Asked by name it stands behind a declared one, and is no second answer
    // unless something calls it.
    const view = queryView(store, 10);
    const asked = (selector) =>
      selectSymbols(store, view, selector, 10).map((s) => s.identity);
    const identity = (name) => inline.find((s) => s.name === name).identity;
    assert.deepEqual(asked("baseUrl"), ["baseUrl"]);
    assert.deepEqual(asked("close"), ["close", identity("close")]);
    assert.deepEqual(asked("send"), [identity("send")]);
    // A line is its owner's, but for the one that the member is alone on.
    const { text: source } = graphStore.getFile(store, "src/api.ts");
    const line = (text) =>
      `src/api.ts:${source.slice(0, source.indexOf(text)).split("\n").length}`;
    assert.deepEqual(asked(line("const list")), ["list"]);
    assert.deepEqual(asked(line("const made")), ["made"]);
    assert.deepEqual(asked(line("  size: number;")), ["made"]);
    assert.deepEqual(asked(line("  baseUrl():")), [identity("baseUrl")]);
    const contains = graphStore
      .links(store)
      .filter((l) => l.kind === "contains");
    assert.ok(contains.length > 0);
    for (const link of contains) {
      assert.equal(link.resolution, "resolved", link.targetName);
      assert.ok(symbols.has(link.targetId), link.targetName);
      assert.ok(symbols.has(link.sourceId), link.targetName);
    }
  } finally {
    graphStore.close(store);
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
        "export function g({ done }: { done(): void }) {",
        "  done();",
        "}",
        "",
      ].join("\n"),
    },
    "src/use.ts",
  );
  assert.deepEqual(got, {
    "keyed.run();": "unresolved:index-signature",
    "mapped.a();": got["mapped.a();"],
    "cb();": "src/use.ts#f.[param].cb",
    "factory();": "src/use.ts#f.[local].factory",
    // Nobody else can call what the parameter's own type declares.
    "done();": "src/use.ts#g.[param].done",
  });
  assert.ok(
    typeof got["mapped.a();"] === "string" &&
      got["mapped.a();"].startsWith("unresolved"),
    `mapped type member: ${got["mapped.a();"]}`,
  );
});

/**
 * For each step kind the receiver walk follows, a value with two producers
 * never gives a definite link to one producer's member. One file per case,
 * indexed together.
 */
const TWO_PRODUCERS = {
  "find on a literal": "[a, b].find((x) => !!k)!.run();",
  at: "const list = [a, b];\nlist.at(-1)!.run();",
  reduce: "const list = [a, b];\nlist.reduce((x, y) => y).run();",
  "Array.from": "const list = [a, b];\nArray.from(list)[0]!.run();",
  "a default and a call": "function use(x = a) { x.run(); }\nuse(b);\nuse();",
  "a constructor parameter property":
    "class P { constructor(private h = one) {} go() { this.h.run(); } }\nnew P(two);",
  "a field written elsewhere":
    "class S { h = a; swap() { this.h = b; } go() { this.h.run(); } }",
  "a property written elsewhere":
    "const state = { h: a };\nstate.h = b;\nstate.h.run();",
  "two arguments to one type parameter":
    "declare function either<T>(x: T, y: T): T;\neither(a, b).run();",
  "await of a generic result":
    "declare function load<T>(v: T): Promise<T>;\nasync function go() { (await load(pick ? a : b)).run(); }",
  "Promise.all":
    "async function go() { const [x] = await Promise.all([a, b]); x.run(); }",
  "an array pushed to":
    "const plugins = [one];\nplugins.push(two);\nfor (const x of plugins) x.run();",
  "a spread of a choice":
    "const merged = { ...(pick ? { r: one } : { r: two }) };\nmerged.r.run();",
  "a write through a computed key":
    "const state = { h: one, g: one };\nexport function set(k: keyof typeof state) { state[k] = two; }\nstate.h.run();",
  "Object.assign to an object":
    "const state = { h: one };\nObject.assign(state, { h: two });\nstate.h.run();",
  "a returned object's class, written later":
    "class One { run() {} }\nclass Two { run() {} }\nfunction make() { return { h: new One() }; }\nconst made = make();\nObject.assign(made, { h: new Two() });\nmade.h.run();",
  "a class in an object, written through a key":
    "class One { run() {} }\nclass Two { run() {} }\nconst state = { h: new One() };\n(state as Record<string, unknown>)[k] = new Two();\nstate.h.run();",
  "a type argument in a written result":
    "class One { run() {} }\nclass Two { run() {} }\ntype Same<T> = T;\ndeclare function hold<T>(x: T): { v: Same<T> };\nhold(pick ? new One() : new Two()).v.run();",
  "a function that gives its argument back":
    "class One { run() {} }\nclass Two { run() {} }\nfunction same<T>(x: T) { return x; }\nsame(pick ? new One() : new Two()).run();",
  "a class's field that a method gives, written later":
    "class One { run() {} }\nclass Two { run() {} }\nclass Held { h = new One(); of() { return this.h; } set() { this.h = new Two(); } }\nnew Held().of().run();",
  "a function in a variable, replaced":
    "class One { run() {} }\nclass Two extends One { override run() {} }\nlet make = () => new One();\nmake = () => new Two();\nmake().run();",
  "a function in a class's field, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nclass App { make = () => new One(); }\nconst app = new App();\napp.make = () => new Two();\napp.make().run();",
  "a function in an object, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nconst api = { make: () => new One() };\napi.make = () => new Two();\napi.make().run();",
  "a function by its name in a variable, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nlet make = real;\nmake = () => new Two();\nmake().run();",
  "a function handed to a constructor that has a default":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nclass App { constructor(private make = real) {} go() { this.make().run(); } }\nnew App(() => new Two()).go();",
  "a function by its name in a field, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nclass App { make = real; }\nconst app = new App();\napp.make = () => new Two();\napp.make().run();",
  "a readonly field that its constructor sets":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nclass App { readonly make = real; constructor(other: typeof real) { this.make = other; } }\nnew App(() => new Two()).make().run();",
  "a function by its name in an object, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nconst api = { real };\napi.real = () => new Two();\napi.real().run();",
  "what a function gives, in a variable, replaced":
    "class One { run() {} }\nclass Two { run() {} }\nfunction real() { return new One(); }\nconst maker = () => () => new One();\nlet make = maker();\nmake = () => new Two();\nmake().run();",
  "an inferred field of a class that names its type elsewhere":
    "class One { run() {} }\nclass Two { run() {} }\nclass Held { a = { h: new One() }; put(x: One) { void x; } swap() { this.a.h = new Two(); } }\ndeclare const held: Held;\nheld.a.h.run();",
  "an inferred getter of a class that names its type elsewhere":
    "class One { run() {} }\nclass Two { run() {} }\nclass Held { a = { h: new One() }; get b() { return this.a; } put(x: One) { void x; } swap() { this.a.h = new Two(); } }\ndeclare const held: Held;\nheld.b.h.run();",
  "an object's type beside one that names the class":
    "class One { run() {} }\nclass Two { run() {} }\nconst state = { a: { h: new One() } };\ndeclare const held: typeof state & { other?: One };\nstate.a.h = new Two();\nheld.a.h.run();",
  "a conditional": "(pick ? a : b).run();",
  "for-of": "const list = [a, b];\nfor (const x of list) x.run();",
  "a reassigned let": "let x = a;\nif (pick) x = b;\nx.run();",
  "an inferred return":
    "function choose() { if (pick) return a; return b; }\nchoose().run();",
};

test("no step kind gives a definite link to one of two producers", async () => {
  const header = [
    "export {};",
    "declare const pick: boolean;",
    "declare const k: string;",
    "const one = { run() {} };",
    "const two = { run() {} };",
    "declare const a: { run(): void };",
    "declare const b: { run(): void };",
    "",
  ].join("\n");
  const cases = Object.entries(TWO_PRODUCERS);
  const files = Object.fromEntries(
    cases.map(([, body], i) => [`src/case${i}.ts`, header + body + "\n"]),
  );
  const got = await indexOutcomes(files, true);
  const failures = [];
  cases.forEach(([kind], i) => {
    const runs = Object.entries(got[`src/case${i}.ts`] ?? {}).filter(([key]) =>
      /@.*\brun$/.test(key),
    );
    if (runs.length === 0) failures.push(`${kind}: no run call`);
    for (const [key, outcome] of runs)
      if (typeof outcome === "string" && outcome.startsWith("src/"))
        failures.push(`${kind}: ${key} -> ${outcome}`);
  });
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
        "class Backup { getState() { return 2; } }",
        "function read(this: void, item = new Store(), other = new Backup()) {",
        "  item.getState();",
        "}",
        "read(new Backup(), new Store());",
        "declare const stores: Store[];",
        "declare function listen<T>(x: T, ...hooks: ((s: Store) => void)[]): void;",
        "declare function pair<T>(x: T, ...hooks: [() => void, (s: Store) => void]): void;",
        "declare const input: boolean;",
        "listen(input ? {} : {}, s => s.getState());",
        "listen(input ? {} : {}, function(this: void, s) { s.getState(); });",
        "pair(input ? {} : {}, () => {}, s => s.getState());",
        "Array.from(stores)[0]!.getState();",
        "async function inspect() {",
        "  for await (const store of stores) store.getState();",
        "}",
        // An open computed write leaves an escaping instance's field unverified;
        // `new Logger()` still writes its type, as `: Logger` would.
        "function fill(items: unknown[], i: number) { const copy = items.slice(); copy[i] = 1; }",
        "class Logger { error() {} }",
        "class Adapter { private readonly logger = new Logger(); fail() { this.logger.error(); } }",
        "export function makeAdapter() { return new Adapter(); }",
        // Anyone may write these properties: a written type stands at the end.
        "export function put(o: any, k: string, v: unknown) { o[k] = v; }",
        "type Call = { query(): void };",
        "type Client<R> = { [K in keyof R]: Call };",
        "declare function client<R>(of?: R): Client<R>;",
        "const kit = { client: client<{ a: 1 }>(), store: new Store() };",
        "kit.client.a.query();",
        "const made = () => { return { client: client({ b: 1 }) }; };",
        "made().client.b.query();",
        "const { client: taken } = made();",
        "taken.b.query();",
        "const cast = { it: kit as unknown as Client<{ on: 1 }> };",
        "cast.it.on.query();",
        // Put together, so perhaps otherwise later.
        "kit.store.getState();",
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
    got["item.getState(); @item.getState"],
    "src/use.ts#Backup.getState",
  );
  for (const line of [
    "listen(input ? {} : {}, s => s.getState());",
    "listen(input ? {} : {}, function(this: void, s) { s.getState(); });",
    "pair(input ? {} : {}, () => {}, s => s.getState());",
  ])
    assert.equal(got[`${line} @s.getState`], "src/use.ts#Store.getState");
  assert.equal(
    got["Array.from(stores)[0]!.getState(); @(expression).getState"],
    "src/use.ts#Store.getState",
  );
  assert.equal(
    got["for await (const store of stores) store.getState(); @store.getState"],
    "unresolved:receiver-unverified",
  );
  assert.equal(
    got[
      "class Adapter { private readonly logger = new Logger(); fail() { this.logger.error(); } } @this.logger.error"
    ],
    "src/use.ts#Logger.error",
  );
  for (const receiver of [
    "kit.client.a",
    "made().client.b",
    "taken.b",
    "cast.it.on",
  ])
    assert.equal(
      Object.entries(got).find(
        ([at]) =>
          at.startsWith(`${receiver}.query();`) && at.endsWith(".query"),
      )?.[1],
      "src/use.ts#Call.[type].query",
      receiver,
    );
  assert.equal(
    got["kit.store.getState(); @kit.store.getState"],
    "unresolved:receiver-unverified",
  );
});
