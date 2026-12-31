// SPDX-License-Identifier: MIT
// A TypeScript re-index that extracts only the edited file must leave the
// store identical, row for row, to a cold index of the edited tree: edits
// that reach other files through imports, exports, workspace packages and
// project configurations. The harness is typescript-reindex-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as graphStore from "../dist/graph/store.js";
import { graphWork } from "../dist/graph/work.js";
import { languageRegistry } from "../dist/graph/index.js";
import {
  statistics,
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import { project } from "./graph-typescript-fixture.ts";
import {
  equalAfterEdits,
  shapeTest,
  tsconfig,
  TOUCH,
} from "./typescript-reindex-harness.ts";

/**
 * Each shape: the files, the edited file, and its visible edit. The edited
 * file ends with `touch` (TOUCH), so the body-only edit is the same for all.
 */
const SHAPES = [
  {
    name: "a re-export chain",
    file: "src/f.ts",
    files: {
      "src/f.ts": 'export function f(): string {\n  return "";\n}\n' + TOUCH,
      "src/m.ts": 'export * from "./f";\n',
      "src/g.ts": 'import { f } from "./m";\nf().toUpperCase();\n',
    },
    edit: "export function f(): number {\n  return 1;\n}\n" + TOUCH,
  },
  {
    name: "a module augmentation",
    file: "src/f.ts",
    scoped: false,
    files: {
      "src/base.ts":
        "export interface Box {\n  a(): void;\n}\nexport declare const box: Box;\n",
      "src/f.ts":
        'export {};\ndeclare module "./base" {\n  interface Box {\n    b(): void;\n  }\n}\n' +
        TOUCH,
      "src/g.ts": 'import { box } from "./base";\nbox.b();\n',
    },
    edit:
      'export {};\ndeclare module "./base" {\n  interface Box {\n    c(): void;\n  }\n}\n' +
      TOUCH,
  },
  {
    // g.ts sees f.ts only through the module aug.ts augments.
    name: "a type an augmentation of another module uses",
    file: "src/f.ts",
    files: {
      "src/base.ts":
        "export interface Box {\n  a(): void;\n}\nexport declare const box: Box;\n",
      "src/f.ts": "export interface Extra {\n  x(): void;\n}\n" + TOUCH,
      "src/aug.ts":
        'import type { Extra } from "./f";\ndeclare module "./base" {\n  interface Box {\n    extra: Extra;\n  }\n}\n',
      "src/g.ts": 'import { box } from "./base";\nbox.extra.x();\n',
    },
    edit: "export interface Extra {\n  y(): void;\n}\n" + TOUCH,
  },
  {
    name: "a default export",
    file: "src/f.ts",
    files: {
      // Both files walk receivers in one program; a comment is scoped.
      "src/f.ts":
        "const o = { b() {} };\no.b();\nexport default {\n  a() {},\n};\n" +
        TOUCH,
      "src/g.ts": 'import d from "./f";\nd.a();\n',
    },
    edit:
      "const o = { b() {} };\no.b();\nexport default {\n  a: 1,\n};\n" + TOUCH,
  },
  {
    name: "export *",
    file: "src/f.ts",
    // Extracted again: f.ts and the files that can see it, not other.ts.
    visibleExtracted: 3,
    files: {
      "src/f.ts": "export const one = 1;\n" + TOUCH,
      "src/m.ts": 'export * from "./f";\n',
      "src/g.ts": 'import { two } from "./m";\ntwo;\n',
      "src/other.ts": "export const other = 1;\nother.toFixed();\n",
    },
    edit: "export const one = 1;\nexport const two = 2;\n" + TOUCH,
  },
  {
    name: "a type-only import",
    file: "src/f.ts",
    // g.ts walks a receiver, but not into f.ts: a body edit is scoped.
    files: {
      "src/f.ts": "export interface T {\n  a(): void;\n}\n" + TOUCH,
      "src/g.ts":
        'import type { T } from "./f";\ndeclare const v: T;\nv.a().toString();\n',
    },
    edit: "export interface T {\n  a(): string;\n}\n" + TOUCH,
  },
  {
    name: "a workspace package",
    file: "packages/lib/index.ts",
    include: ["src", "packages"],
    files: {
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        version: "1.0.0",
        main: "index.ts",
      }),
      "packages/lib/index.ts":
        'export function helper(): string {\n  return "h";\n}\n' + TOUCH,
      "src/g.ts":
        'import { helper } from "@fixture/lib";\nhelper().toUpperCase();\n',
    },
    edit: "export function helper(): number {\n  return 1;\n}\n" + TOUCH,
  },
  {
    name: "a workspace package with an unbuilt declared entry",
    file: "packages/lib/src/index.ts",
    include: ["src", "packages"],
    // The program assumes the entry is the compiler's emit: its importers see
    // the source, and an edit there, as those of any file do.
    files: {
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        version: "1.0.0",
        types: "./dist/index.d.ts",
      }),
      "packages/lib/tsconfig.build.json": JSON.stringify({
        compilerOptions: { rootDir: "src", outDir: "dist", declaration: true },
        files: ["src/index.ts"],
      }),
      "packages/lib/src/index.ts":
        'export function helper(): string {\n  return "h";\n}\n' + TOUCH,
      "src/g.ts":
        'import { helper } from "@fixture/lib";\nexport const value: string = helper();\nvalue.toUpperCase();\n',
    },
    edit: "export function helper(): number {\n  return 1;\n}\n" + TOUCH,
  },
  {
    name: "a program with a free require (the bundler assumption)",
    file: "src/f.ts",
    files: {
      "src/f.ts": 'export function f(): string {\n  return "";\n}\n' + TOUCH,
      // An ES module's free require is read as the loader only under a
      // bundler's assumption.
      "src/g.js":
        '// We never declare global names here.\nimport { f } from "./f";\nconst m = require("./m");\nf().toUpperCase();\nm.run();\n',
      "src/m.ts": "export function run() {}\n",
    },
    edit: "export function f(): number {\n  return 1;\n}\n" + TOUCH,
  },
];

