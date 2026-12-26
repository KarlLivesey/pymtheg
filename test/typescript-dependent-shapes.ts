// SPDX-License-Identifier: MIT
// One small folder for each way a file can come to depend on what another
// declares: by a type's shape, by what is inferred, or without an import. In
// each, an edit of one file changes what another's call leads to
// (graph-typescript-reindex.test.mjs).

export interface DependentShape {
  name: string;
  /** Beside `ab.ts`, `t.ts` and `make.ts` below; an empty one is left out. */
  files: Record<string, string>;
  /** Folders linked elsewhere in the shape's: where, and to what. */
  links?: Record<string, string>;
  /** The edited file: `t.ts` unless given. */
  file?: string;
  from: string;
  to: string;
}
const COMMON: Record<string, string> = {
  "ab.ts":
    "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
  "t.ts":
    'import type { A, B } from "./ab";\nexport interface T { foo: A; other: number }\nexport interface Keep { b: B }\n',
  "make.ts":
    'import type { T } from "./t";\nexport declare function make(): T;\n',
};
const AT_THE_ROOT: Record<string, string> = {
  "package.json":
    '{"name":"shapes","private":true,"type":"module","workspaces":["*/pkg"]}',
  "jsx.d.ts":
    "declare namespace JSX { interface Element {} interface ElementChildrenAttribute { children: {} } interface IntrinsicElements { div: any } }",
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "es2022",
      module: "esnext",
      moduleResolution: "bundler",
      customConditions: ["dev"],
      strict: true,
      jsx: "preserve",
      allowJs: true,
      noEmit: true,
      types: [],
    },
    exclude: ["*/lib", "*/test", "*/out"],
  }),
};

