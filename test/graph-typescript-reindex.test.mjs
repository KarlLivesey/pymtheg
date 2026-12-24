// SPDX-License-Identifier: MIT
// A TypeScript re-index that extracts only the edited file must leave the
// store identical, row for row, to a cold index of the edited tree: edits to
// a declaration another file uses. Imports, exports and project layouts are
// in graph-typescript-reindex-modules.test.mjs; the harness is
// typescript-reindex-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphStore from "../dist/graph/store.js";
import { typescriptModule } from "../dist/graph/languages/typescript/index.js";
import { NODE_NAMES } from "../dist/graph/languages/typescript/extract-context.js";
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
    'import type { Box, Merge, X, Y } from "./merge";\ndeclare const named: Merge<X | Y>;\nnamed.open().close();\ndeclare const boxes: Merge<Box<X> | Box<Y>>;\nboxes.get().close();\ndeclare const written: X & Y;\nwritten.open().close();\ndeclare function pick<T>(a: T, b: T): T;\ndeclare const x: X, y: Y;\npick(y, x).close();\n';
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
        "export interface X {\n  open(): X;\n  close(): void;\n}\nexport interface Y {\n  open(): Y;\n  close(): void;\n}\nexport interface Box<T> {\n  get(): T;\n}\nexport type Merge<U> = (U extends unknown ? (arg: U) => void : never) extends (arg: infer I) => void ? I : never;\n",
      "src/one.ts":
        'import { Box, Merge, Y } from "./merge";\nexport function one(y: Y, box: Merge<Box<Y>>): void {\n  y.close();\n  box.get().close();\n}\n',
      "src/z.ts": merged,
    },
    [
      {
        name: "a comment where merged types choose an overload",
        edit: { "src/z.ts": merged + "// edit\n" },
        scoped: true,
        check: (store) =>
          assert.deepEqual(
            graphStore
              .linksForFile(store, "src/z.ts")
              .filter(({ targetName }) => targetName.endsWith(".close"))
              .map(({ data }) => data.reason ?? data.targets.map((t) => t.key)),
            [
              // Which of two interfaces, or of two boxes, nobody wrote.
              "receiver-unverified",
              "receiver-unverified",
              // `X & Y` says its order, and one of two alike is kept.
              ["method:X.close"],
              ["method:X.close"],
            ],
          ),
      },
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
export const end = () => {\n  void 0;\n};\n`;
  const edit = (from, to) => {
    assert.ok(f.includes(from), from);
    return { "src/f.ts": f.replace(from, to) };
  };
  const late = (body, check = "true", made = "", sure = "") =>
    `import { fail } from "./fail";\nexport function named() {\n  void 0;\n}\nexport class Late {\n  kind;\n  constructor() {\n    ${made}\n  }\n  leave() {\n    ${body}\n  }\n}\nexport function leave() {\n  ${body}\n}\nexport const quit = () => {\n  ${body}\n};\nexport function isLate(value: unknown) {\n  void fail;\n  return ${check};\n}\nexport function sure(value: unknown): asserts value is Late {\n  ${sure}\n}\n`;
  // No module: what it declares is global.
  const script = (made) =>
    `class Wide {\n  go() {}\n}\nclass Wider {\n  go() {}\n}\nfunction makeWide() {\n  return ${made};\n}\n`;
  const old = (member, given) =>
    `function Old() {\n  this.name = "";\n  ${member}\n}\nfunction init() {\n  ${given}\n}\ninit();\nexports.Old = Old;\nexports.first = "";\n`;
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
      "src/apart.ts":
        "function made() {}\nconst tools = { run: made };\ntools.run();\n",
    },
    [
      {
        name: "a local in a method that gives nothing",
        edit: edit(
          "if (flag)",
          "const local = 1;\n    void local;\n    if (flag)",
        ),
        scoped: true,
        compared: false,
        // And apart.ts, which looks an object up and sees none of them: a
        // lookup can follow a value into any file, found or not.
        extracted: 5,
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
      { name: "and does not", edit: { "src/old.js": old("", "") } },
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: edits inside functions of a file that projects of one program share", async () => {
  // Alike but for where their output and source are, so one program, until a
  // file names the package itself: that leads each to its own source.
  const options = (rootDir) =>
    JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        types: [],
        lib: ["es2022"],
        outDir: "../out",
        rootDir,
      },
      include: [".", "../common"],
    });
  const common = (body) =>
    `export async function give() {\n  ${body}\n}\nexport function apart() {\n  void 0;\n}\n`;
  const use =
    'import { give } from "../common/f.js";\nconst made = await give();\nmade.go();\n';
  const source = (name) =>
    `export class ${name} {\n  go() {}\n}\nexport const make = () => new ${name}();\n`;
  const edit = (body) => ({ "common/f.ts": common(body) });
  const own = 'const { make } = await import("root/x");\n  return make();';
  const targets = (store) =>
    ["p/use.ts", "q/use.ts"].map(
      (file) =>
        graphStore
          .linksForFile(store, file)
          .find(({ targetName }) => targetName === "made.go").data.targets?.[0]
          .file,
    );
  await equalAfterEdits(
    {
      "package.json": JSON.stringify({
        name: "root",
        type: "module",
        exports: { "./x": "./out/x.js" },
      }),
      "p/tsconfig.json": options("../srca"),
      "q/tsconfig.json": options("../srcb"),
      "p/use.ts": use,
      "q/use.ts": use,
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
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: edits inside JavaScript functions", async () => {
  // Each `/*n*/` is a place in a body; what an edit puts there and what else
  // the file says of it. sees.ts reads types alone, uses.js calls.
  const lib = `import { fail } from "./fail";
export class Tool {
  constructor() { this.size = 1; /*0*/ }
  run(flag) { const text = "one"; void text; /*1*/ }
}
export function Old() { this.name = ""; const self = this; /*2*/ }
Old.prototype.go = function () { void 0; /*3*/ };
export function named() { /*4*/ }
named.kept = 1;
export function count(first) { void first; /*5*/ }
export function make() { const made = { go() {} }; /*6*/ return made; }
export const stop = () => { void fail; /*7*/ };
`;
  const at = (place, text) => {
    assert.ok(lib.includes(`/*${place}*/`));
    return { "src/lib.js": lib.replace(`/*${place}*/`, text) };
  };
  const common = `const helper = () => 1;\nfunction init() { /*0*/ }\ninit();\nexports.first = helper;\n`;
  const inside = (text) => ({ "src/common.js": common.replace("/*0*/", text) });
  const quiet = { scoped: true };
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/lib.js": lib,
      "src/common.js": common,
      "src/fail.ts": "export function fail(): never {\n  throw 0;\n}\n",
      // Asks for types alone, by names of its own: only the comparison of
      // what the checker tells of lib.js can bring it along.
      "src/sees.ts": `import type { count, make, named, Old, stop, Tool } from "./lib";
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
`,
      "src/uses.js":
        'const { first, second, third } = require("./common");\nfirst();\nsecond();\nthird();\n',
      "src/apart.ts": "export function apart() {}\napart();\n",
    },
    [
      { name: "a local", edit: at(1, "const more = 1; void more;"), ...quiet },
      { name: "a call", edit: at(3, "named();"), ...quiet },
      { name: "a condition", edit: at(6, "if (made) void 1;"), ...quiet },
      { name: "a comment", edit: at(6, "// note\n") },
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
        edit: at(5, "/** @typedef {number[]} Kind */ void 0;"),
      },
      {
        name: "a member only a comment declares",
        edit: at(2, "/** @type {number[]} */ this.late;"),
      },
      {
        name: "of another type, by the comment",
        edit: at(2, "/** @type {string} */ this.late;"),
      },
      { name: "a type in a comment", edit: at(5, "/** @type {number} */ let x; return x;") },
      { name: "what it gives", edit: at(6, "made.more = () => {};") },
      { name: "an end that is not reached", edit: at(7, "fail();") },
      { name: "all undone", edit: { "src/lib.js": lib } },
      { name: "a local in a CommonJS file", edit: inside("void 1;"), ...quiet },
      { name: "an export", edit: inside("exports.second = helper;") },
      { name: "a member of `module`", edit: inside("module.exports.second = helper;") },
      { name: "all of them", edit: inside("module.exports = { second: helper };") },
      {
        name: "by their names",
        edit: inside("const second = helper, third = helper; module.exports = { second, third };"),
      },
      { name: "and none", edit: inside("") },
    ],
    typescriptModule(),
  );
});
