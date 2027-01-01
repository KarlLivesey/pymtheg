// SPDX-License-Identifier: MIT
// A TypeScript re-index that extracts only the edited file must leave the
// store identical, row for row, to a cold index of the edited tree: edits to
// a declaration another file uses. Imports, exports and project layouts are
// in graph-typescript-reindex-modules.test.mjs; the harness is
// typescript-reindex-harness.ts.
import { endlessTesting } from "../dist/graph/languages/typescript/endless-types.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphStore from "../dist/graph/store.js";
import { typescriptModule } from "../dist/graph/languages/typescript/index.js";
import { NODE_NAMES } from "../dist/graph/languages/typescript/extract-context.js";
import { statistics } from "../dist/graph/languages/typescript/module-claims.js";
import {
  analysing,
  comparing,
  loadedCharacters,
  worthUpTo,
} from "../dist/graph/languages/typescript/scoped-cost.js";
import {
  equalAfterEdits,
  shapeTest,
  tsconfig,
  TOUCH,
  TOUCH_JS,
} from "./typescript-reindex-harness.ts";

/**
 * Each shape: the files, the edited file, and its visible edit. The edited
 * file ends with `touch` (TOUCH), so the body-only edit is the same for all.
 */
const SHAPES = [
  {
    name: "an exported signature",
    file: "src/f.ts",
    files: {
      "src/f.ts":
        "export function f(x: number): string {\n  return String(x);\n}\n" +
        TOUCH,
      "src/g.ts": 'import { f } from "./f";\nf(1).toUpperCase();\n',
    },
    edit: "export function f(x: number): number {\n  return x;\n}\n" + TOUCH,
  },
  {
    name: "an inferred return type changed by a body edit",
    file: "src/f.ts",
    files: {
      "src/f.ts":
        "class A {\n  a() {}\n}\nclass B {\n  b() {}\n}\nexport function make(x: A | B) {\n  if (x instanceof A) return x;\n  throw 0;\n}\n" +
        TOUCH,
      "src/g.ts":
        'import { make } from "./f";\ndeclare const v: never;\nmake(v).a();\n',
    },
    edit:
      "class A {\n  a() {}\n}\nclass B {\n  b() {}\n}\nexport function make(x: A | B) {\n  if (x instanceof B) return x;\n  throw 0;\n}\n" +
      TOUCH,
  },
  {
    name: "declaration merging",
    file: "src/f.ts",
    files: {
      "src/f.ts":
        "export function f() {}\nexport namespace f {\n  export const x = { a() {} };\n}\n" +
        TOUCH,
      "src/g.ts": 'import { f } from "./f";\nf.x.a();\n',
    },
    edit:
      "export function f() {}\nexport namespace f {\n  export const x = { b() {} };\n}\n" +
      TOUCH,
  },
  {
    name: "an enum member",
    file: "src/f.ts",
    // g.ts walks a receiver, but not into f.ts: a body edit is scoped.
    files: {
      // The member's value selects the overload another file calls.
      "src/f.ts": "export enum E {\n  A = 1,\n}\n" + TOUCH,
      "src/p.ts":
        "export function pick(x: 1): { one(): void };\nexport function pick(x: number): { other(): void };\nexport function pick(x: number) {\n  return { one() {}, other() {} };\n}\n",
      "src/g.ts":
        'import { E } from "./f";\nimport { pick } from "./p";\npick(E.A).one();\n',
    },
    edit: "export enum E {\n  A = 3,\n}\n" + TOUCH,
  },
  {
    name: "a class member used through inheritance elsewhere",
    file: "src/f.ts",
    // g.ts walks a receiver, but not into f.ts: a body edit is scoped.
    files: {
      "src/f.ts":
        "export class Root {\n  m() {}\n}\nexport class Base extends Root {\n  m() {}\n}\n" +
        TOUCH,
      "src/g.ts":
        'import { Base } from "./f";\nclass D extends Base {}\nnew D().m();\n',
    },
    edit:
      "export class Root {\n  m() {}\n}\nexport class Base extends Root {}\n" +
      TOUCH,
  },
  {
    name: "overloads",
    file: "src/f.ts",
    files: {
      "src/f.ts":
        "export function f(x: string): string;\nexport function f(x: number): number;\nexport function f(x: unknown) {\n  return x;\n}\n" +
        TOUCH,
      "src/g.ts": 'import { f } from "./f";\nf(1).toFixed();\n',
    },
    edit:
      "export function f(x: string): string;\nexport function f(x: number): string;\nexport function f(x: unknown) {\n  return x;\n}\n" +
      TOUCH,
  },
  {
    name: "a JavaScript file with JSDoc types",
    file: "src/f.js",
    // In a JavaScript file every token of a body is compared (the binder
    // declares members from bodies there): a body edit is scoped with the
    // files that can see it.
    files: {
      "src/f.js":
        "/** @returns {string} */\nexport function f() {\n  return globalThis.value;\n}\n" +
        TOUCH_JS,
      "src/g.ts": 'import { f } from "./f.js";\nf().toUpperCase();\n',
    },
    edit:
      "/** @returns {number} */\nexport function f() {\n  return globalThis.value;\n}\n" +
      TOUCH_JS,
  },
];

for (const shape of SHAPES) shapeTest(shape);