for (const shape of SHAPES) shapeTest(shape);

// consumer.ts's receiver walk reads editor.ts, so an edit of editor.ts's body
// re-extracts consumer.ts (C-41). An import added in that body lets viewer.ts
// reach the bundler assumption, which labels its links (assumption-reach.ts).
test("TypeScript re-index equals cold: an edited body a receiver walk reads, and one that reaches an assumption", () =>
  equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "src/lib.ts":
        "const a = { run() { return 1; } };\nconst b = { run() { return 2; }, extra: 1 };\nexport const state = { inner: Math.random() ? a : b };\n",
      "src/loader.js":
        'export {};\nconst loaded = require("./lib");\nvoid loaded;\n',
      "src/write.ts":
        "export function write(value: any) {\n  value.inner = undefined;\n}\n",
      "src/consumer.ts": 'import { state } from "./lib";\nstate.inner.run();\n',
      "src/editor.ts":
        'import { state } from "./lib";\nfunction sink(_: unknown) {}\nexport function change(): void {\n  void 0;\n}\n',
      "src/viewer.ts":
        'import { change } from "./editor";\nimport { state } from "./lib";\nchange();\nstate.inner.run();\n',
      "src/calls.ts": "export type Call = { query(): void };\n",
      "src/client.ts":
        'import type { Call } from "./calls";\nexport type Client<R> = { [K in keyof R]: Call };\ndeclare function client<R>(): Client<R>;\nexport const kit = { inner: client<{ a: 1 }>() };\n',
      "src/asks.ts": 'import { kit } from "./client";\nkit.inner.a.query();\n',
    },
    [
      {
        name: "a member of the written type that a receiver starts from",
        edit: {
          "src/calls.ts":
            "type Same<T> = T;\nexport type Call = { first(): void } & Same<{ query(): void }>;\n",
        },
      },
      {
        name: "that member from a type argument's class",
        edit: {
          "src/calls.ts":
            "class Asked { query() {} }\nexport type Call = InstanceType<typeof Asked>;\n",
        },
      },
      {
        name: "an import of the assuming file in a body",
        edit: {
          "src/editor.ts":
            'import { state } from "./lib";\nfunction sink(_: unknown) {}\nexport function change(): void {\n  void import("./loader.js");\n}\n',
        },
      },
      {
        name: "a call passing the receiver",
        edit: {
          "src/editor.ts":
            'import { state } from "./lib";\nfunction sink(_: unknown) {}\nexport function change(): void {\n  sink(state);\n}\n',
        },
      },
      {
        name: "the call removed again",
        edit: {
          "src/editor.ts":
            'import { state } from "./lib";\nfunction sink(_: unknown) {}\nexport function change(): void {\n  void 0;\n}\n',
        },
      },
    ],
    typescriptModule(),
  ));