const SHAPES: DependentShape[] = [
  {
    name: "overload by a member, renamed",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport declare function pick(x: { foo: A }): A;\nexport declare function pick(x: object): B;\n',
      "use.ts":
        'import { make } from "./make";\nimport { pick } from "./lib";\nexport const r = () => pick(make()).go();\n',
    },
    from: "foo: A;",
    to: "foo2: A;",
  },
  {
    name: "overload by a named type",
    files: {
      "shape.ts":
        'import { A, B } from "./ab";\nexport interface HasFoo { foo: A }\n',
      "lib.ts":
        'import { A, B } from "./ab";\nimport type { HasFoo } from "./shape";\nexport declare function pick(x: HasFoo): A;\nexport declare function pick(x: object): B;\n',
      "use.ts":
        'import { make } from "./make";\nimport { pick } from "./lib";\nexport const r = () => pick(make()).go();\n',
    },
    from: "foo: A;",
    to: "foo2: A;",
  },
  {
    name: "conditional type",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport type C<X> = X extends { foo: unknown } ? A : B;\nexport declare function of<X>(x: X): C<X>;\n',
      "use.ts":
        'import { make } from "./make";\nimport { of } from "./lib";\nexport const r = () => of(make()).go();\n',
    },
    from: "foo: A;",
    to: "foo2: A;",
  },
  {
    name: "keyof in a condition",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport type C<X> = "foo" extends keyof X ? A : B;\nexport declare function of<X>(x: X): C<X>;\n',
      "use.ts":
        'import { make } from "./make";\nimport { of } from "./lib";\nexport const r = () => of(make()).go();\n',
    },
    from: "foo: A;",
    to: "foo2: A;",
  },
  {
    name: "condition on every member",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport type Vals<X> = X[keyof X];\nexport declare function val<X>(x: X): Vals<X>;\n',
      "t.ts":
        'import type { A, B } from "./ab";\nexport interface T { foo: A }\nexport interface Keep { b: B }\n',
      "use.ts":
        'import { make } from "./make";\nimport { val } from "./lib";\nexport const r = () => val(make()).go();\n',
    },
    from: "foo: A }",
    to: "foo: B }",
  },
  {
    name: "mapped with new names",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport type G<X> = { [K in keyof X as `get${Capitalize<string & K>}`]: () => X[K] };\nexport declare function getters<X>(x: X): G<X>;\n',
      "use.ts":
        'import { make } from "./make";\nimport { getters } from "./lib";\nexport const r = () => getters(make()).getFoo().go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "mapped with new names, renamed",
    files: {
      "lib.ts":
        'import { A, B } from "./ab";\nexport type G<X> = { [K in keyof X as `get${Capitalize<string & K>}`]: () => X[K] };\nexport declare function getters<X>(x: X): G<X>;\n',
      "use.ts":
        'import { make } from "./make";\nimport { getters } from "./lib";\nexport const r = () => getters(make()).getFoo().go();\n',
    },
    from: "foo: A;",
    to: "foo2: A;",
  },
  {
    name: "generic inferred from a member",
    files: {
      "lib.ts": "export declare function unwrap<V>(x: { foo: V }): V;\n",
      "use.ts":
        'import { make } from "./make";\nimport { unwrap } from "./lib";\nexport const r = () => unwrap(make()).go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "spread passed on by another file",
    files: {
      "mid.ts":
        'import { make } from "./make";\nexport const both = { ...make() };\n',
      "lib.ts": "export declare function unwrap<V>(x: { foo: V }): V;\n",
      "use.ts":
        'import { both } from "./mid";\nimport { unwrap } from "./lib";\nexport const r = () => unwrap(both).go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "destructured",
    files: {
      "use.ts":
        'import { make } from "./make";\nconst { foo } = make();\nexport const r = () => foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "the same, two files away",
    files: {
      "mid.ts":
        'import { make } from "./make";\nexport const first = () => make().foo;\n',
      "mid2.ts":
        'import { first } from "./mid";\nexport const second = () => first();\n',
      "use.ts":
        'import { second } from "./mid2";\nexport const r = () => second().go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "member of a base class instead",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport class Base { foo() { return new A(); } }\nexport class T extends Base { override foo() { return new A(); } }\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => make().foo().go();\n',
    },
    from: " override foo() { return new A(); }",
    to: "",
  },
  {
    name: "discriminated union",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface P { kind: "p"; v: A }\nexport interface Q { kind: "q"; v: B }\nexport type T = P | Q;\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => { const u = make(); if (u.kind === "p") return u.v.go(); return 0; };\n',
    },
    from: 'P { kind: "p"',
    to: 'P { kind: "z"',
  },
  {
    name: "index signature",
    files: {
      "t.ts": 'import { A, B } from "./ab";\nexport type T = { foo: A };\n',
      "lib.ts":
        'import { A, B } from "./ab";\nexport declare function pick(x: { [k: string]: A }): A;\nexport declare function pick(x: object): B;\n',
      "use.ts":
        'import { make } from "./make";\nimport { pick } from "./lib";\nexport const r = () => pick(make()).go();\n',
    },
    from: "foo: A }",
    to: "foo: number }",
  },
  {
    name: "Object.values",
    files: {
      "t.ts": 'import { A, B } from "./ab";\nexport type T = { foo: A };\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => Object.values(make())[0]!.go();\n',
    },
    from: "foo: A }",
    to: "foo: B }",
  },
  {
    name: "key held elsewhere",
    files: {
      "key.ts": 'export const KEY = "foo";\n',
      "use.ts":
        'import { make } from "./make";\nimport { KEY } from "./key";\nexport const r = () => make()[KEY].go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "own keyof in a body",
    files: {
      "t.ts": 'import { A, B } from "./ab";\nexport interface T { foo: A }\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = (k: keyof ReturnType<typeof make>) => make()[k].go();\n',
    },
    from: "foo: A }",
    to: "foo: B }",
  },
  {
    name: "needed member added, type is the parameter",
    files: {
      "lit.ts":
        'import { A, B } from "./ab";\nexport const lit = { foo: new A(), other: 1 };\n',
      "lib.ts":
        'import { A, B } from "./ab";\nimport type { T } from "./t";\nexport declare function over(x: T): A;\nexport declare function over(x: object): B;\n',
      "use.ts":
        'import { lit } from "./lit";\nimport { over } from "./lib";\nexport const r = () => over(lit).go();\n',
    },
    from: "foo: A;",
    to: "foo: A; more: string;",
  },
  {
    name: "needed member gone, type is the parameter",
    files: {
      "lit.ts": "export const lit = { other: 1 };\n",
      "lib.ts":
        'import { A, B } from "./ab";\nimport type { T } from "./t";\nexport declare function over(x: T): A;\nexport declare function over(x: object): B;\n',
      "use.ts":
        'import { lit } from "./lit";\nimport { over } from "./lib";\nexport const r = () => over(lit).go();\n',
    },
    from: "foo: A;",
    to: "",
  },
  {
    name: "condition on the type itself",
    files: {
      "lit.ts": "export const lit = { other: 1 };\n",
      "lib.ts":
        'import { A, B } from "./ab";\nimport type { T } from "./t";\nexport type C<X> = X extends T ? A : B;\nexport declare function of<X>(x: X): C<X>;\n',
      "use.ts":
        'import { lit } from "./lit";\nimport { of } from "./lib";\nexport const r = () => of(lit).go();\n',
    },
    from: "foo: A;",
    to: "",
  },
  {
    name: "type predicate",
    files: {
      "lit.ts":
        'import { A, B } from "./ab";\nexport interface N { other: number; go(): string }\nexport interface F { foo: A; other: number; v: B; go(): B }\nexport declare const lit: N | F;\n',
      "lib.ts":
        'import type { T } from "./t";\nexport declare function isT(x: unknown): x is T;\n',
      "use.ts":
        'import { lit } from "./lit";\nimport { isT } from "./lib";\nexport const r = () => isT(lit) ? lit.go() : 0;\n',
    },
    from: "foo: A;",
    to: "",
  },
  {
    name: "context of a callback",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { on(x: A): void }\n',
      "lib.ts":
        'import type { T } from "./t";\nexport declare function run(o: T): void;\n',
      "use.ts": 'import { run } from "./lib";\nrun({ on(x) { x.go(); } });\n',
    },
    from: "x: A",
    to: "x: B",
  },
  {
    name: "callback by place",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { on: (x: A) => void }\n',
      "lib.ts":
        'import type { T } from "./t";\nexport declare function run(o: T["on"]): void;\n',
      "use.ts": 'import { run } from "./lib";\nrun((x) => { x.go(); });\n',
    },
    from: "x: A",
    to: "x: B",
  },
  {
    name: "call signature",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { (): A; other: number }\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => make()().go();\n',
    },
    from: "(): A",
    to: "(): B",
  },
  {
    name: "generic interface handed through",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T<X = A> { foo: X }\n',
      "mid.ts":
        'import { make } from "./make";\nexport const box = { inner: make() };\n',
      "use.ts":
        'import { box } from "./mid";\nconst x = box.inner;\nexport const r = () => x.foo.go();\n',
    },
    from: "X = A",
    to: "X = B",
  },
  {
    name: "iterated",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { [Symbol.iterator](): Iterator<A> }\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => { for (const x of make()) x.go(); };\n',
    },
    from: "Iterator<A>",
    to: "Iterator<B>",
  },
  {
    name: "awaited",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { then(f: (x: A) => void): void }\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = async () => (await make()).go();\n',
    },
    from: "x: A",
    to: "x: B",
  },
  {
    name: "JSX props by context",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport interface T { on: (x: A) => void }\n',
      "lib.tsx":
        'import type { T } from "./t";\nexport declare function Button(p: T): any;\n',
      "use.tsx":
        'import { Button } from "./lib";\nexport const r = () => <Button on={(x) => x.go()} />;\n',
    },
    from: "x: A",
    to: "x: B",
  },
  {
    name: "symbol of a decorator free class, inherited two up",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport class T { foo = new A(); }\n',
      "sub.ts": 'import { T } from "./t";\nexport class Sub extends T { }\n',
      "mid.ts":
        'import { Sub } from "./sub";\nexport class More extends Sub { it() { return this.foo; } }\n',
      "use.ts":
        'import { More } from "./mid";\nexport const r = () => new More().it().go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "augments another module",
    files: {
      "box.ts":
        "export interface Box { n: number }\nexport declare function box(): Box;\n",
      "mid.ts":
        'import type { T } from "./t";\ndeclare module "./box" { interface Box { it: T } }\nexport {};\n',
      "use.ts":
        'import { box } from "./box";\nexport const r = () => box().it.foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "augments another module, value read by a third",
    files: {
      "box.ts":
        "export interface Box { n: number }\nexport declare function box(): Box;\n",
      "mid.ts":
        'import type { T } from "./t";\ndeclare module "./box" { interface Box { it: T } }\nexport {};\n',
      "third.ts":
        'import { box } from "./box";\nexport const got = () => box().it.foo;\n',
      "use.ts":
        'import { got } from "./third";\nexport const r = () => got().go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "declares a global",
    files: {
      "mid.ts":
        'import type { T } from "./t";\ndeclare global { interface Win43 { it: T } var win43: Win43; }\nexport {};\n',
      "use.ts": "export const r = () => win43.it.foo.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a script's global",
    files: {
      "glob.d.ts": 'declare var gw44: import("./t").T;\n',
      "use.ts": "export const r = () => gw44.foo.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a type in JSDoc",
    files: {
      "mid.js":
        '/** @type {import("./t").T} */\nexport const x = /** @type {any} */ (null);\n',
      "use.ts":
        'import { x } from "./mid.js";\nexport const r = () => x.foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a JSDoc typedef",
    files: {
      "mid.js":
        '/** @typedef {import("./t").T} Mine */\n/** @returns {Mine} */\nexport function x() { return /** @type {any} */ (null); }\n',
      "use.ts":
        'import { x } from "./mid.js";\nexport const r = () => x().foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "import equals",
    files: {
      "mid.ts": 'import t = require("./t");\nexport declare const x: t.T;\n',
      "use.ts":
        'import { x } from "./mid";\nexport const r = () => x.foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "default passed on under a name",
    files: {
      "mid.ts": 'import { make } from "./make";\nexport default make().foo;\n',
      "mid2.ts": 'export { default as it } from "./mid";\n',
      "use.ts":
        'import { it } from "./mid2";\nexport const r = () => it.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a namespace of a module passed on",
    files: {
      "mid.ts": 'export * as ns from "./make";\n',
      "use.ts":
        'import { ns } from "./mid";\nexport const r = () => ns.make().foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "typeof import in a type",
    files: {
      "mid.ts": 'export declare const m: typeof import("./make");\n',
      "use.ts":
        'import { m } from "./mid";\nexport const r = () => m.make().foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "awaited import()",
    files: {
      "use.ts":
        'export const r = async () => (await import("./make")).make().foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a namespace in the file",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport namespace N { export interface T { foo: A } }\n',
      "make.ts":
        'import { N } from "./t";\nexport declare function make(): N.T;\n',
      "use.ts":
        'import { make } from "./make";\nexport const r = () => make().foo.go();\n',
    },
    from: "foo: A",
    to: "foo: B",
  },
  {
    name: "a function's inferred result",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\n',
      "make.ts": "",
      "mid.ts":
        'import { give } from "./t";\nexport class Holder { held = give(); }\n',
      "use.ts":
        'import { Holder } from "./mid";\nexport const r = () => new Holder().held.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a mixin's base",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const Base = class { foo = new A(); };\n',
      "make.ts": "",
      "mid.ts":
        'import { Base } from "./t";\nexport class More extends Base { }\n',
      "use.ts":
        'import { More } from "./mid";\nexport const r = () => new More().foo.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a function with members put on it",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport function f() { return 1; }\nf.it = new A();\n',
      "make.ts": "",
      "use.ts": 'import { f } from "./t";\nexport const r = () => f.it.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "exports of a JavaScript file",
    files: {
      "t.js":
        'const { A, B } = require("./ab");\nmodule.exports = { give: () => new A() };\n',
      "t.ts": "",
      "make.ts": "",
      "ab.js":
        "exports.A = class { go() { return 1; } };\nexports.B = class { go() { return 2; } };\n",
      "ab.ts": "",
      "use.js":
        'const { give } = require("./t.js");\nexports.r = () => give().go();\n',
    },
    file: "t.js",
    from: "new A()",
    to: "new B()",
  },
  {
    name: "name of a member changed at its source",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const key = "foo" as const;\n',
      "make.ts": "",
      "mid.ts":
        'import { A, B } from "./ab";\nimport { key } from "./t";\nexport class T { [key] = new A(); bar = new B(); }\n',
      "use.ts":
        'import { T } from "./mid";\nexport const r = (x: T) => x.foo.go();\n',
    },
    from: '"foo"',
    to: '"fob"',
  },
  {
    name: "asserted by a function",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport function sure(x: unknown): asserts x is A { }\n',
      "make.ts": "",
      "use.ts":
        'import { sure } from "./t";\nexport const r = (x: unknown) => { sure(x); return (x as any, x).go(); };\n',
    },
    from: "x is A",
    to: "x is B",
  },
  {
    name: "through a project reference",
    files: {
      "lib/ab.ts":
        "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
      "lib/t.ts":
        'import { A, B } from "./ab.js";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "lib/main.ts": 'export { give } from "./t.js";\n',
      "lib/tsconfig.json":
        '{"compilerOptions":{"composite":true,"rootDir":".","outDir":"../out","module":"nodenext","target":"es2022","types":[]},"include":["."]}',
      "test/use.ts":
        'import { give } from "../out/main.js";\nexport const r = () => give().go();\n',
      "test/tsconfig.json":
        '{"compilerOptions":{"module":"nodenext","target":"es2022","types":[],"noEmit":true},"include":["."],"references":[{"path":"../lib"}]}',
      "make.ts": "",
      "t.ts": "",
    },
    file: "lib/t.ts",
    from: "new A()",
    to: "new B()",
  },
  {
    name: "an unbuilt package linked under another name",
    files: {
      "pkg/package.json":
        '{"name":"shape-one","type":"module","exports":{".":{"dev":"./src/index.ts","default":"./dist/index.js"}}}',
      "pkg/src/ab.ts":
        "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
      "pkg/src/index.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "use.ts":
        'import { give } from "alias";\nexport const r = () => give().go();\n',
      "t.ts": "",
      "make.ts": "",
    },
    links: { "node_modules/alias": "../pkg" },
    file: "pkg/src/index.ts",
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a file behind the entry of a package linked under another name",
    files: {
      "pkg/package.json":
        '{"name":"shape-two","type":"module","exports":{".":{"dev":"./src/index.ts","default":"./dist/index.js"}}}',
      "pkg/src/ab.ts":
        "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
      "pkg/src/give.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "pkg/src/index.ts": 'export * from "./give";\n',
      "use.ts":
        'import { give as made } from "alias";\nexport const r = () => made().go();\n',
      "t.ts": "",
      "make.ts": "",
    },
    links: { "node_modules/alias": "../pkg" },
    file: "pkg/src/give.ts",
    from: "new A()",
    to: "new B()",
  },
  {
    name: "the type of a value, in a parameter",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import type { give } from "./t";\nexport function run(on: (x: ReturnType<typeof give>) => void) {}\n',
      "use.ts":
        'import { run } from "./mid";\nexport const r = () => run((x) => x.go());\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a method that returns what another file gives",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import { give } from "./t";\nexport class Holder {\n  private last = give();\n  static of() { return new Holder(); }\n  held() { return this.last; }\n}\n',
      "use.ts":
        'import { Holder } from "./mid";\nexport const r = () => Holder.of().held().go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "an instance of a class that infers a member",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "holder.ts":
        'import { give } from "./t";\nexport class Holder { held = give(); }\n',
      "mid.ts":
        'import { Holder } from "./holder";\nexport const box = new Holder();\n',
      "use.ts":
        'import { box } from "./mid";\nexport const r = () => box.held.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a module held as a value",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import * as all from "./t";\nexport const held = all;\nexport const inside = { all };\n',
      "mid2.ts":
        'import { inside } from "./mid";\nexport const again = inside.all;\n',
      "use.ts":
        'import { again } from "./mid2";\nexport const r = () => again.give().go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a class made in a function",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import { give } from "./t";\nexport const mixed = () => class { held = give(); };\n',
      "mid2.ts":
        'import { mixed } from "./mid";\nexport const Made = mixed();\nexport const one = new Made();\n',
      "use.ts":
        'import { one } from "./mid2";\nexport const r = () => one.held.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a class made in a function, and extended",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import { give } from "./t";\nexport function mixed() { return class Inner { held = give(); }; }\n',
      "mid2.ts":
        'import { mixed } from "./mid";\nexport class More extends mixed() {}\n',
      "mid3.ts":
        'import { More } from "./mid2";\nexport const one = new More();\n',
      "use.ts":
        'import { one } from "./mid3";\nexport const r = () => one.held.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "a class made in a function with a body",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport const give = () => new A();\nexport const keep = () => new B();\n',
      "make.ts": "",
      "mid.ts":
        'import { give } from "./t";\nexport function made() {\n  class Inner { held = give(); }\n  return new Inner();\n}\n',
      "mid2.ts":
        'import { made } from "./mid";\nexport const one = { it: made() };\n',
      "use.ts":
        'import { one } from "./mid2";\nexport const r = () => one.it.held.go();\n',
    },
    from: "new A()",
    to: "new B()",
  },
  {
    name: "an export taken away",
    files: {
      "t.ts":
        'import { A } from "./ab";\nexport const give = () => new A();\nexport const keep = 1;\n',
      "make.ts": "",
      "use.ts":
        'import { give } from "./t";\nexport const r = () => give().go();\n',
    },
    from: "export const give",
    to: "const give",
  },
  {
    name: "const becomes let",
    files: {
      "ab.ts":
        "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
      "t.ts": 'export const kind = "a";\n',
      "make.ts": "",
      "lib.ts":
        'import { A, B } from "./ab";\nexport declare function pick(x: "a"): A;\nexport declare function pick(x: string): B;\n',
      "use.ts":
        'import { kind } from "./t";\nimport { pick } from "./lib";\nexport const r = () => pick(kind).go();\n',
    },
    from: "const",
    to: "let",
  },
  {
    name: "an import that leads elsewhere",
    files: {
      "cd.ts": "export class A { go() { return 3; } }\n",
      "t.ts": 'import { A } from "./ab";\nexport const give = () => new A();\n',
      "make.ts": "",
      "use.ts":
        'import { give } from "./t";\nexport const r = () => give().go();\n',
    },
    from: '"./ab"',
    to: '"./cd"',
  },
  {
    name: "an import of another name",
    files: {
      "t.ts":
        'import { A as X } from "./ab";\nexport const give = () => new X();\n',
      "make.ts": "",
      "use.ts":
        'import { give } from "./t";\nexport const r = () => give().go();\n',
    },
    from: "A as X",
    to: "B as X",
  },
  {
    name: "a statement that narrows",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\ndeclare const x: A | B;\nif (x instanceof A) throw 0;\nexport const held = x;\n',
      "make.ts": "",
      "use.ts":
        'import { held } from "./t";\nexport const r = () => held.go();\n',
    },
    from: "x instanceof A",
    to: "x instanceof B",
  },
  {
    name: "export equals",
    files: {
      "t.cts":
        'import ab = require("./ab.cjs");\nconst it = { give: () => new ab.A() };\nexport = it;\n',
      "ab.cts":
        "export class A { go() { return 1; } }\nexport class B { go() { return 2; } }\n",
      "ab.ts": "",
      "t.ts": "",
      "make.ts": "",
      "use.cts":
        'import t = require("./t.cjs");\nexport const r = () => t.give().go();\n',
    },
    file: "t.cts",
    from: "new ab.A()",
    to: "new ab.B()",
  },
  {
    name: "exports of JavaScript, passed on",
    files: {
      "ab.js":
        "exports.A = class { go() { return 1; } };\nexports.B = class { go() { return 2; } };\n",
      "ab.ts": "",
      "t.js":
        'const ab = require("./ab.js");\nfunction give() { return new ab.A(); }\nexports.give = give;\n',
      "t.ts": "",
      "make.ts": "",
      "mid.js": 'const { give } = require("./t.js");\nexports.got = give();\n',
      "use.js":
        'const { got } = require("./mid.js");\nexports.r = () => got.go();\n',
    },
    file: "t.js",
    from: "new ab.A()",
    to: "new ab.B()",
  },
  {
    name: "a JSDoc type changed",
    files: {
      "t.js":
        'import { A, B } from "./ab";\n/** @type {() => A} */\nexport const give = /** @type {any} */ (null);\n',
      "t.ts": "",
      "make.ts": "",
      "use.ts":
        'import { give } from "./t.js";\nexport const r = () => give().go();\n',
    },
    file: "t.js",
    from: "() => A",
    to: "() => B",
  },
  {
    name: "two modules passed on whole that come to agree",
    files: {
      "t.ts": 'import { A, B } from "./ab";\nexport const other = 1;\n',
      "make.ts": "",
      "b.ts":
        'import { A, B } from "./ab";\nexport const give = () => new B();\n',
      "main.ts": 'export * from "./t";\nexport * from "./b";\n',
      "use.ts":
        'import { give } from "./main";\nexport const r = () => give().go();\n',
    },
    from: "other = 1;",
    to: "other = 1;\nexport const give = () => new A();",
  },
  {
    name: "own exports named another way",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nconst a = () => new A();\nconst b = () => new B();\nexport { a as give, b as keep };\n',
      "make.ts": "",
      "use.ts":
        'import { give } from "./t";\nexport const r = () => give().go();\n',
    },
    from: "a as give, b as keep",
    to: "b as give, a as keep",
  },
  {
    name: "passed on from another file",
    files: {
      "t.ts": 'export { A as It } from "./ab";\n',
      "make.ts": "",
      "use.ts":
        'import { It } from "./t";\nexport const r = () => new It().go();\n',
    },
    from: "A as It",
    to: "B as It",
  },
  {
    name: "a member put on the browser's window",
    files: {
      "win.ts":
        'import type { T } from "./t";\ndeclare global { interface Window { ofShape: T } }\nexport {};\n',
      "use.ts": "export const r = () => window.ofShape.foo.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a window's member, had without writing Window",
    files: {
      "win2.ts":
        'import type { T } from "./t";\ndeclare global { interface Window { ofView: T } }\nexport {};\n',
      "use.ts":
        "export const r = () => document.defaultView!.ofView.foo.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a library type extended by a base",
    files: {
      "base.ts":
        'import type { T } from "./t";\nexport interface More { ofMore: T["foo"] }\n',
      "reg.ts":
        'import type { More } from "./base";\ndeclare global { interface RegExp extends More {} }\nexport {};\n',
      "use.ts": "export const r = () => /x/.ofMore.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a library type's member named by a constant",
    files: {
      "key.ts": 'export const KEY = "$_shape";\n',
      "win3.ts":
        'import type { T } from "./t";\nimport { KEY } from "./key";\ndeclare global { interface Window { [KEY]: T } }\nexport {};\n',
      "again.ts": 'export { KEY as Again } from "./key";\n',
      "mid.ts":
        'import { Again as K } from "./again";\nexport const held = () => window[K];\n',
      "use.ts":
        'import { held } from "./mid";\nexport const r = () => held().foo.go();\n',
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a member that await asks for",
    files: {
      "wait.ts":
        'import type { T } from "./t";\ndeclare global { interface WeakRefConstructor { then(on: (x: T["foo"]) => void): void } }\nexport {};\n',
      "use.ts": "export const r = async () => (await WeakRef).go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "two that add to one library type",
    files: {
      "two.ts":
        'declare global { interface Navigator { ofOne: import("./t").T; plain: 1 } }\nexport {};\n',
      "three.ts":
        'declare global { interface Navigator { ofTwo: import("./t").T } }\nexport {};\n',
      "use.ts":
        "export const r = () => [navigator.ofOne.foo.go(), navigator.ofTwo.foo.go()];\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "a type the compiler looks up",
    files: {
      "arr.ts":
        'import type { T } from "./t";\ndeclare global { interface Array<T> { it77: import("./t").T } }\nexport {};\n',
      "use.ts": "export const r = () => [1].it77.foo.go();\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "the type of a JSX element",
    files: {
      "jsx78.ts":
        'import type { T } from "./t";\ndeclare global { namespace JSX { interface IntrinsicElements { box78: { on: (x: T["foo"]) => void } } } }\nexport {};\n',
      "use.tsx": "export const r = () => <box78 on={(x) => x.go()} />;\n",
    },
    from: "foo: A;",
    to: "foo: B;",
  },
  {
    name: "an enum's member",
    files: {
      "t.ts": "export enum K { a = 1, b = 2 }\n",
      "make.ts": "",
      "lib.ts":
        'import { A, B } from "./ab";\nimport { K } from "./t";\nexport declare function pick(x: K.a): A;\nexport declare function pick(x: number): B;\n',
      "use.ts":
        'import { K } from "./t";\nimport { pick } from "./lib";\nexport const r = () => pick(K.a).go();\n',
    },
    from: "a = 1, b = 2",
    to: "c = 1, a2 = 2",
  },
  {
    name: "a method's written result",
    files: {
      "t.ts":
        'import { A, B } from "./ab";\nexport class T { static of(): T { return new T(); } foo(): A { return new A(); } }\n',
      "make.ts": "",
      "use.ts":
        'import { T } from "./t";\nexport const r = () => T.of().foo().go();\n',
    },
    from: "foo(): A { return new A(); }",
    to: "foo(): B { return new B(); }",
  },
];

/** All shapes as one tree, a folder each, and each one's edit. */
export function shapesTree() {
  const files = { ...AT_THE_ROOT };
  const links: Record<string, string> = {};
  const edits = SHAPES.map((shape, at) => {
    const folder = `s${at + 1}/`;
    const own = { ...COMMON, ...shape.files };
    for (const [path, text] of Object.entries(own))
      if (text) files[folder + path] = text;
    for (const [path, to] of Object.entries(shape.links ?? {}))
      links[folder + path] = to;
    const path = shape.file ?? "t.ts";
    const text = own[path]!.replace(shape.from, shape.to);
    return { name: shape.name, folder, path: folder + path, text };
  });
  return { files, links, edits };
}