test("TypeScript re-index equals cold: a receiver walk that newly finds the edited file", async () => {
  // Walks ask every file for writes to a member. For `state.h` one finds
  // f.ts, which it had not read and g.ts cannot see; for `state.k`, d.ts,
  // whose types come to follow f.ts.
  const f =
    'import { state, B } from "./h";\nexport function set(): void {\n  void state;\n  void B;\n}\nexport const own = { other: 1 };\n';
  const merged =
    'import type { Box, Merge, X, Y } from "./merge";\ndeclare const named: Merge<X | Y>;\nnamed.open().close();\ndeclare const boxes: Merge<Box<X> | Box<Y>>;\nboxes.get().close();\ndeclare const written: X & Y;\nwritten.open().close();\ndeclare function pick<T>(a: T, b: T): T;\ndeclare const x: X, y: Y;\npick(y, x).close();\nboxes.same().get();\n';
  // Each value has a type that merges X and Y in an order nobody wrote.
  const unwritten = [
    'import type { Box, Fn, Merge, Plugin, X, Y } from "./merge";',
    'import { fx, fy, px, py } from "./merge";',
    "type Api<P> = P extends Plugin<infer I>[] ? I : never;",
    "declare function use<P extends Plugin<any>[]>(...p: P): Api<P>;",
    "use(px, py).open().close();",
    "type All<T> = T extends readonly ((x: infer I) => void)[] ? I : never;",
    "declare const list: All<(typeof fx | typeof fy)[]>;",
    "list.open().close();",
    "declare const pair: All<[typeof fx, typeof fy]>;",
    "pair.open().close();",
    "type Each<T> = T extends Record<string, (x: infer I) => void> ? I : never;",
    "declare const each: Each<{ a: typeof fx; b: typeof fy }>;",
    "each.open().close();",
    "type Run<T> = T extends { run: (x: infer I) => void } ? I : never;",
    "declare const run: Run<{ run: typeof fx | typeof fy }>;",
    "run.open().close();",
    "type At<P extends unknown[]> = P[number] extends Plugin<infer I> ? I : never;",
    "declare const at: At<[Plugin<X>, Plugin<Y>]>;",
    "at.open().close();",
    "type Named<U> = (U extends unknown ? Fn<U> : never) extends Fn<infer I> ? I : never;",
    "declare const named: Named<X | Y>;",
    "named.open().close();",
    "type Boxed<T> = T extends (x: Box<infer I>) => void ? I : never;",
    "declare const boxed: Boxed<(x: Box<X> | Box<Y>) => void>;",
    "boxed.open().close();",
    "declare function build<A>(m: { [K in keyof A]: Plugin<A[K]> }): A;",
    "declare const both: Plugin<X> | Plugin<Y>;",
    "build({ run: both }).run.open().close();",
    "declare const held: Box<Merge<X | Y>>;",
    "held.get().open().close();",
    "interface V { get(): X & Y } interface W { get(): Y & X }",
    "declare const twice: Merge<V | W>;",
    "twice.get().close();",
    "type Flat<T> = { [K in keyof T]: T[K] } & {};",
    "declare const flat: Flat<Merge<X | Y>>;",
    "flat.open().close();",
    "const spread = { ...use(px, py), extra: 1 };",
    "spread.open().close();",
    "interface Extended extends Merge<X | Y> { z: 1 }",
    "declare const extended: Extended;",
    "extended.open().close();",
    "declare function is(value: unknown): value is Merge<X | Y>;",
    "export function narrow(value: { z: 1 }): void {",
    "  if (is(value)) value.open().close();",
    "}",
    // The same through aliases: what stands for a parameter decides.
    "type Same<T> = T;",
    "type AndNot<T> = T & { not: T };",
    "type Nested<T, U = Same<T>> = AndNot<U & T>;",
    "declare function same<P extends Plugin<any>[]>(...p: P): Same<Api<P>>;",
    "same(px, py).open().close();",
    "declare function andNot<P extends Plugin<any>[]>(...p: P): AndNot<Api<P>>;",
    "andNot(px, py).open().close();",
    "declare function nested<P extends Plugin<any>[]>(...p: P): Nested<Api<P>>;",
    "nested(px, py).open().close();",
    "declare function flatSame<P extends Plugin<any>[]>(...p: P): Same<Flat<Api<P>>>;",
    "flatSame(px, py).open().close();",
    "declare function inferred<T>(value: T): AndNot<T>;",
    "inferred(use(px, py)).open().close();",
    "declare function indexed<P extends Plugin<any>[]>(...p: P): Same<{ it: Api<P> }['it']>;",
    "indexed(px, py).open().close();",
    "type Loop<T> = Same<T> & { next: Loop<T> };",
    "declare function loop<P extends Plugin<any>[]>(...p: P): Loop<Api<P>>;",
    "loop(px, py).open().close();",
    "const copy = { ...andNot(px, py), extra: 1 };",
    "copy.open().close();",
    // An interface is written for it, whatever its own argument is.
    "declare function wrapped<T>(value: T): Nested<Box<T>>;",
    "wrapped(use(px, py).open()).same();",
    // A member written as the alias's parameter has the argument's type.
    "wrapped(use(px, py).open()).not.same();",
    "interface Held<T> extends Same<Box<T>> { held: Box<T>; it: T }",
    "declare function holder<T>(value: T): AndNot<Held<Box<T>>>;",
    "holder(use(px, py).open()).not.it.same();",
    // Not where the argument is inferred, or hides another of its places.
    "inferred(use(px, py).open()).not.open();",
    "type Pair<A, B> = A & { not: B };",
    "declare function hiding<T>(value: T): Pair<Pair<Box<X>, T>, X>;",
    "hiding(use(px, py).open()).not.open();",
    "type Either<T> = { not: T extends string ? never : T; at: { it: T }['it'] };",
    "declare function either<T>(value: T): Either<T>;",
    "either(use(px, py).open()).not.open();",
    "either(use(px, py).open()).at.open();",
    // What is only inferred for one is X or Y, by the order.
    "inferred(use(px, py).open()).open();",
    "",
  ].join("\n");
  const tower = (levels) =>
    [
      "type Level0<T> = T;",
      ...Array.from(
        { length: levels },
        (_, at) => `type Level${at + 1}<T> = Level${at}<T> & Level${at}<T>;`,
      ),
      `declare function top<T>(value: T): Level${levels}<Box<T>>;`,
      "top(use(px, py).open()).same();",
      // Every interface passes three parameters on, a level for each five.
      "interface Pass0<A, B, C> { it: A }",
      ...Array.from(
        { length: levels / 5 },
        (_, at) =>
          `interface Pass${at + 1}<A, B, C> extends Pass${at}<A, B, C> {}`,
      ),
      `declare function pass<T>(value: T): Pass${levels / 5}<Box<T>, T, T>;`,
      "pass(use(px, py).open()).it.same();",
      "",
    ].join("\n");
  const kind = (name) => `export interface ${name} {\n  still(): void;\n}\n`;
  const using = (left) =>
    `import type { Right } from "./right";\nimport type { Left } from "./${left}";\ndeclare function given<T>(take: (value: T) => void): T;\ntype Each<T> = T extends unknown ? (value: T) => void : never;\ndeclare const either: Each<Left | Right>;\ngiven(either).still();\n`;
  const takes = (file) => (store) => {
    const { data } = graphStore
      .linksForFile(store, "src/order/use.ts")
      .find(({ targetName }) => targetName.endsWith(".still"));
    assert.deepEqual(
      data.targets.map((target) => target.file),
      [`src/order/${file}`],
    );
  };
  const iterates =
    'import { steps } from "./steps.js";\nsteps([][Symbol.iterator]);\nclass Own {\n  #go() {}\n  run() {\n    steps(this.#go);\n  }\n}\nvoid Own;\n';
  // `asks.ts` has the second of each pair made first.
  const kinds =
    'import { text } from "./text";\nexport function kinds(\n  either: string[] | Promise<string>,\n  mapped: { [K in "first" | "second"]: () => void },\n  giving: { give(): string[] | Promise<string> },\n): void {\n  text(either);\n  text(mapped);\n  text(giving);\n}\n';
  const choice =
    'import { run, runs } from "./run.js";\nimport { twinA, twinB } from "./twins";\nexport function choice(q: boolean): void {\n  run(q ? twinB : twinA);\n}\nclass Sure {\n  start() {}\n}\nexport function either(value: Sure | typeof twinA): void {\n  runs(value);\n  for (const each of [twinB, twinA]) runs(each);\n}\n';
  const followed = [];
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/h.ts":
        "export interface G {\n  go(): void;\n}\nexport class A implements G {\n  go() {}\n}\nexport class B implements G {\n  go() {}\n}\nexport const state = { h: new A() as G, k: new A() as G };\n",
      "src/g.ts": 'import { state } from "./h";\nstate.h.go();\n',
      "src/k.ts": 'import { state } from "./h";\nstate.k.go();\n',
      "src/f.ts": f,
      "src/e.ts": 'import { own } from "./f";\nexport const mid = own;\n',
      "src/d.ts":
        'import { mid } from "./e";\nimport { B } from "./h";\nmid.k = new B();\n',
      // Types the compiler lists in the order it first meets them: `one.ts`
      // asks for the second of each pair before `z.ts` asks for both.
      "src/merge.ts":
        "export interface X {\n  open(): X;\n  close(): void;\n}\nexport interface Y {\n  open(): Y;\n  close(): void;\n}\nexport interface Box<T> {\n  get(): T;\n  same(): Box<T>;\n}\nexport type Merge<U> = (U extends unknown ? (arg: U) => void : never) extends (arg: infer I) => void ? I : never;\nexport interface Plugin<A> {\n  install: (app: A) => void;\n}\nexport type Fn<A> = (x: A) => void;\nexport declare const px: Plugin<X>, py: Plugin<Y>;\nexport declare const fx: (x: X) => void, fy: (x: Y) => void;\n",
      "src/one.ts":
        'import { Box, Merge, Y, fy, py } from "./merge";\nexport function one(y: Y, box: Merge<Box<Y>>): void {\n  y.close();\n  box.get().close();\n  py.install(y);\n  fy(y);\n}\n',
      "src/unwritten.ts": unwritten,
      "src/z.ts": merged,
      "src/steps.js": "export function steps(next) {\n  next();\n}\n",
      "src/iterates.js": iterates,
      "src/asks.ts":
        'export function asks(p: Promise<string>, a: string[], k: "second"): void {\n  p.then(() => k.trim());\n  a.push("b");\n}\n',
      "src/kinds.ts": kinds,
      "src/twins.ts":
        "export const twinA = { start() {} };\nexport const twinB = { start() {} };\n",
      "src/afirst.ts": 'import { twinB } from "./twins";\ntwinB.start();\n',
      "src/run.js":
        "export function run(plugin) {\n  plugin.start();\n}\nexport function runs(plugin) {\n  plugin.start();\n}\n",
      "src/choice.ts": choice,
      "src/text.ts": "export function text(v: any) {\n  v.trim();\n}\n",
      "src/order/left.ts": kind("Left"),
      "src/order/right.ts": kind("Right"),
      "src/order/use.ts": using("left"),
    },
    [
      // Named types are created in the order of their files' paths: a file
      // added between others, or renamed, changes it for its own types only.
      {
        name: "a file added before the others",
        edit: { "src/order/early.ts": kind("Early") },
        check: takes("right.ts"),
      },
      {
        name: "a comment beside it",
        edit: { "src/order/use.ts": using("left") + "// edit\n" },
        scoped: true,
        check: takes("right.ts"),
      },
      {
        name: "a file renamed past the other",
        edit: {
          "src/order/left.ts": null,
          "src/order/west.ts": kind("Left"),
          "src/order/use.ts": using("west"),
        },
        check: takes("west.ts"),
      },
      {
        name: "a comment after the rename",
        edit: { "src/order/use.ts": using("west") + "// edit\n" },
        scoped: true,
        check: takes("west.ts"),
      },
      {
        name: "a comment where merged types choose an overload",
        edit: { "src/z.ts": merged + "// edit\n" },
        scoped: true,
        check: (store) => {
          const calls = graphStore.linksForFile(store, "src/z.ts");
          const closed = calls.filter(({ targetName }) =>
            targetName.endsWith(".close"),
          );
          const keys = ({ data }) => data.targets.map((t) => t.key);
          assert.deepEqual(
            closed.map((link) => link.data.reason ?? keys(link)),
            [
              // Which of two interfaces, or of two boxes, nobody wrote.
              "receiver-unverified",
              "receiver-unverified",
              // `X & Y` says its order, and one of two alike is kept.
              ["method:X.close"],
              ["method:X.close"],
            ],
          );
          // Both are shown; and a box of either has the one `get`.
          assert.deepEqual(keys(closed[0]), [
            "method:X.close",
            "method:Y.close",
          ]);
          const same = calls.findLast(({ targetName }) =>
            targetName.endsWith(".get"),
          );
          assert.equal(same.data.reason, undefined);
          assert.deepEqual(keys(same), ["method:Box.get"]);
        },
      },
      {
        name: "a comment where an order nobody wrote is inferred",
        edit: { "src/unwritten.ts": unwritten + "// edit\n" },
        scoped: true,
        check: (store) => {
          const calls = graphStore.linksForFile(store, "src/unwritten.ts");
          const last = (name) =>
            calls.findLast(({ targetName }) => targetName.endsWith(name)).data;
          assert.equal(last(".same").reason, undefined);
          assert.deepEqual(
            last(".same").targets.map(({ key }) => key),
            ["method:Box.same"],
          );
          assert.equal(last(".open").reason, "receiver-unverified");
          const written = (end) =>
            calls.filter(({ range }) =>
              unwritten.slice(0, range.end).endsWith(end),
            );
          for (const end of [".not.same", ".not.it.same"]) {
            const [{ data }] = written(end);
            assert.equal(data.reason, undefined, end);
            assert.deepEqual(
              data.targets.map(({ key }) => key),
              ["method:Box.same"],
            );
          }
          const withheld = [...written(".not.open"), ...written(".at.open")];
          assert.deepEqual(
            withheld.map(({ data }) => data.reason),
            Array(4).fill("receiver-unverified"),
          );
          const merges = calls.filter(({ targetName }) =>
            targetName.endsWith(".close"),
          );
          assert.equal(merges.length, 23);
          for (const { data, range } of merges)
            assert.deepEqual(
              [data.reason, data.targets.map(({ key }) => key)],
              ["receiver-unverified", ["method:X.close", "method:Y.close"]],
              `offset ${range.start}`,
            );
        },
      },
      {
        name: "a comment where a method named by a symbol is handed over",
        edit: { "src/iterates.js": iterates + "// edit\n" },
        scoped: true,
      },
      {
        name: "a comment where a union and a mapped type are handed over",
        edit: { "src/kinds.ts": kinds + "// edit\n" },
        scoped: true,
      },
      {
        name: "a comment where one of two literals alike is handed over",
        edit: { "src/choice.ts": choice + "// edit\n" },
        scoped: true,
        check: (store) => {
          const calls = graphStore
            .linksForFile(store, "src/run.js")
            .filter(({ targetName }) => targetName.endsWith(".start"));
          // Which twin a value is that is not followed is not said.
          assert.deepEqual(
            calls.map(({ data }) => data.targets.map(({ key }) => key)),
            [
              ["method:twinA.start", "method:twinB.start"],
              ["method:Sure.start"],
            ],
          );
        },
      },
      // Each alias names the one before it twice: the work grows by the
      // levels, not by doubling.
      ...[0, 5, 10, 20].map((levels) => ({
        name: `aliases ${levels} levels deep`,
        edit: { "src/unwritten.ts": unwritten + tower(levels) },
        check: (store) => {
          const { data } = graphStore
            .linksForFile(store, "src/unwritten.ts")
            .findLast(({ targetName }) => targetName.endsWith(".same"));
          assert.deepEqual(
            data.targets.map(({ key }) => key),
            ["method:Box.same"],
          );
          const { aliasesFollowed, scopesAnswered } = statistics;
          followed.push([aliasesFollowed, scopesAnswered]);
          if (levels < 20) return;
          for (const counted of [0, 1]) {
            const [five, ten, twenty] = followed
              .slice(1)
              .map((counts, at) => counts[counted] - followed[at][counted]);
            assert.ok(ten > five, `${five} ${ten} ${twenty}`);
            assert.equal(twenty - ten, 2 * (ten - five));
          }
        },
      })),
      { name: "without them", edit: { "src/unwritten.ts": unwritten } },
      {
        name: "a member write added with an export",
        edit: {
          "src/f.ts":
            f.replace("void B;", "state.h = new B();") +
            "export const more = 1;\n",
        },
        scoped: true,
      },
      { name: "both removed", edit: { "src/f.ts": f }, scoped: true },
      {
        name: "the object another file writes a member of",
        edit: { "src/f.ts": f.replace("own = { other: 1 }", "own = state") },
        scoped: true,
      },
      { name: "that undone", edit: { "src/f.ts": f }, scoped: true },
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: the body of an exported arrow function", async () => {
  // Hono's shape: `export const splitPath = (path: string): string[] => {…}`.
  const f =
    'export const split = (path: string): string[] => {\n  return path.split("/");\n};\n';
  // Edits that other files see without importing the edited file: each
  // takes the full analysis.
  const umd =
    'export function first(): string {\n  return "";\n}\nexport function second(): number {\n  return 1;\n}\nexport { first as action };\n';
  const service =
    "export class Left {\n  mode = 1;\n}\nexport class Right {\n  mode = 2;\n}\nglobalThis.service = new Left();\n";
  const node = "export const process = 0;\nexport const env = process;\n";
  // What another file sees of a body: nothing where the return type is
  // written; the inferred type of a class member a constructor assigns; what
  // a function called where it is written narrows after it.
  const seen =
    "class A {\n  a() {}\n}\nclass B {\n  b() {}\n}\nexport class Box {\n  item;\n  constructor(x: A, y: B) {\n    const v = { x, y };\n    this.item = v.x;\n  }\n  size(): number {\n    return 1;\n  }\n}\ndeclare const either: A | B;\n((): void => {\n  if (either instanceof B) throw 0;\n})();\nexport const one = either;\n";
  // Each name is the local one in the first branch, Node's in the second.
  const shadow = (name, first, second) =>
    `declare const shim: { cwd(): string };\ndeclare function register(x: unknown): void;\nexport function setup(mock: boolean): void {\n  if (mock) {\n    const ${name} = shim;\n    register(${first});\n  } else {\n    register(${second});\n  }\n}\n`;
  const shadowed = [...NODE_NAMES, "require"].flatMap((name) =>
    [`() => ${name}`, name].flatMap((form) => [
      {
        name: `a local ${form}`,
        edit: { "src/shadow.ts": shadow(name, form, "0") },
      },
      {
        name: `${form} moved out of the scope that declares it`,
        edit: { "src/shadow.ts": shadow(name, "0", form) },
        scoped: false,
      },
    ]),
  );
  const over = (both, alone = "[text]") =>
    `export function both(text: string): string[];\nexport function both(text: any) {\n  return ${both};\n}\nexport function other(text: string): string[];\nexport const between = 1;\nexport function alone(text: any) {\n  return ${alone};\n}\nexport function other(text: any) {\n  return text;\n}\n`;
  // In many programs it is compared as long as that is half the work of
  // analysing everything, by the source they load: so in react-hook-form's
  // 138 and in a small project's few, and not in astro's 619.
  const worth = (programs, each, project) =>
    comparing(Array.from({ length: programs }, () => each)) <=
    worthUpTo(analysing(project));
  assert.equal(worth(138, 270_000, 2_590_000), true);
  assert.equal(worth(619, 2_650_000, 9_110_000), false);
  assert.equal(worth(15, 500, 2_000), true);
  const loads = (text, ...loadedBy) => ({
    text,
    result: { data: { loadedBy } },
  });
  assert.deepEqual(
    [
      ...loadedCharacters(
        [loads("four", "a", "b"), loads("no", "b")],
        ["b", "a"],
      ),
    ],
    [
      ["b", 6],
      ["a", 4],
    ],
  );
  await equalAfterEdits(
    {
      "tsconfig.json": JSON.stringify({
        ...JSON.parse(tsconfig()),
        compilerOptions: {
          ...JSON.parse(tsconfig()).compilerOptions,
          allowUmdGlobalAccess: true,
        },
      }),
      "src/f.ts": f,
      "src/g.ts": 'import { split } from "./f";\nsplit("a").map((x) => x);\n',
      // A UMD global re-exports umd.ts; use.ts reads it without an import.
      "src/umd.ts": umd,
      "src/lib.d.ts": 'export * from "./umd";\nexport as namespace Lib;\n',
      "src/use.ts": "export {};\nLib.action();\n",
      // A JavaScript assignment to the global object declares a global.
      "src/service.js": service,
      "src/mode.ts": "export const m: typeof service.mode = service.mode;\n",
      // So does one to a name nothing declares, but none in TypeScript.
      "src/named.js": service.replace("globalThis.service", "Named.service"),
      "src/names.ts":
        "export const n: typeof Named.service.mode = Named.service.mode;\n",
      "src/worker.ts":
        'import { split } from "./f";\ndeclare const self: { onmessage: unknown };\nself.onmessage = split;\nglobalThis.name = split("a");\n',
      // Whether `process` is free decides Node's library targets.
      "src/node.ts": node,
      "src/seen.ts": seen,
      "src/shadow.ts": shadow("process", "0", "0"),
      "src/json.ts": 'export const value = JSON.parse("{}");\n',
      "src/over.ts": over("[text]"),
      "src/calls.ts":
        'import { alone, both } from "./over";\nboth("a").map(String);\nalone("a").map(String);\n',
      "src/sees.ts":
        'import { Box, one } from "./seen";\ndeclare const box: Box;\nbox.item.a();\none.a();\nbox.size();\n',
    },
    [
      {
        name: "a statement in the arrow function's body",
        edit: { "src/f.ts": f.replace("=> {\n", "=> {\n  void 0;\n") },
        scoped: true,
        compared: false,
      },
      {
        name: "a call in a method with a written return type",
        edit: {
          "src/seen.ts": seen.replace("return 1;", "String(1);\n    return 1;"),
        },
        scoped: true,
        compared: false,
      },
      {
        name: "what the body behind an overload gives, which no caller sees",
        edit: { "src/over.ts": over("[text, 1]") },
        scoped: true,
        extracted: 1,
        compared: false,
      },
      {
        name: "what one behind another name gives",
        edit: { "src/over.ts": over("[text, 1]", "[1]") },
        scoped: true,
        compared: true,
      },
      {
        name: "what a constructor's local gives a member",
        edit: { "src/seen.ts": seen.replace("{ x, y }", "{ x: y, y }") },
      },
      {
        name: "what a function called in place narrows",
        edit: {
          "src/seen.ts": seen.replace("instanceof B", "instanceof A"),
        },
        compared: true,
      },
      {
        name: "its returned value",
        edit: {
          "src/f.ts": f.replace('path.split("/")', 'path.split("/").reverse()'),
        },
        scoped: true,
      },
      {
        name: "an export beside a file that assigns to the global object",
        edit: { "src/f.ts": f + "export const added = 1;\n" },
        scoped: true,
        extracted: 3,
      },
      ...shadowed,
      {
        name: "what a UMD global's re-export names",
        edit: {
          "src/umd.ts": umd.replace("first as action", "second as action"),
        },
        scoped: false,
      },
      {
        name: "the value a JavaScript global is assigned",
        edit: {
          "src/service.js": service.replace("new Left()", "new Right()"),
        },
        scoped: false,
      },
      {
        name: "the value an undeclared JavaScript name's member is assigned",
        edit: {
          "src/named.js": service
            .replace("globalThis.service", "Named.service")
            .replace("new Left()", "new Right()"),
        },
        scoped: false,
      },
      {
        name: "a declaration that bound a Node name",
        edit: {
          "src/node.ts": node.replace(
            "export const process = 0;",
            "export const config = { process: 0 };",
          ),
        },
        scoped: false,
      },
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: ordinary edits inside functions", async () => {
  const f = `export class A {\n  a() {}\n}\nexport class B {\n  b() {}\n}\nconst made = { go() {} };
export class Job {\n  item: A;\n  constructor() {\n    this.item = new A();\n  }
  run(flag: boolean) {\n    if (flag) return;\n    void this.item;\n  }\n}
export function give(flag: boolean) {\n  const size = 1;\n  return { size, left: flag ? new A() : new A() };\n}
export function pick() {\n  return made;\n}
export const end = () => {\n  void 0;\n};
export const flat = (list: string[]): string => {\n  const all = list.map((one) => {\n    return one;\n  });\n  return all.join();\n};\n`;
  const edit = (from, to) => {
    assert.ok(f.includes(from), from);
    return { "src/f.ts": f.replace(from, to) };
  };
  const late = (body, check = "true", made = "", sure = "") =>
    `import { fail } from "./fail";\nexport function named() {\n  void 0;\n}\nexport class Late {\n  kind;\n  constructor() {\n    ${made}\n  }\n  leave() {\n    ${body}\n  }\n}\nexport function leave() {\n  ${body}\n}\nexport const quit = () => {\n  ${body}\n};\nexport function isLate(value: unknown) {\n  void fail;\n  return ${check};\n}\nexport function sure(value: unknown): asserts value is Late {\n  ${sure}\n}\n`;
  // Which member of tools.ts is written, a constant says.
  const keyed = (own, inner) =>
    `import { tools } from "./tools";\nimport { KEY } from "./key";\nconst OWN = "${own}";\nObject.defineProperty(tools, OWN, { value: 1 });\nReflect.set(tools, KEY, 1);\nexport function later(any: any) {\n  const INNER = "${inner}";\n  Object.defineProperty(any, INNER, { value: 1 });\n}\n`;
  // No module: what it declares is global.
  const script = (made) =>
    `class Wide {\n  go() {}\n}\nclass Wider {\n  go() {}\n}\nfunction makeWide() {\n  return ${made};\n}\nconst box = { shared: { go() {} } };\nconst shared = box.shared;\n`;
  const old = (member, given) =>
    `function Old() {\n  this.name = "";\n  ${member}\n}\nfunction init() {\n  ${given}\n}\ninit();\nexports.Old = Old;\nexports.first = "";\n`;
  const inner = (gives, stops) =>
    `export function make() {\n  return { go() {} };\n}\nexport function holder() {\n  const inner = (): ReturnType<typeof make> | undefined => {\n    ${gives}\n  };\n  const stop = () => {\n    ${stops}\n  };\n  return { gate: inner(), stop };\n}\n`;
  // What each function is without a written type rests on its body, but for
  // what is held by something of one.
  const seen = ({
    open = "",
    stop = "",
    inner = "",
    set = "",
    done = "",
    grown = "",
    held = "",
    either = "return new A();",
    later = "",
    made = "",
  } = {}) =>
    `import { A, B } from "../src/f";\nimport { fail } from "../src/fail";
export function ensure(value: unknown): asserts value is A {\n  if (!value) throw 0;\n}
const log = (...all: unknown[]) => void all;
export function open(value: A | B) {\n  ${open}\n  return value;\n}
export function get() {\n  let __item: A | undefined = new A();\n  const set: () => void = () => {\n    ${set}\n  };\n  set();\n  const done = () => {\n    ${done}\n    return 1;\n  };\n  void done;\n  return () => __item;\n}
export function grown() {\n  const all = [];\n  ${grown}\n  return all;\n}
type Held = (flag: boolean) => () => { a(): void };\nexport const held: Held = (flag) => () => {\n  ${held}\n  return new A();\n};
type Either = (() => A) | (() => B);\nexport function either() {\n  const one: Either = () => {\n    ${either}\n  };\n  return one;\n}
export async function* later() {\n  let value: A | B = new A();\n  ${later}\n  yield value;\n}
export const stop = () => {\n  ${stop}\n};
export class Inner {\n  #stop(): never {\n    throw 0;\n  }\n  give = () => {\n    ${inner}\n  };\n}
export const made = () => {\n  ${made}\n  return { a: new A(), b: new B() };\n};\nexport { log };\n`;
  // A variable of the module, which one function writes to and one gives.
  const state = (line) =>
    `import { make } from "./made";\nconst held = make();\nconst one = { run() {} };\nconst two = { run() {} };\nlet now: any = one;\nexport const get = () => now;\nexport function write(): void {\n  now.go = () => held;\n}\nfunction first() {\n  return undefined ?? { go() {} };\n}\nexport { first };\nlet count = 0;\nexport function set(): void {\n  count++;\n  void [two, count];\n  ${line}\n}\n`;
  const writes = (name, line, compared) => ({
    name,
    edit: { "src/state.ts": state(line) },
    scoped: true,
    compared,
  });
  // Whether an edit is known to be unseen without a description of the file.
  let steps = 0;
  const shape = (name, body, unseen = false) => ({
    name,
    edit: { "strict/seen.ts": seen(body) },
    ...(unseen && { scoped: true }),
    check: () => {
      const described = statistics.surfaceSteps - steps;
      steps = statistics.surfaceSteps;
      if (unseen) assert.equal(described, 0, name);
    },
  });
  // Files that see f.ts: sees.ts, far.ts, and look.ts, which looks up what
  // makes an object. Of \`end\` a caller sees whether it comes back.
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/f.ts": f,
      "src/fail.ts":
        "export type One = 1;\nexport function fail(): never {\n  throw 0;\n}\n",
      "src/sees.ts":
        'import { end, give } from "./f";\ngive(true).left.a();\nend();\ngive(false).left.a();\n',
      "src/late.ts": late(""),
      "src/script.ts": script("new Wide()"),
      "src/global.ts": "makeWide().go();\nexport {};\n",
      "src/after.ts":
        'import { isLate, Late, leave, named, sure } from "./late";\ndeclare const either: Late | string;\nleave();\nnew Late().leave();\nif (isLate(either)) either.leave();\nelse either.trim();\nnamed.extra?.toFixed();\nnew Late().kind?.push(1);\nleave();\ndeclare const some: unknown;\nsure(some);\nsome.leave();\n',
      // Reads types alone: no walk of it goes into a body of late.ts.
      "src/types.ts":
        'import type { isLate, Late, quit } from "./late";\ndeclare const left: [ReturnType<typeof quit>] extends [never] ? Late : string;\nleft.leave();\ndeclare const kind: Late["kind"];\nkind.push(1);\ndeclare const is: typeof isLate extends (x: unknown) => x is Late ? Late : string;\nis.leave();\n',
      "src/old.js": old("", ""),
      "src/uses.js":
        'const { Old, first, more } = require("./old");\nnew Old().name.trim();\nnew Old().late?.push(1);\nfirst.trim();\nmore?.toFixed();\n',
      "src/far.ts": 'import { Job } from "./f";\nnew Job().run(true);\n',
      "src/look.ts":
        'import { pick } from "./f";\nconst other = { go() {} };\nconst one = Math.random() ? pick() : other;\none.go();\n',
      // Any file can write what it looks up, if only by mistake.
      "src/shares.ts": "const one = shared;\none.go();\nexport {};\n",
      "src/tools.ts":
        "function made() {}\nexport const tools = { run: made, stop: made };\n",
      "src/runs.ts": 'import { tools } from "./tools";\ntools.run();\n',
      "src/keyed.ts": keyed("other", "other"),
      "src/key.ts": 'export const KEY: string = "other";\n',
      "src/apart.ts":
        "function made() {}\nconst tools = { run: made };\ntools.run();\n",
      "src/inner.ts": inner("return make();", ""),
      "src/state.ts": state(""),
      "src/made.ts": "export const make = () => ({ go() {} });\n",
      "src/makes.ts":
        'import { make } from "./made";\nconst other = { go: () => 2 };\nconst one = Math.random() ? make() : other;\none.go();\n',
      "src/first.ts": 'import { first } from "./state";\nfirst().go();\n',
      "src/given.ts": 'import { get } from "./state";\nget().run();\n',
      // What `gate` is rests on whether an inner function's end is reached,
      // which its written type does not say, and `left` on one whose type does.
      "src/gates.ts":
        'import { holder } from "./inner";\nfunction backup() {\n  return { go() { return 2; } };\n}\nconst { gate = backup() } = holder();\ngate.go();\ndeclare const left: [ReturnType<ReturnType<typeof holder>["stop"]>] extends [never] ? ReturnType<typeof backup> : string;\nleft.go();\n',
    },
    [
      {
        name: "whether an inner function's end is reached",
        edit: {
          "src/inner.ts": inner("if (Math.random()) return make();", ""),
        },
        scoped: true,
      },
      {
        name: "never, and its type says so",
        edit: {
          "src/inner.ts": inner(
            "if (Math.random()) return make();",
            "throw 0;",
          ),
        },
        scoped: true,
      },
      {
        name: "all undone",
        edit: { "src/inner.ts": inner("return make();", "") },
      },
      {
        name: "a variable of their own that added lines write to",
        edit: edit(
          "const size = 1;",
          "const size = 1;\n  let own = 1;\n  [own] = [2];\n  own++;",
        ),
        scoped: true,
        compared: false,
      },
      {
        name: "and gone again",
        edit: { "src/f.ts": f },
        scoped: true,
        compared: false,
      },
      writes("a write to the module's variable that is given", "now = two;"),
      writes("of something else", "now = one;", false),
      writes("another file's object, whose member is written", "now = held;"),
      writes("one that nobody asks for", "count++;"),
      writes("once more", "count++;\n  count++;", false),
      writes("a function of the module", "(first as unknown) = get;"),
      {
        name: "a local in a method that gives nothing",
        edit: edit(
          "if (flag)",
          "const local = 1;\n    void local;\n    if (flag)",
        ),
        scoped: true,
        compared: false,
        // No walk or lookup read this body.
        extracted: 1,
      },
      ...[
        ["a constant that is the key of a write", keyed("run", "other")],
        ["and is another key again", keyed("other", "other")],
        ["one in a body, of a value of any type", keyed("other", "run")],
        ["and that again", keyed("other", "other")],
      ].map(([name, text]) => ({ name, edit: { "src/keyed.ts": text } })),
      {
        // Its type is the same: only its value says which member.
        name: "one that another file declares",
        edit: { "src/key.ts": 'export const KEY: string = "run";\n' },
      },
      {
        name: "and that again",
        edit: { "src/key.ts": 'export const KEY: string = "other";\n' },
      },
      {
        name: "a line before a callback, which moves it",
        edit: edit("const all", "const added = 1;\n  void added;\n  const all"),
        scoped: true,
        extracted: 1,
      },
      {
        name: "the body of a constructor",
        edit: edit(
          "this.item = new A();",
          "const item = new A();\n    this.item = item;",
        ),
        scoped: true,
      },
      {
        name: "a number in what a function gives",
        edit: edit("size = 1", "size = 2"),
        scoped: true,
      },
      {
        name: "a string that nobody reads",
        edit: edit("void 0;", 'void "text";'),
        scoped: true,
      },
      {
        name: "a line in the object it gives",
        edit: edit("{ size, left", "{ size, more: 1, left"),
        scoped: true,
      },
      {
        name: "another type in it",
        edit: edit("? new A() : new A()", "? new B() : new B()"),
        scoped: true,
      },
      {
        name: "another object, of the same type",
        edit: edit("return made;", "return { go() {} };"),
        scoped: true,
      },
      {
        name: "a write to it",
        edit: edit("return made;", "made.go = () => {};\n  return made;"),
        scoped: true,
      },
      {
        name: "a write to a variable of its own",
        edit: edit(
          "return made;",
          "let shared;\n  shared = { go() {} };\n  return made;",
        ),
        scoped: true,
      },
      {
        name: "the same, to the global one now",
        edit: edit("return made;", "shared = { go() {} };\n  return made;"),
        scoped: true,
      },
      {
        name: "a function that no longer comes back",
        edit: {
          "src/f.ts":
            'import { fail } from "./fail";\n' +
            f.replace("void 0;", "fail();"),
        },
        scoped: false,
      },
      { name: "all undone", edit: { "src/f.ts": f } },
      // What only the lookups in look.ts read: which literals there are.
      {
        name: "a second return",
        edit: edit(
          "return made;",
          "if (Math.random()) return { go() {} };\n  return made;",
        ),
        scoped: true,
      },
      {
        name: "the literal in a local",
        edit: edit("return made;", "const own = { go() {} };\n  return own;"),
        scoped: true,
      },
      {
        name: "a member more in the literal",
        edit: edit(
          "return made;",
          "const own = { go() {}, stop() {} };\n  return own as typeof made;",
        ),
        scoped: true,
      },
      {
        name: "and taken out again",
        edit: edit(
          "return made;",
          "const own = { go() {} };\n  return own as typeof made;",
        ),
        scoped: true,
      },
      {
        name: "nothing it finds",
        edit: edit("return made;", "return globalThis as never;"),
      },
      // What a body tells others though it gives nothing back.
      {
        // The arrow function gives `never` then: `left` is a Late.
        name: "functions that no longer come back",
        edit: { "src/late.ts": late("fail();") },
        scoped: true,
      },
      {
        name: "a predicate the compiler infers",
        edit: { "src/late.ts": late("", "value instanceof Late") },
      },
      {
        name: "a member given to a function",
        edit: { "src/late.ts": late("named.extra = 1;") },
      },
      {
        name: "a property only a constructor gives a type",
        edit: { "src/late.ts": late("", "true", "this.kind = [1];") },
      },
      {
        name: "a body that no longer parses",
        edit: { "src/late.ts": late("if (") },
        check: (store, report) =>
          assert.deepEqual(report.failed, ["src/late.ts"]),
      },
      {
        name: "and does again",
        edit: { "src/late.ts": late("") },
        check: (store, report) => assert.deepEqual(report.failed, []),
      },
      {
        name: "an import in a body",
        edit: {
          "src/late.ts": late(
            'type One = import("./fail").One;\n  void import("./fail");',
          ),
        },
      },
      {
        name: "a global in a body",
        edit: {
          "src/late.ts": late(
            "declare global { interface Wide { go(): void } }",
          ),
        },
      },
      {
        name: "the body of an assertion function",
        edit: { "src/late.ts": late("", "true", "", "if (!value) throw 0;") },
      },
      {
        name: "what a global function gives",
        edit: { "src/script.ts": script("new Wider()") },
      },
      {
        name: "members a JavaScript body gives",
        edit: { "src/old.js": old("this.late = [];", "exports.more = 1;") },
      },
      {
        name: "and does not, with two files more",
        edit: {
          "src/old.js": old("", ""),
          "strict/tsconfig.json": JSON.stringify({
            compilerOptions: { strict: true, types: [], lib: ["es2022"] },
          }),
          "strict/seen.ts": seen(),
          "strict/types.ts": `import type { A } from "../src/f";
import type * as seen from "./seen";
export type Given = ReturnType<typeof seen.open>;
export type Never = [ReturnType<typeof seen.stop>] extends [never] ? A : string;
export type Inner = [ReturnType<seen.Inner["give"]>] extends [never] ? A : string;
export type Sure = undefined extends ReturnType<ReturnType<typeof seen.get>> ? string : A;
export type Grown = ReturnType<typeof seen.grown>[number];
export type Held = ReturnType<ReturnType<typeof seen.held>>;
export type Either = ReturnType<ReturnType<typeof seen.either>>;
export type Later = ReturnType<typeof seen.later> extends AsyncGenerator<infer T> ? T : never;
export type Made = ReturnType<typeof seen.made>["b"];
`,
          // By types alone: no walk of it goes into a body of seen.ts.
          "strict/asks.ts": `import type * as types from "./types";
declare const given: types.Given;
given.a();
declare const never: types.Never;
never.a();
declare const inner: types.Inner;
inner.a();
declare const sure: types.Sure;
sure.a();
declare const grown: types.Grown;
grown.a();
declare const held: types.Held;
held.a();
declare const either: types.Either;
either.b();
declare const later: types.Later;
later.a();
declare const made: types.Made;
made.b();
`,
        },
        check: () => void (steps = statistics.surfaceSteps),
      },
      shape("a call added", { open: 'log("here", value);' }, true),
      shape("another text in it", { open: 'log("there", value);' }, true),
      shape(
        "a constant and a function that nothing names",
        { made: "const own = () => new B();\n  log(own());" },
        true,
      ),
      shape("a call that asserts", { open: "ensure(value);" }),
      shape("one that never comes back", { stop: "fail();" }),
      shape("a private one", { inner: "this.#stop();" }),
      shape("neither", {}),
      shape("a function called in place", {
        stop: "(() => {\n    throw 0;\n  })();",
      }),
      shape("a choice", { open: "log(value instanceof A && value);" }),
      shape("a condition that narrows", {
        open: "if (value instanceof B) return new A();",
      }),
      shape("another condition", {
        open: "if (value instanceof A) return new A();",
      }),
      shape("a case that narrows", {
        open: "switch (true) {\n    case value instanceof B:\n      return new A();\n  }",
      }),
      shape("another case", {
        open: "switch (true) {\n    case value instanceof A:\n      return new A();\n  }",
      }),
      shape("an assignment to what is given back", {
        open: "value = new A();",
      }),
      shape("a name of its own for it", { made: "const A = B;" }),
      shape("a local that is assigned", { set: "__item = undefined;" }),
      shape("another one of that name", {
        set: "let __item: undefined;\n    __item = undefined;",
      }),
      shape("the one around it, behind an assertion", {
        set: "(__item as unknown) = undefined;",
      }),
      shape("the one around it again", { set: "__item = undefined;" }),
      shape("and it is read alone", { set: "log(__item);" }),
      shape("none of it", {}),
      shape("one whose name a local's member has", {
        done: "const was = { __item };\n    log(was);\n    __item = undefined;",
      }),
      shape("an array that grows", { grown: "all.push(new A());" }),
      shape("by another type", { grown: "all.push(new B());" }),
      shape("what is given back later", { later: "value = new B();" }),
      shape("one more", { later: "yield new B();" }),
      shape("what is waited for", { later: "await fail();" }),
      shape("none", {}),
      shape(
        "in what a written type holds",
        { held: "if (Math.random()) return { a() {} };" },
        true,
      ),
      shape("in what one of two holds", { either: "return new B();" }),
    ],
    typescriptModule(),
  );
  // A walk is noted with the function bodies it read, by their numbers.
  const parts = (run, apart, above = "") =>
    `${above}export function apart(): number {\n  ${apart}return 1;\n}\nexport const pick = {\n  run(): number {\n    ${run}return 1;\n  },\n};\n`;
  const added = "function added(): void {}\nadded();\n";
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/parts.ts": parts("", ""),
      "src/other.ts": "export function other(): number {\n  return 1;\n}\n",
      "src/walks.ts":
        'import { pick } from "./parts";\nconst o = Math.random() ? pick : { run: () => 2 };\no.run();\n',
    },
    [
      ["a body that no walk read", parts("", "void 0;\n  "), 1],
      ["one that a walk read", parts("void 0;\n    ", "void 0;\n  "), 2],
      ["and back", parts("", "void 0;\n  "), 2],
      [
        "a write to a name of its own",
        parts("", "let z = 1;\n  z = 2;\n  "),
        1,
      ],
      ["a function above, which moves the numbers", parts("", "", added), 2],
      ["the unread one by its new number", parts("", "void 1;\n  ", added), 1],
      ["the read one by its", parts("void 1;\n    ", "", added), 2],
      ["the function above gone, and a body", parts("void 2;\n    ", ""), 2],
    ]
      .map(([name, text, extracted]) => ({
        name,
        edit: { "src/parts.ts": text },
        scoped: true,
        extracted,
      }))
      .concat({
        name: "bodies of two files at once",
        edit: {
          "src/parts.ts": parts("", ""),
          "src/other.ts":
            "export function other(): number {\n  void 0;\n  return 1;\n}\n",
        },
        scoped: false,
      }),
    typescriptModule(),
  );
  // What a search did not find counts too: a use that is new in a body nobody
  // read. Each library has a body that gets one; each user follows a value.
  // Two objects of one structure: only the value says whose member is called.
  const kinds =
    "export const one = { run() {} };\nexport const two = { run() {} };\ntype Merge<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;\nexport interface Runs { run(): void }\nexport declare const merged: Merge<{ get(): Runs } | { get(): Runs & { more: 1 } }>;\n";
  const from = 'import { one, two } from "./kinds";\n';
  // Whatever reaches it can have another `h` from then on.
  const sinks =
    'import { two } from "./kinds";\nexport function keep(value: any): void {\n  value.h = two;\n}\n';
  /** Each: the library with a body to fill, its user, and what fills it. Each
   * fails without the note of its search (read-notes.ts), but for the writes,
   * which count as such, and the implementation of overloads, which is read by nobody. */
  const searched = {
    // The compiler reads a type in a comment in JavaScript only.
    "a comment names a type that the compiler does not take": [
      (body) =>
        `/** @returns {string} */\nexport function make() {\n  void keep;\n  return ${body === "void keep;" ? '"".trim()' : body};\n}\n`,
      'import { make } from "./lib";\nconst got = make();\ngot.run?.();\n',
      ["{ run() {} }"],
    ],
    "an array gets another element": [
      (body) =>
        `${from}const list = [one];\nexport const first = () => list[0]!;\nexport function add(): void {\n  ${body}\n}\n`,
      'import { first } from "./lib";\nfirst().run();\n',
      ["list.unshift(two);", "list.reverse();", "keep(list);"],
    ],
    "a namespace is handed on": [
      (body) =>
        `import * as ns from "./state";\n${from}void ns;\nexport function add(): void {\n  ${body}\n}\n`,
      'import { state } from "./state";\nstate.h.run();\n',
      ["keep(ns);", "keep(ns.state);"],
    ],
    "an object is handed on by its name": [
      (body) =>
        `${from}export const held = { h: one };\nexport function add(): void {\n  ${body}\n}\n`,
      'import { held } from "./lib";\nheld.h.run();\n',
      ["keep(held);"],
    ],
    "an object is handed on by an imported name": [
      (body) =>
        `import { state } from "./state";\n${from}void state;\nexport function add(): void {\n  ${body}\n}\n`,
      'import { state } from "./state";\nstate.h.run();\n',
      ["keep(state);"],
    ],
    "a base class hands on its instance": [
      (body) =>
        `${from}export class Base {\n  h = one;\n  setup(): void {\n    ${body}\n  }\n}\n`,
      'import { Base } from "./lib";\nimport { one } from "./kinds";\nclass Sub extends Base {\n  own = { h: one };\n  go(): void {\n    this.h.run();\n    this.own.h.run();\n  }\n}\nnew Sub().go();\n',
      ["keep(this);", "this.h = two;"],
    ],
    "a private function is called with another value": [
      (body) =>
        `${from}function pick(x: any = one) {\n  return x;\n}\nexport const given = () => pick();\nexport function add(): void {\n  ${body}\n}\n`,
      'import { given } from "./lib";\ngiven().run();\n',
      ["pick(two);", "keep(pick);"],
    ],
    "a constructor hands on what it makes": [
      (body) =>
        `${from}class Made {\n  constructor() {\n    ${body}\n  }\n  run() {}\n}\nexport function each(call: (made: any) => void): void {\n  call(new Made());\n}\nexport function add(): void {}\n`,
      'import { each } from "./lib";\neach((made) => made.run());\n',
      ["keep(this);", "return two as never;", "this.run = () => {};"],
    ],
    "a function is written to": [
      (body) =>
        `${from}class Made {\n  run() {}\n}\nexport function each(call: (made: any) => void): void {\n  call(new Made());\n}\nexport function add(): void {\n  ${body}\n}\n`,
      'import { each } from "./lib";\neach((made) => made.run());\n',
      ["(each as unknown) = keep;", "keep(Made);", 'eval("each = 1");'],
    ],
    // What a lookup follows, with no walk that reads the body (looked-bodies.ts):
    // where a write with an open key leads, which can be the object asked for.
    ...Object.fromEntries(
      [
        ["an open write", "", ""],
        [
          "an open write of a third file",
          'import { where } from "./lib";\nexport function set(key: string): void {\n  where()[key] = 2;\n}\n',
          "",
        ],
        ["an open write through a variable", "", "const at: any = table;"],
      ].map(([name, far, local]) => [
        `${name} comes to lead there`,
        [
          (body) =>
            `${from}const table: any = {};\nexport const held = undefined ?? { run() {} };\nexport function where(): any {\n  ${local}\n  ${body}\n  return ${local ? "at" : "table"};\n}\n${far ? "" : "export function set(key: string): void {\n  where()[key] = 2;\n}\n"}`,
          'import { held } from "./lib";\nheld.run();\n',
          [
            "const table: any = held;\n  if (Math.random()) return table;",
            "if (Math.random()) return held;",
          ],
          far && { "src/far.ts": far },
        ],
      ]),
    ),
    // Which function returns what counts, and which variable is a constant.
    "functions in a body exchange names": [
      (body) =>
        `${from}const table: any = {};\nexport const held = undefined ?? { run() {} };\nfunction where(): any {\n  ${body}\n  return table;\n}\nexport function set(key: string): void {\n  where()[key] = 2;\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      ["function one(): any {", "const one = (): any => {"].flatMap((one) => {
        const two = (first, second) =>
          `${one.replace("one", first)}\n    return table;\n  }\n  ${one.replace("one", second)}\n    return held;\n  }\n  if (Math.random()) return current();`;
        const deep = (first, second) =>
          `function ${first}(): any {\n    const at: any = table;\n    return at;\n  }\n  function ${second}(): any {\n    const at: any = held;\n    return at;\n  }\n  if (Math.random()) return current();`;
        return [two, deep].flatMap((text) => [
          text("current", "next"),
          text("next", "current"),
        ]);
      }),
    ],
    "a function in a body becomes async": [
      (body) =>
        `${from}const table: any = {};\nexport const held = undefined ?? { run() {} };\nfunction where(): any {\n  ${body}\n  return table;\n}\nexport function set(key: string): void {\n  where()[key] = 2;\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      ["", "async "].map(
        (kind) =>
          `${kind}function pick(): any {\n    return held;\n  }\n  if (Math.random()) return pick();`,
      ),
    ],
    "functions in place change what they are for": [
      (body) =>
        `${from}const table: any = {};\nexport const held = undefined ?? { run() {} };\nfunction where(): any {\n  ${body}\n  return table;\n}\nexport function set(key: string): void {\n  where()[key] = 2;\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      ["if (Math.random()) return", "void"].map((first, at, both) => {
        const run = (use, value) =>
          `${use} (() => {\n    const at: any = ${value};\n    return at;\n  })();`;
        return `${run(first, "table")}\n  ${run(both[1 - at], "held")}`;
      }),
    ],
    // Only the type leads there: no walk or lookup comes into the function.
    "a function's own name that another file calls is written": [
      (body) =>
        `export function give() {\n  ${body === "void keep;" ? "const reset = () => 1;" : body}\n  void keep;\n  return { reset };\n}\n`,
      'import { give } from "./lib";\ndeclare const made: ReturnType<typeof give>;\nmade.reset();\n',
      ["", "\n  reset = () => 2;", "\n  [reset] = [() => 2];"].map(
        (write) => `let reset = () => 1;${write}`,
      ),
    ],
    "a written key is no constant any more": [
      (body) =>
        `${from}export const held = undefined ?? { run() {} };\nexport function set(): void {\n  ${body}\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      ["const", "let"].map(
        (kind) =>
          `${kind} key = "other";\n  Object.defineProperty(held, key, { value: 2 });`,
      ),
    ],
    "a value moves to where its name is another": [
      (body) =>
        `${from}const table: any = {};\nexport const held = undefined ?? { run() {} };\nfunction where(): any {\n  let at: any;\n  const first: any = table;\n  ${body}\n  return at;\n}\nexport function set(key: string): void {\n  where()[key] = 2;\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      [
        "{\n    const first: any = held;\n    void first;\n  }\n  at = first;",
        "{\n    const first: any = held;\n    void first;\n    at = first;\n  }",
      ],
    ],
    "an open write can be of another member by its type": [
      (body) =>
        `${from}declare const either: { a: 1 } | { run: 2 };\nexport const held = undefined ?? { run() {} };\nexport function set(key: string): void {\n  const at = either;\n  ${body}\n  at[key as never] = 2 as never;\n}\n`,
      'import { held } from "./lib";\nheld.run();\n',
      ['if ("a" in at) return;', 'if ("run" in at) return;'],
    ],
    "an implementation gives something else": [
      (body) =>
        `import { one, merged, type Runs } from "./kinds";\nexport function give(x: string): Runs;\nexport function give(x: number): Runs;\nexport function give(x: string | number) {\n  ${body}\n  return one;\n}\n`,
      'import type { give } from "./lib";\ndeclare const made: ReturnType<typeof give>;\nmade.run();\n',
      ["if (x) return merged.get();"],
    ],
    "an object hands itself on": [
      (body) =>
        `${from}export const held = {\n  h: one,\n  set(): void {\n    ${body}\n  },\n};\n`,
      'import { held } from "./lib";\nheld.h.run();\n',
      ["keep(this);", "this.h = two;"],
    ],
    "a variable is assigned": [
      (body) =>
        `${from}let current = one;\nexport const now = () => current;\nexport function add(): void {\n  ${body}\n}\n`,
      'import { now } from "./lib";\nnow().run();\n',
      ["[current] = [two];", "current = two;", "current ??= one;"],
    ],
    "a parameter is assigned": [
      (body) =>
        `${from}function same(x = one) {\n  ${body}\n  return x;\n}\nexport const given = () => same();\n`,
      'import { given } from "./lib";\ngiven().run();\n',
      ["[x] = [two];", "x = two;", "x ??= one;"],
    ],
    "a variable inside takes the write": [
      (body) =>
        `${from}let current = one;\nexport const now = () => current;\nexport function add(): void {\n  ${body}\n  current = two;\n}\n`,
      'import { now } from "./lib";\nnow().run();\n',
      ["let current = one;", "var current = one;"],
    ],
    "the same, by a name with two underscores": [
      (body) =>
        `${from}let __current = one;\nexport const now = () => __current;\nexport function add(): void {\n  ${body}\n  __current = two;\n}\n`,
      'import { now } from "./lib";\nnow().run();\n',
      ["let __current = one;", "var __current = one;"],
    ],
    "the same, by a name written in another way": [
      (body) =>
        `${from}let current = one;\nexport const now = () => current;\nexport function add(): void {\n  ${body}\n  \\u0063urrent = two;\n}\n`,
      'import { now } from "./lib";\nnow().run();\n',
      ["let current = one;"],
    ],
    "a write behind an assertion": [
      (body) =>
        `${from}let current = one;\nexport const now = () => current;\nexport function add(): void {\n  ${body}\n  (current as unknown) = two;\n}\n`,
      'import { now } from "./lib";\nnow().run();\n',
      ["let current = one;"],
    ],
    "a parameter inside takes the write": [
      (body) =>
        `${from}function same(__x = one) {\n  const set = () => {\n    ${body}\n    __x = two;\n  };\n  set();\n  return __x;\n}\nexport const given = () => same();\n`,
      'import { given } from "./lib";\ngiven().run();\n',
      ["let __x = one;", "class __x {}"],
    ],
    "a callback reads its arguments": [
      (body) =>
        `${from}const list = [one];\nlist.forEach(function (item) {\n  ${body}\n  void item;\n});\nexport const first = () => list[0]!;\n`,
      'import { first } from "./lib";\nfirst().run();\n',
      [
        "keep(arguments[2]);",
        "(arguments[2] as unknown as (typeof one)[])[0] = two;",
      ],
    ],
  };
  await Promise.all(
    Object.entries(searched).map(
      async ([name, [library, user, uses, more]]) => {
        const text = (body) =>
          `import { keep } from "./sinks";\n${library(body)}`;
        await equalAfterEdits(
          {
            "tsconfig.json": tsconfig(),
            "src/kinds.ts": kinds,
            "src/sinks.ts": sinks,
            "src/state.ts":
              'import { one } from "./kinds";\nexport const state = { h: one };\n',
            "src/lib.ts": text("void keep;"),
            "src/user.ts": user,
            ...more,
          },
          // Each beside nothing, then one in place of the other.
          [
            ...uses.flatMap((use) => [use, "void keep;"]),
            ...(uses.length > 1 ? [...uses, "void keep;"] : []),
          ].map((use, at) => ({
            name: `${name}: ${use} (${at})`,
            edit: { "src/lib.ts": text(use) },
          })),
          typescriptModule(),
        );
      },
    ),
  );
});

test("TypeScript re-index equals cold: edits inside functions of a file that projects of one program share", async () => {
  // Alike but for where their output and source are, so one program, until a
  // file names the package itself: that leads each to its own source.
  const options = (rootDir, paths) =>
    JSON.stringify({
      compilerOptions: {
        ...(paths && { paths }),
        module: "nodenext",
        types: [],
        lib: ["es2022"],
        outDir: "../out",
        rootDir,
      },
      include: [".", "../common"],
    });
  const manifest = (x) =>
    JSON.stringify({ name: "root", type: "module", exports: { "./x": x } });
  const common = (body) =>
    `export async function give() {\n  ${body}\n}\nexport function apart() {\n  void 0;\n}\n`;
  const use =
    'import { give } from "../common/f.js";\nconst made = await give();\nmade.go();\n';
  const source = (name) =>
    `export class ${name} {\n  go() {}\n}\nexport const make = () => new ${name}();\n`;
  const edit = (body) => ({ "common/f.ts": common(body) });
  const own = 'const { make } = await import("root/x");\n  return make();';
  const targets = (store, name = "made.go", from = "use") =>
    ["p", "q"].map(
      (project) =>
        graphStore
          .linksForFile(store, `${project}/${from}.ts`)
          .find(
            ({ targetName, kind }) => targetName === name && kind === "calls",
          ).data.targets?.[0].file,
    );
  const near = 'import { near } from "../common/near.js";\nnear();\n';
  await equalAfterEdits(
    {
      "package.json": manifest("./out/x.js"),
      "p/tsconfig.json": options("../srca"),
      "q/tsconfig.json": options("../srcb"),
      "p/use.ts": use,
      "q/use.ts": use,
      "p/near.ts": near,
      "q/near.ts": near,
      "common/near.d.ts": "export declare function near(): void;\n",
      "common/f.ts": common("return { go() {} };"),
      "srca/x.ts": source("InA"),
      "srcb/x.ts": source("InB"),
    },
    [
      {
        name: "a local",
        edit: edit("const more = 1;\n  void more;\n  return { go() {} };"),
      },
      {
        name: "what each project answers otherwise",
        edit: edit(own),
        check: (store) =>
          assert.deepEqual(targets(store), ["srca/x.ts", "srcb/x.ts"]),
      },
      { name: "a local beside it", edit: edit(`void 1;\n  ${own}`) },
      {
        name: "and alike again",
        edit: edit("return { go() {} };"),
        check: (store) =>
          assert.deepEqual(targets(store), ["common/f.ts", "common/f.ts"]),
      },
      // The package's own name leads both to one file, then each to its own.
      { name: "its own name", edit: edit(own) },
      {
        name: "a name that leads to one source",
        edit: { "package.json": manifest("./srca/x.ts") },
        check: (store) =>
          assert.deepEqual(targets(store), ["srca/x.ts", "srca/x.ts"]),
      },
      {
        name: "and to an output of two again",
        edit: { "package.json": manifest("./out/x.js") },
        check: (store) =>
          assert.deepEqual(targets(store), ["srca/x.ts", "srcb/x.ts"]),
      },
      {
        name: "`paths` of one of them that lead the name",
        edit: {
          "p/tsconfig.json": options("../srca", { "root/x": ["../srcb/x.ts"] }),
        },
        check: (store) => {
          assert.deepEqual(targets(store), ["srcb/x.ts", "srcb/x.ts"]);
          assert.deepEqual(
            targets(store, "near", "near"),
            Array(2).fill("common/near.d.ts"),
          );
        },
      },
      {
        name: "a file that a name finds first",
        edit: { "common/near.ts": "export function near() {}\n" },
        check: (store) =>
          assert.deepEqual(
            targets(store, "near", "near"),
            Array(2).fill("common/near.ts"),
          ),
      },
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: edits inside JavaScript functions", async () => {
  // Each `/*n*/` is a place in a body; what an edit puts there and what else
  // the file says of it. sees.ts reads types alone, uses.js calls.
  const lib = `import { fail } from "./fail";
export class Tool {
  constructor() { /*11*/ this.size = 1; /*0*/ }
  run(flag) { const text = "one"; void text; /*1*/ }
}
export function Old() { this.name = ""; const self = this; /*2*/ }
Old.prototype.go = function () { void 0; /*3*/ };
export function named() { /*4*/ }
named.kept = 1;
export function count(first) { void first; /*5*/ }
export function make() { const made = { go() {} }; /*6*/ return made; }
export const stop = () => { void fail; /*7*/ };
export const give = () => { function given() { /*8*/ return 1; } return given; };
export function all() { const every = {}; every.one = 1; /*10*/ return every; }
export class Plain { run() { /*9*/ } }
`;
  const at = (place, text) => {
    assert.ok(lib.includes(`/*${place}*/`));
    return { "src/lib.js": lib.replace(`/*${place}*/`, text) };
  };
  const common = `const helper = () => 1;\nfunction init() { /*0*/ }\ninit();\nexports.first = helper;\n`;
  const inside = (text) => ({ "src/common.js": common.replace("/*0*/", text) });
  // The compiler reads its `module` under another name (rename.ts).
  const suite = `import { module } from "./suite.js";\nmodule("a");\nexport function check() { const list = [1]; /*0*/ return list; }\ncheck();\n`;
  const needs = (body) =>
    `var path = require("path");\nconst lib = {};\npath.join("a");\nfunction later() {\n  ${body}\n}\nlater();\n`;
  const checked = (text) => ({ "src/check.js": suite.replace("/*0*/", text) });
  const quiet = { scoped: true };
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/lib.js": lib,
      "src/common.js": common,
      "src/fail.ts": "export function fail(): never {\n  throw 0;\n}\n",
      // Asks for types alone, by names of its own: only the comparison of
      // what the checker tells of lib.js can bring it along.
      "src/sees.ts": `import type { all, count, give, make, named, Old, stop, Tool } from "./lib";
type If<T, U> = [T] extends [U] ? { yes(): void } : string;
type At<T, K> = K extends keyof T ? T[K] : undefined;
declare const late: If<At<Tool, "late">, number[]>, set: If<At<Tool, "late">, Set<number>>;
late.yes(); set.yes();
declare const old: If<At<Old, "late">, number[]>, own: If<At<Old, "own">, number[]>;
old.yes(); own.yes();
declare const extra: If<At<typeof named, "extra">, number[]>, made: If<At<ReturnType<typeof make>, "more">, () => void>;
extra.yes(); made.yes();
declare const many: number extends Parameters<typeof count>["length"] ? string : { yes(): void }, kind: If<import("./lib").Kind, number[]>;
kind.yes();
declare const end: If<ReturnType<typeof stop>, never>;
many.yes(); end.yes();
declare const given: If<ReturnType<ReturnType<typeof give>>, number>;
given.yes();
declare const every: If<ReturnType<typeof all>["one"], string>;
every.yes();
`,
      "src/uses.js":
        'const { first, second, third } = require("./common");\nfirst();\nsecond();\nthird();\n',
      "src/apart.ts": "export function apart() {}\napart();\n",
      "src/needs.js": needs(""),
      "src/suite.js": "export function module(name) { return name; }\n",
      "src/check.js": suite,
      "src/checked.js":
        'import { check } from "./check.js";\ncheck().push(1);\n',
      // Two files away: nothing but the comparison brings far.ts along.
      "src/holds.ts":
        'import { Plain } from "./lib";\nexport const late = new Plain().late;\n',
      "src/far.ts": 'import { late } from "./holds";\nlate.push(1);\n',
    },
    [
      {
        name: "beside a name of its own like the module system's",
        edit: checked("void 1;"),
        ...quiet,
      },
      { name: "a use of that name", edit: checked('module("b");') },
      {
        name: "another thing by that name",
        edit: checked("const module = {}; module.exports = list;"),
      },
      { name: "a local", edit: at(1, "const more = 1; void more;"), ...quiet },
      { name: "a call", edit: at(3, "named();"), ...quiet },
      { name: "a condition", edit: at(6, "if (made) void 1;"), ...quiet },
      { name: "in a function given out", edit: at(8, "void 1;"), ...quiet },
      { name: "beside an object", edit: at(10, "void every.one;"), ...quiet },
      { name: "a member of it", edit: at(10, 'every.one = "";') },
      { name: "what that gives", edit: at(8, 'if (named) return "";') },
      { name: "a comment", edit: at(6, "// note\n") },
      { name: "all undone again", edit: { "src/lib.js": lib } },
      ...[
        ["a module's variable given another value", "path = lib;"],
        ["and not", ""],
        ["one of that name in the function", "var path = lib;"],
        ["the module's again", ""],
      ].map(([name, body]) => ({
        name,
        edit: { "src/needs.js": needs(body) },
      })),
      {
        name: "a statement above a member",
        edit: at(11, "void 1;"),
        extracted: 1,
      },
      { name: "a member in a constructor", edit: at(0, "this.late = [1];") },
      { name: "of another type", edit: at(0, 'this.late = "";') },
      {
        name: "whose value alone says the type",
        edit: at(0, "const list = [1]; this.late = list;"),
      },
      {
        name: "and another",
        edit: at(0, "const list = new Set([1]); this.late = list;"),
      },
      { name: "a member in a method", edit: at(1, "this.late = [1];") },
      ...["other", "late"].map((key) => ({
        name: `a member by a constant that says ${key}`,
        edit: at(9, `const key = "${key}"; this[key] = [1];`),
      })),
      { name: "of a constructor function", edit: at(2, "this.late = [1];") },
      // The assignment stays: only the type of its value says it.
      ...[
        [2, "this.late = list;"],
        [4, "named.extra = list;"],
      ].flatMap(([place, assigned]) =>
        ["[1]", "new Set([1])", "[1]"].map((value) => ({
          name: `${assigned} where list is ${value}`,
          edit: at(place, `const list = ${value}; ${assigned}`),
          scoped: true,
        })),
      ),
      { name: "through another name", edit: at(2, "self.own = [1];") },
      { name: "of a function", edit: at(4, "named.extra = [1];") },
      { name: "by a key", edit: at(4, 'named["extra"] = [1];') },
      {
        name: "by a call",
        edit: at(4, 'Object.defineProperty(named, "set", { value: [1] });'),
      },
      { name: "a rest parameter", edit: at(5, "return arguments.length;") },
      { name: "`arguments` alone", edit: at(5, "void arguments;") },
      {
        name: "a named type in a comment",
        edit: at(5, "\n/** @typedef {number[]} Kind */\nvoid 0;"),
      },
      {
        name: "a member only a comment declares",
        edit: at(2, "\n/** @type {number[]} */\nthis.late;"),
      },
      {
        name: "of another type, by the comment",
        edit: at(2, "\n/** @type {string} */\nthis.late;"),
      },
      {
        name: "a type in a comment",
        edit: at(5, "\n/** @type {number} */\nlet x; return x;"),
      },
      { name: "what it gives", edit: at(6, "made.more = () => {};") },
      { name: "an end that is not reached", edit: at(7, "fail();") },
      { name: "all undone", edit: { "src/lib.js": lib } },
      { name: "a local in a CommonJS file", edit: inside("void 1;"), ...quiet },
      { name: "an export", edit: inside("exports.second = helper;") },
      {
        name: "a member of `module`",
        edit: inside("module.exports.second = helper;"),
      },
      {
        name: "all of them",
        edit: inside("module.exports = { second: helper };"),
      },
      {
        name: "by their names",
        edit: inside(
          "const second = helper, third = helper; module.exports = { second, third };",
        ),
      },
      { name: "and none", edit: inside("") },
    ],
    typescriptModule(),
  );
});

/** What a returned type holds that no member of it shows: `make` as it is,
 * the text the edit replaces and its new text, and what reads the type. */
const heldTypes = () => {
  const mapped = (as = "", mark = "") =>
    `export function make<T>(t: T) {\n  return t as unknown as { [K in keyof T${as}]${mark}: A };\n}\n`;
  const given = "type M = ReturnType<typeof make<{ x: 1 }>>;\n";
  const one = "type M = ReturnType<typeof make>;\n";
  const pick =
    'declare function pick(x: "dark" | "light"): A;\ndeclare function pick(x: string): B;\n';
  const setter = (type) =>
    `export function make() {\n  return {\n    get on(): ${type("unknown")} { return undefined; },\n    set on(v: ${type("(e: A) => void")}) { void v; },\n  };\n}\n`;
  return {
    "a mapped type's value": [
      mapped(),
      "]: A",
      "]: B",
      `${given}export const use = (m: M) => m.x.go();\n`,
    ],
    "by a call": [
      mapped(),
      "]: A",
      "]: B",
      "export const m = make({ x: 1 });\nm.x.go();\nexport type M = typeof m;\nexport const use = (m: M) => m.x.go();\n",
    ],
    "of a returned function": [
      "export function make() {\n  return <T,>(t: T) => t as unknown as { [K in keyof T]: A };\n}\n",
      "]: A",
      "]: B",
      `${one}export const use = (m: M) => m({ x: 1 }).x.go();\n`,
    ],
    "made in another file": [
      'import { hold } from "../h";\nexport function make<T>(t: T) {\n  return hold(t, new A());\n}\n',
      "new A()",
      "new B()",
      `${given}export const use = (m: M) => m.x.go();\n`,
    ],
    "its names": [
      mapped(" as `a${K & string}`"),
      "`a$",
      "`b$",
      `${given}export const use = (m: M) => m.ax.go();\n`,
    ],
    "its mark": [
      mapped(),
      "]: A",
      "]?: A",
      `${given}declare const u: undefined extends M["x"] ? A : B;\nu.go();\n`,
    ],
    "a const type parameter": [
      "export function make() {\n  return { id<T>(x: T) { return x; } };\n}\n",
      "<T>",
      "<const T>",
      `${pick}${one}export const use = (m: M) => pick(m.id({ mode: "dark" }).mode).go();\n`,
    ],
    "a readonly member": [
      "declare const raw: any;\nexport function make() {\n  return raw as { item: number };\n}\n",
      "{ item",
      "{ readonly item",
      `${one}type Same<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;\ndeclare const w: Same<M, { item: number }> extends true ? A : B;\nw.go();\n`,
    ],
    "what a setter takes": [
      setter((type) => type),
      "e: A",
      "e: B",
      `${one}export const use = (m: M) => { m.on = (e) => e.go(); };\n`,
    ],
    "a constraint as written": [
      "export function make<T>(t: T) {\n  void t;\n  return <K extends keyof T>(k: K) => k;\n}\n",
      "K extends keyof T",
      "K extends string | number | symbol",
      'type M = ReturnType<typeof make<{ dark: 1 }>>;\ndeclare const p: ReturnType<M> extends "dark" ? A : B;\np.go();\n',
    ],
    "by another parameter": [
      "export function make<T, U>(t: T, u: U) {\n  void [t, u];\n  return <K extends T>(k: K) => k;\n}\n",
      "K extends T",
      "K extends U",
      "type M = ReturnType<typeof make<A, B>>;\nexport const use = (k: ReturnType<M>) => k.go();\n",
    ],
  };
};