// With preserveSymlinks, a workspace file read through its checkout path and
// through node_modules is two files to the compiler (another module format,
// another package scope): `#choice` resolves to the import target in one and
// the require target in the other. An edit of a body that comes to write a
// global name of the assumed entry is not scoped: its importer's links are
// labelled then (assumption-reach.ts).
test("TypeScript re-index equals cold: a workspace file under two names with preserveSymlinks", () => {
  const edited =
    'import "@fixture/lib";\nimport { mode } from "@fixture/lib/direct";\nexport function edited() { if (typeof mode.right === "number") { return mode.right; } throw new Error("unexpected"); }\n';
  // A package whose entry leads where its build config says.
  const stating = (input, rest = "") =>
    `import { out } from "./shared.js";\nexport default { input: ${input}, output: { file: out } };\n${rest}`;
  const manifest = (exports) =>
    JSON.stringify({
      name: "stated",
      type: "module",
      exports,
      scripts: { build: "node ./build.js" },
    });
  const leadsTo = (file) => (store) => {
    for (const from of ["src/direct.ts", "src/through.ts"]) {
      const { data } = graphStore
        .linksForFile(store, from)
        .find(({ kind }) => kind === "calls");
      assert.equal(data.targets?.[0]?.file, file, from);
    }
  };
  return equalAfterEdits(
    {
      "packages/stated/package.json": manifest("./dist/main.js"),
      "packages/stated/tool.config.js": stating('"src/one.ts"'),
      "packages/stated/shared.js": 'export const out = "dist/main.js";\n',
      "packages/stated/build.js": "export {};\n",
      "packages/stated/src/one.ts": "export function open() {}\n",
      "packages/stated/src/two.ts": "export function open() {}\n",
      "src/direct.ts": 'import { open } from "stated";\nopen();\n',
      "src/given.ts": 'import { open } from "stated";\nopen(1)();\n',
      "src/barrel.ts": 'export * from "stated";\n',
      "src/through.ts": 'import { open } from "./barrel.js";\nopen();\n',
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          preserveSymlinks: true,
          allowJs: true,
          checkJs: true,
          lib: ["ES2022"],
          noEmit: true,
        },
        include: ["src"],
      }),
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        version: "1.0.0",
        type: "commonjs",
        imports: {
          "#choice": {
            import: "./src/imported.ts",
            require: "./src/required.ts",
          },
        },
        exports: {
          ".": "./dist/entry.d.ts",
          "./direct": "./src/entry.ts",
          "./other": "./dist/other.d.ts",
        },
      }),
      "packages/lib/tsconfig.build.json": JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          rootDir: "src",
          outDir: "dist",
          declaration: true,
          lib: ["ES2022"],
        },
        include: ["src"],
      }),
      "packages/lib/src/entry.ts":
        "import { choice } from '#choice'; export const mode = choice;\n",
      "packages/lib/src/other.ts":
        "export {};\ndeclare global { interface FromLib { go(): void } }\n",
      "packages/lib/src/imported.ts":
        "export const choice = { left: 1, right: 2 };\n",
      "packages/lib/src/required.ts":
        "export const choice = { left: 1, right: 'two' };\n",
      "packages/plain/package.json": JSON.stringify({
        name: "@fixture/plain",
        exports: "./plain.ts",
      }),
      "packages/plain/plain.ts": "export const plain = { count: 1 };\n",
      "src/plain.ts":
        'import { plain } from "@fixture/plain";\nplain.count.toFixed();\n',
      "src/edited.ts": edited,
      "src/app.ts":
        'import { edited } from "./edited.js";\nedited().toFixed();\n',
      "src/other.ts": 'import "@fixture/lib/other";\n',
      "src/named.ts": "export function named(): number {\n  return 1;\n}\n",
      "src/caller.ts":
        'import { named } from "./named.js";\nnamed().toFixed();\n',
    },
    [
      {
        name: "an edit of what the function returns",
        edit: {
          "src/edited.ts": edited.replace(
            'typeof mode.right === "number"',
            "true",
          ),
        },
        scoped: true,
      },
      {
        name: "a body that writes another name",
        edit: {
          "src/named.ts":
            "export function named(): number {\n  void { Other: 1 };\n  return 1;\n}\n",
        },
        scoped: true,
        compared: false,
      },
      {
        name: "a body that writes a global name of the entry",
        edit: {
          "src/named.ts":
            "export function named(): number {\n  void { FromLib: 1 };\n  return 1;\n}\n",
        },
        scoped: false,
      },
      {
        // The other project knows it by the package's link alone.
        name: "a type of a package read through its link",
        edit: { "packages/plain/plain.ts": "export const plain = {};\n" },
        scoped: false,
      },
      ...[
        // The same is stated: nothing else is read again.
        ["tool.config.js", stating('"src/one.ts"', "// edit\n"), "one", true],
        ["tool.config.js", stating('"src/two.ts"'), "two", false],
        ["build.js", stating('"src/one.ts"'), undefined, false],
        ["build.js", "export {};\n", "two", false],
        ["shared.js", 'export const out = "dist/a.js";\n', undefined, false],
        ["shared.js", 'export const out = "dist/main.js";\n', "two", false],
        ["tool.config.js", stating("find()"), undefined, false],
      ].map(([file, text, source, scoped], at) => ({
        name: `an edit of what a build config states (${at}: ${file})`,
        edit: { [`packages/stated/${file}`]: text },
        scoped,
        check: leadsTo(source && `packages/stated/src/${source}.ts`),
      })),
      // No config states its source any more; package.json means one by name.
      ...[
        ["package.json", manifest("./dist/two.js"), "function:open", false],
        ["src/two.ts", "export function other() {}\n", undefined, undefined],
        [
          "src/two.ts",
          "function other() {}\nexport { other as open };\n",
          "function:other",
          undefined,
        ],
        // What the function gives is not said of the package.
        ...["one", "two"].map((name) => [
          "src/two.ts",
          `function one() {}\nfunction two() {}\nexport function open(x: any): any { return ${name}; }\n`,
          "function:open",
          undefined,
        ]),
        [
          "src/two.ts",
          "function other() {}\nexport { other as open };\n",
          "function:other",
          undefined,
        ],
        // A second source that the entry can mean, and gone again.
        ["lib/two.ts", "export function open() {}\n", undefined, undefined],
        ["lib/two.ts", null, "function:other", undefined],
        // Built, and gone again: then its declarations are what counts.
        ["dist/two.d.ts", "export function open(): void;\n", undefined, false],
        ["dist/two.d.ts", null, "function:other", false],
        ["package.json", manifest("./dist/three.js"), undefined, false],
      ].map(([file, text, key, scoped], at) => ({
        name: `an edit of what an entry's source exports (${at}: ${file})`,
        edit: { [`packages/stated/${file}`]: text },
        ...(scoped !== undefined && { scoped }),
        check: (store) => {
          const { data } = graphStore
            .linksForFile(store, "src/direct.ts")
            .find(({ kind }) => kind === "calls");
          assert.deepEqual(
            data.targets,
            key && [{ file: "packages/stated/src/two.ts", key }],
          );
          assert.equal(data.reason === "named-by-package-entry", !!key);
        },
      })),
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: a file of two tied projects", async () => {
  const f = "export function f(): string {\n  return 'f';\n}\n" + TOUCH;
  // Hono's layout: a solution config references a build and a spec config,
  // both of which include the sources.
  await equalAfterEdits(
    {
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [
          { path: "./tsconfig.build.json" },
          { path: "./tsconfig.spec.json" },
        ],
      }),
      "tsconfig.build.json": tsconfig(),
      "tsconfig.spec.json": tsconfig(),
      "src/f.ts": f,
      "src/g.ts": 'import { f } from "./f";\nf().toUpperCase();\n',
    },
    [
      {
        name: "a body-only edit",
        edit: {
          "src/f.ts": f.replace("  return 0;", "  void 0;\n  return 0;"),
        },
        scoped: true,
      },
      {
        name: "its signature",
        edit: { "src/f.ts": f.replace("(): string", "(): number") },
        scoped: true,
      },
    ],
    typescriptModule(),
  );
});

test("TypeScript re-index equals cold: a config whose base is not there elsewhere, and failures retried on every index", async () => {
  // trpc's Nuxt examples: a config extends a generated file that is missing,
  // so the rest of it stands until that file is there. The core retries a
  // JavaScript file with TypeScript-only syntax, whose failure reads the
  // compiler options, and a file the compiler throws on, every time.
  const f = "export function f(): string {\n  return 'f';\n}\n" + TOUCH;
  const THROWN_ON = 'enum E { A = E["B"] }\n';
  const enums =
    '/// <reference path="../throws/a.ts" />\n/// <reference path="../throws/b.ts" />\n';
  const seen = (name) =>
    `${enums}export function k(): { E: typeof ${name} } {\n  return { E: ${name} };\n}\n`;
  let exhausted = false;
  await equalAfterEdits(
    {
      "tsconfig.json": tsconfig(),
      "examples/tsconfig.json": JSON.stringify({
        extends: "./.generated/tsconfig.json",
        include: ["."],
      }),
      "examples/app.ts": "export const app = 1;\n",
      "loose/bad.js": "namespace Bad {\n  export const x = 1;\n}\n",
      "throws/tsconfig.json": tsconfig(["."]),
      "throws/a.ts": THROWN_ON,
      "throws/b.ts": "enum E { B = 1 }\nenum F { A = 1 }\n",
      "seen/tsconfig.json": tsconfig(["."]),
      "seen/k.ts": seen("E"),
      "src/once.ts": "export const once = 1;\n",
      "src/f.ts": f,
      "src/g.ts": 'import { f } from "./f";\nf().toUpperCase();\n',
    },
    [
      {
        name: "a file on which the stack ran out once",
        edit: {},
        scoped: false,
        reused: false,
      },
      {
        name: "a body-only edit beside that config",
        edit: {
          "src/f.ts": f.replace("  return 0;", "  void 0;\n  return 0;"),
        },
        scoped: true,
      },
      {
        name: "an added export beside them",
        edit: { "src/f.ts": f + "export const added = 1;\n" },
        scoped: true,
      },
      {
        name: "an import of the failed JavaScript file",
        edit: { "src/f.ts": 'import "../loose/bad.js";\n' + f },
        scoped: false,
      },
      {
        name: "the import removed",
        edit: { "src/f.ts": f },
        scoped: false,
      },
      {
        // Only the retried files changed: no program is built.
        name: "a re-index with no edit",
        edit: {},
        scoped: false,
        reused: true,
      },
      {
        name: "an edit of the file that config governs",
        edit: { "examples/app.ts": "export const app = 2;\n" },
        scoped: true,
      },
      {
        name: "the file that the config extends made",
        edit: { "examples/.generated/tsconfig.json": "{}" },
        scoped: false,
        check: (store) =>
          assert.equal(
            graphStore.getFile(store, "examples/app.ts").result.status,
            "clean",
          ),
      },
      {
        name: "and removed again",
        edit: { "examples/.generated/tsconfig.json": null },
        scoped: false,
      },
      {
        name: "the failed JavaScript file repaired",
        edit: { "loose/bad.js": "export const x = 1;\n" },
        scoped: false,
      },
      {
        name: "files the compiler throws on, one through another project",
        edit: {
          "throws/c.ts": `${enums}const v = { x: E.A };\nv.x.toFixed();\n`,
          "through/tsconfig.json": tsconfig(["."]),
          "through/c.ts":
            'import { k } from "../seen/k";\nconst v = { x: k().E.A };\nv.x.toFixed();\n',
        },
        scoped: false,
        check(store) {
          for (const path of ["throws/c.ts", "through/c.ts"])
            assert.match(
              graphStore.getFile(store, path).result.diagnostics[0].message,
              /^The TypeScript compiler failed .*Debug Failure/,
            );
        },
      },
      {
        name: "a body-only edit beside those",
        edit: {
          "src/f.ts": f.replace("  return 0;", "  void 0;\n  return 0;"),
        },
        scoped: true,
      },
      {
        name: "a re-index with no edit, with those",
        edit: {},
        scoped: false,
        reused: true,
      },
      {
        name: "a program that asks for one of them",
        edit: { "src/f.ts": '/// <reference path="../throws/c.ts" />\n' + f },
        scoped: false,
      },
      {
        name: "that program without it",
        edit: { "src/f.ts": f },
        scoped: false,
      },
      {
        name: "what one reads through a file that only it imports",
        edit: { "seen/k.ts": seen("F") },
        scoped: false,
        check: (store) =>
          assert.equal(
            graphStore.getFile(store, "through/c.ts").result.status,
            "clean",
          ),
      },
      {
        name: "another file of its project, so that it no longer throws",
        edit: { "throws/a.ts": "enum E { A = 2 }\n" },
        scoped: false,
      },
      {
        name: "it throws again",
        edit: { "throws/a.ts": THROWN_ON },
        scoped: false,
      },
      {
        name: "its project no longer takes that file",
        edit: { "throws/tsconfig.json": tsconfig(["c.ts", "b.ts"]) },
        scoped: false,
      },
      {
        name: "the file removed",
        edit: { "throws/c.ts": null },
        scoped: false,
      },
    ],
    typescriptModule({
      syntaxFault(path) {
        if (path !== "src/once.ts" || exhausted) return;
        exhausted = true;
        throw RangeError("Maximum call stack size exceeded");
      },
    }),
  );
});