test("TypeScript re-index equals cold: what a type holds that no member shows", async () => {
  const kinds = 'import { A, B } from "../h";\nvoid [A, B];\n';
  const files = {
    "tsconfig.json": tsconfig(),
    "src/h.ts":
      "export class A { go() {} }\nexport class B { go() {} }\nexport function hold<T, V>(t: T, v: V) {\n  void v;\n  return t as unknown as { [K in keyof T]: V };\n}\n",
  };
  const steps = Object.entries(heldTypes()).map(
    ([name, [make, from, to, reader]], at) => {
      const text = kinds + make;
      assert.ok(text.includes(from), name);
      files[`src/${at}/f.ts`] = text;
      files[`src/${at}/g.ts`] =
        `import { make } from "./f";\n${kinds}void make;\n${reader}`;
      return {
        name,
        edit: { [`src/${at}/f.ts`]: kinds + make.replace(from, to) },
        scoped: true,
      };
    },
  );
  await equalAfterEdits(files, steps, typescriptModule());
});

test("TypeScript re-index equals cold: types that print alike and are not", async () => {
  const api = (body) =>
    `import { copy, ref, type Api, type Web } from "./h";\nexport function useThing(api: Api, web: Web) {\n  ${body}\n}\n`;
  const mode = (body) =>
    `export function mode() {\n  ${body}\n}\nexport function parsed(x: string) {\n  void x;\n  return 1;\n}\n`;
  const read = (body) =>
    `import * as lib from "not-installed";\nvoid lib;\nexport function read(x: string) {\n  ${body}\n}\n`;
  const all = (value) =>
    `return { value: ${value}, list: [${value}], later: () => ${value} };`;
  const made = (text, a) =>
    `import type { Gone } from "gone";\ndeclare const gone: () => Gone;\ndeclare function store<S, G extends Record<string, (s: S) => unknown>>(o: { state: () => S; getters: G }): { got: { [K in keyof G]: ReturnType<G[K]> } };\nexport function made() {\n  const text = "${text}";\n  void text;\n  return store({ state: () => ({ a: ${a} }), getters: { one: (s) => s.a } });\n}\nexport function away() {\n  void "${text}";\n  return { gone: gone() };\n}\n`;
  const step = (name, edit) => ({ name, edit, scoped: true });
  // Every level of these holds a larger type than the one above it.
  const grows = {
    list: (body) =>
      `type Deep<T> = T extends (infer U)[] ? readonly Deep<U>[] : T extends object ? { readonly [K in keyof T]: Deep<T[K]> } : T;\nexport interface List<T> { first: T; readonly pairs: List<[T, T]> }\ndeclare function list<T>(one: T): List<T>;\ndeclare function freeze<T>(value: T): Deep<T>;\nexport function make() {\n  ${body}return freeze({ all: list("a") });\n}\n`,
    stream: (body) =>
      `export interface Stream<T> { on(value: T): void; pairwise(): Stream<[T, T]> }\ntype Remote<T> = { [K in keyof T]: T[K] extends (...given: infer A) => infer R ? (...given: A) => Promise<Remote<R>> : Remote<T[K]> };\ndeclare function stream<T>(one: T): Stream<T>;\ndeclare function wrap<T>(value: T): Remote<T>;\nexport function open() {\n  ${body}return wrap({ all: stream("a") });\n}\n`,
  };
  const { surfaceSteps, surfaceInstantiations } = statistics;
  let spent;
  const counted = () => {
    spent = [
      statistics.surfaceSteps - surfaceSteps,
      statistics.surfaceInstantiations - surfaceInstantiations,
    ];
  };
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/list.ts": grows.list(""),
      "src/stream.ts": grows.stream(""),
      "src/h.ts":
        "export type Api = { a: { open(): void } };\nexport type Web = { b: { open(): void } };\nexport function ref<T>(value: T) {\n  return { value };\n}\ntype Copy<T> = { [K in keyof T]: T[K] };\nexport function copy<T>(value: T): Copy<{ value: T }> {\n  return { value };\n}\n",
      "src/f.ts": api("void web;\n  return ref(api.a);"),
      "src/g.ts":
        'import type { useThing } from "./f";\ntype Thing = ReturnType<typeof useThing>;\ndeclare const thing: Thing;\nthing.value.open();\n',
      "src/mode.ts": mode('return Math.random() ? "dark" : "light";'),
      "src/pick.ts":
        'import { mode } from "./mode";\ndeclare const box: { one: { one(): void }; two: { two(): void } };\nfunction pick(x: "dark" | "light"): { go(): void };\nfunction pick(x: string): { go(y?: number): void };\nfunction pick(x: string) {\n  void x;\n  return { go() {} };\n}\nlet m = mode();\nconst o = { mode: mode() };\npick(m).go();\npick(o.mode).go();\nvoid box;\n',
      "src/read.ts": read("return lib.parse(x);"),
      // The getters' argument is inferred from the state, when asked for;
      // the package `gone` is not installed.
      "src/made.ts": made("one", "1"),
      "src/makes.ts":
        'import { made } from "./made";\nmade().got.one.toFixed();\n',
      "src/reads.ts":
        'import { read } from "./read";\nconst got = read("");\ngot.value.go();\ngot.list[0].go();\ngot.later().go();\ngot.go();\n',
    },
    [
      {
        name: "beside a type that grows without an end",
        edit: { "src/list.ts": grows.list("void 1;\n  ") },
      },
      {
        name: "and beside one that grows by what its functions give",
        edit: { "src/stream.ts": grows.stream("void 1;\n  ") },
        check: counted,
      },
      step("another argument of a function elsewhere", {
        "src/f.ts": api("void api;\n  return ref(web.b);"),
      }),
      step("in a mapped type", {
        "src/f.ts": api("void web;\n  return copy(api.a);"),
      }),
      step("and its other argument", {
        "src/f.ts": api("void api;\n  return copy(web.b);"),
      }),
      step("literals that no longer widen", {
        "src/mode.ts": mode(
          'return Math.random() ? ("dark" as const) : ("light" as const);',
        ),
      }),
      step("and do", {
        "src/mode.ts": mode('return Math.random() ? "dark" : "light";'),
      }),
      step("any in place of a type with an error", {
        "src/read.ts": read("return JSON.parse(x);"),
      }),
      step("the same inside other types", {
        "src/read.ts": read(all("lib.parse(x)")),
      }),
      step("and any there", { "src/read.ts": read(all("JSON.parse(x)")) }),
      {
        ...step("beside types inferred late and of a missing package", {
          "src/made.ts": made("two", "1"),
        }),
        // Neither makes.ts nor pick.ts, whose lookups read other files.
        extracted: 1,
      },
      step("and in what they are inferred from", {
        "src/made.ts": made("two", '"1"'),
      }),
    ],
    typescriptModule(),
  );
  assert.ok(spent[0] < 20_000 && spent[1] < 20_000, spent.join());
});