test("TypeScript re-index equals cold: a project reference reads the edited file's source", async () => {
  // Excalidraw's layout: the app program reads the library through a
  // project reference, so the compiler redirects to the library's source.
  const lib = "export function helper(): string {\n  return 'h';\n}\n" + TOUCH;
  const options = JSON.parse(tsconfig()).compilerOptions;
  await equalAfterEdits(
    {
      "tsconfig.json": JSON.stringify({
        files: [],
        references: [{ path: "./packages/lib" }, { path: "./packages/app" }],
      }),
      "packages/lib/tsconfig.json": JSON.stringify({
        compilerOptions: { ...options, composite: true, noEmit: false },
        include: ["."],
      }),
      "packages/app/tsconfig.json": JSON.stringify({
        compilerOptions: { ...options, composite: true, noEmit: false },
        references: [{ path: "../lib" }],
        include: ["."],
      }),
      "packages/lib/index.ts": lib,
      "packages/app/main.ts":
        'import { helper } from "../lib/index";\nhelper().toUpperCase();\n',
    },
    [
      {
        name: "a body-only edit in the library",
        edit: {
          "packages/lib/index.ts": lib.replace(
            "  return 0;",
            "  void 0;\n  return 0;",
          ),
        },
        scoped: true,
      },
      {
        name: "the library's signature",
        edit: {
          "packages/lib/index.ts": lib.replace("(): string", "(): number"),
        },
        scoped: true,
      },
    ],
    typescriptModule(),
  );
});

// Nine projects load a file without a written return type: they are compared
// in a process beside this one, whatever happens to that, and a full analysis
// goes on in it. Only the first is strict: it alone sees a `null` go, and
// calls another overload then.
test("TypeScript re-index equals cold: an edit compared in several processes", async () => {
  const f = (body, result = "flag ? text : null") =>
    `export function pick(flag: boolean, text: string) {\n  ${body}return ${result};\n}\n`;
  // Each of settings of its own, but the last four: they are one program.
  const loose = (depth) =>
    JSON.stringify({
      compilerOptions: {
        strict: false,
        allowJs: true,
        jsxFactory: `h${depth}`,
      },
      include: ["."],
    });
  const projects = Object.fromEntries(
    Array.from({ length: 13 }, (_, at) => [
      [`p${at}/tsconfig.json`, at ? loose(Math.min(at, 9)) : tsconfig(["."])],
      [
        `p${at}/use.ts`,
        // Three of the four have no global that `lib/env.ts` declares.
        `${at < 9 || at > 11 ? 'import "../lib/env";\n' : ""}import { pick } from "../lib/f";\ndeclare function see(x: string): { left(): void };\ndeclare function see(x: string | null): { right(): void };\nconst seen = see(pick(true, "a"));\nseen.left();\nseen.right();\npick(true, "a").toUpperCase();\n`,
      ],
    ]).flat(),
  );
  const { counts } = graphWork;
  const before = {};
  const more = (name) => {
    const now = counts[`analyze.typescript.${name}`] ?? 0;
    const added = now - (before[name] ?? 0);
    before[name] = now;
    return added;
  };
  /** Aborts once a process that compares has started. */
  const whenStarted = () => {
    const name = "analyze.typescript.comparisonWorkers";
    const controller = new AbortController();
    let value = counts[name];
    Object.defineProperty(counts, name, {
      configurable: true,
      enumerable: true,
      get: () => value,
      set(next) {
        value = next;
        queueMicrotask(() => controller.abort());
      },
    });
    return controller.signal;
  };
  const steps = [
    { name: "there and here", edit: f("if (flag) void 0;\n  "), extracted: 1 },
    {
      name: "where it is killed on the first",
      group: "p0/tsconfig.json",
      edit: f("if (flag) void 1;\n  "),
      extracted: 1,
    },
    {
      name: "where it is killed before it has any",
      group: "starting",
      edit: f("if (flag) void 1;\n  ", "text"),
      // Itself for the first attempt, then with the thirteen that see it.
      extracted: 15,
    },
    {
      name: "where it is stopped and takes nothing",
      group: "starting",
      hangs: "1",
      edit: f("if (flag) void 3;\n  ", "text"),
      extracted: 1,
    },
    {
      name: "where the first never ends",
      group: "p0/tsconfig.json",
      hangs: "1",
      edit: f("if (flag) void 2;\n  ", "text"),
      declined: ["a comparison without an end"],
    },
    {
      name: "a file that sees it and declares a global",
      file: "p8/wide.ts",
      edit: 'import "../lib/f";\ndeclare global {\n  var wide: number;\n}\n',
      declined: ["no previous facts"],
    },
    {
      name: "where the full analysis goes on in it",
      edit: f("if (flag) void 2;\n  "),
      declined: ["a dependent declares beyond itself"],
      handedOn: 1,
    },
    {
      // Its own project sees a number: the other is still on the first.
      name: "where the full analysis begins and it never ends",
      group: "p0/tsconfig.json",
      hangs: "1",
      edit: f("if (flag) void 2;\n  ", "1"),
      declined: ["a dependent declares beyond itself"],
      handedOn: 1,
    },
    {
      // Its own project sees another type, when the index is cancelled.
      name: "after one that was cancelled as it compared",
      cancelled: whenStarted,
      edit: f("if (flag) void 2;\n  ", "[1]"),
      declined: ["no previous facts"],
    },
    // What an edit changes of which projects may be compared together. With a
    // count: how many of them the edit is then compared in as one program.
    ...[
      [
        "with a global",
        {
          "p8/wide.ts": null,
          "lib/f.ts": `${f("")}declare global {\n  var wide: 1;\n}\n`,
        },
      ],
      ["without it", { "lib/f.ts": f("") }],
      ["together", { "lib/f.ts": f("if (flag) void 4;\n  ") }, 4],
      ["one a script", { "p12/use.ts": "function see() {}\nsee();\n" }],
      ["beside a script", { "lib/f.ts": f("if (flag) void 5;\n  ") }, 0],
      [
        "a module again, with an import that it alone finds",
        {
          "p12/only.ts":
            "export {};\ndeclare global {\n  interface String {\n    own(): void;\n  }\n}\n",
          "p12/use.ts": `import "./only";\n${projects["p12/use.ts"]}"a".own();\n`,
        },
      ],
      ["beside that import", { "lib/f.ts": f("if (flag) void 6;\n  ") }, 4],
      ["one with other settings", { "p12/tsconfig.json": tsconfig(["."]) }],
      [
        "which sees the edit",
        { "lib/f.ts": f("if (flag) void 6;\n  ", "text") },
        0,
      ],
      [
        "with the same settings, and without that import",
        {
          "p12/tsconfig.json": loose(9),
          "p12/only.ts": null,
          "p12/use.ts": projects["p12/use.ts"],
        },
      ],
      ["together again", { "lib/f.ts": f("if (flag) void 7;\n  ", "text") }, 4],
      ["a global that one of them has", { "lib/f.ts": f("", "buildMode") }, 4],
      ["which is read no more", { "lib/f.ts": f("", "text") }, 4],
    ].map(([name, files, together]) => ({ name, files, together })),
  ];
  const set = ({ group = "none", hangs = "" } = {}) => {
    process.env.PYMTHEG_TEST_TS_COMPARISON = group;
    process.env.PYMTHEG_TEST_TS_COMPARISON_HANGS = hangs;
  };
  set(steps[0]);
  try {
    await equalAfterEdits(
      {
        ...projects,
        // The largest is compared first, there. And the sources are more than
        // a pipe holds of what nobody reads.
        "p0/large.ts": `export {};\n// ${"-".repeat(2_000_000)}\n`,
        "lib/tsconfig.json": loose(20),
        "lib/f.ts": f(""),
        "lib/env.ts":
          "export {};\ndeclare global {\n  var buildMode: string;\n}\n",
      },
      steps.map((step, at) => ({
        name: step.name,
        edit: step.files ?? { [step.file ?? "lib/f.ts"]: step.edit },
        scoped: step.files ? step.together !== undefined : !step.declined,
        extracted: step.extracted,
        ...(step.cancelled && { cancelled: step.cancelled }),
        check: (_, report) => {
          if (step.files) {
            const { together = 0 } = step;
            assert.equal(more("comparedTogether"), together, step.name);
            return;
          }
          assert.ok(
            step.file || more("comparisonWorkers") >= 1,
            `${step.name}: compared in this process alone`,
          );
          const together = more("comparedTogether");
          if (step.name === "there and here")
            assert.equal(together, 4, step.name);
          assert.equal(more("workersHandedOn"), step.handedOn ?? 0, step.name);
          assert.deepEqual(report.analysisPaths[0].declined, step.declined);
          set(steps[at + 1]);
        },
      })),
      typescriptModule(),
    );
  } finally {
    delete process.env.PYMTHEG_TEST_TS_COMPARISON;
    delete process.env.PYMTHEG_TEST_TS_COMPARISON_HANGS;
  }
});