// The checker of a full index was asked more before than the one of an edit.
test("TypeScript re-index equals cold: types that cost much, with an answer and without", async () => {
  const { givesUp } = endlessTesting;
  endlessTesting.givesUp = 1;
  const box =
    'import { One, take } from "./one";\ninterface Box<T> {\n  get(): T;\n}\ndeclare function box<T>(x: T): Box<T>;\n';
  const calls = [1, 2, 3]
    .map((n) => `box({ n${n}: new One() }).get().n${n}.run();\n`)
    .join("");
  const endless = (n) =>
    `type E${n}<T> = T extends object ? E${n}<{ in: T }> : never;\ndeclare function e${n}<T>(x: T): E${n}<T>;\ne${n}({ in: 1 }).more.run();\n`;
  const body = (text) =>
    `export class One {\n  run() {\n    ${text}\n  }\n}\nexport function take(x) {\n  x.run();\n}\n`;
  try {
    await equalAfterEdits(
      {
        "tsconfig.json": tsconfig(),
        "src/one.ts": body(""),
        "src/dear.ts": `${box}${calls}take(new One());\n`,
        "src/same.ts": `${box}${calls}`,
      },
      [
        {
          name: "a line in what they call",
          edit: { "src/one.ts": body("void 0;") },
          scoped: true,
        },
        {
          name: "a call more",
          edit: { "src/dear.ts": `${box}${calls}${calls}take(new One());\n` },
        },
        {
          name: "one without an answer",
          edit: {
            "src/dear.ts": `${box}${endless(1)}${calls}take(new One());\n`,
          },
        },
        {
          name: "beside it",
          edit: { "src/one.ts": body("void 1;") },
          scoped: false,
          check: (store) => {
            const { data, links } = graphStore.getFile(
              store,
              "src/dear.ts",
            ).result;
            assert.equal(data.compilerLimit, true);
            assert.ok(
              links.every((link) => link.data.reason !== "compiler-limit"),
            );
          },
        },
        {
          name: "three",
          edit: {
            "src/dear.ts": `${box}${endless(1)}${endless(2)}${endless(3)}${calls}take(new One());\n`,
          },
        },
        {
          name: "and none again",
          edit: { "src/dear.ts": `${box}${calls}take(new One());\n` },
        },
      ],
      typescriptModule(),
    );
  } finally {
    endlessTesting.givesUp = givesUp;
  }
});