// Reading a member of an enum whose files know each other only by a reference
// trips an assertion of the compiler, in whatever program it is.
test("a file the compiler throws on costs its own projects a shared program, and each says what it does in a program of its own", async () => {
  const PROJECTS = [1, 2, 3, 4, 5, 6, 7, 8];
  const thrown = (n) => ({
    [`p${n}/a.ts`]: `enum E${n} { A = E${n}["B"] }\n`,
    [`p${n}/b.ts`]: `enum E${n} { B = 1 }\n`,
    [`p${n}/c.ts`]: `/// <reference path="a.ts" />\n/// <reference path="b.ts" />\nconst v${n} = { x: E${n}.A };\nv${n}.x.toFixed();\nfunction only${n}() {}\n`,
  });
  const without = (...numbers) =>
    Object.fromEntries(
      numbers.flatMap((n) =>
        Object.keys(thrown(n)).map((path) => [path, null]),
      ),
    );
  const with_ = (...numbers) => Object.assign({}, ...numbers.map(thrown));
  // One project before the file's own and one after it load it too.
  const reads = (from, n) => ({
    [`p${from}/reads.ts`]: `/// <reference path="../p${n}/c.ts" />\nonly${n}();\n`,
  });
  const files = {
    "lib/shared.ts": "export function shared() {}\n",
    ...Object.fromEntries(
      PROJECTS.flatMap((n) => [
        [`p${n}/tsconfig.json`, tsconfig(["."])],
        [
          `p${n}/use.ts`,
          `import { shared } from "../lib/shared";\nshared();\n`,
        ],
      ]),
    ),
  };
  const failed =
    (...numbers) =>
    (_store, report) =>
      assert.deepEqual(
        report.failed,
        numbers.map((n) => `p${n}/c.ts`),
      );
  // A module with a hook gives every project a program of its own.
  const eachItsOwn = languageRegistry([typescriptModule({ syntaxFault() {} })]);
  await equalAfterEdits(
    files,
    [
      { name: "the first", edit: with_(1), check: failed(1) },
      {
        name: "the last",
        edit: { ...without(1), ...with_(8) },
        check: failed(8),
      },
      {
        name: "two between, one of them read by others",
        edit: {
          ...without(8),
          ...with_(3, 6),
          ...reads(2, 3),
          ...reads(5, 3),
        },
        check: failed(3, 6),
      },
      {
        name: "more than shared programs are tried for",
        edit: with_(1, 2, 4, 5, 7),
        check: failed(1, 2, 3, 4, 5, 6, 7),
      },
      {
        name: "none",
        edit: {
          ...without(1, 2, 3, 4, 5, 6, 7),
          "p2/reads.ts": null,
          "p5/reads.ts": null,
        },
        check: failed(),
      },
    ],
    typescriptModule(),
    eachItsOwn,
  );
  // The checker's stack runs over in one project: the others are as they were.
  const checkerFault = (_method, node) => {
    if (node?.getSourceFile()?.fileName.endsWith("/p4/use.ts"))
      throw RangeError("Maximum call stack size exceeded");
  };
  await equalAfterEdits(
    files,
    [
      {
        name: "a stack that runs over",
        edit: { "p1/more.ts": "export const more = 1;\n" },
        check: (store) => {
          for (const { path, result } of graphStore.files(store))
            assert.notEqual(result?.status, "failed", path);
          const limited = graphStore
            .links(store)
            .filter(({ data }) => data.reason === "compiler-limit");
          assert.deepEqual(
            [...new Set(limited.map(({ file }) => file))],
            ["p4/use.ts"],
          );
        },
      },
    ],
    // A hook that is not listed leaves the projects in one program.
    typescriptModule(
      Object.defineProperty({}, "checkerFault", { value: checkerFault }),
    ),
    languageRegistry([typescriptModule({ checkerFault })]),
  );
  // One program for all, one without the file, and its own project's.
  const before = statistics.programs;
  await project({ ...files, ...with_(1) }, (graph, report) => {
    failed(1)(graph, report);
    assert.equal(statistics.programs - before, 5);
  });
});
