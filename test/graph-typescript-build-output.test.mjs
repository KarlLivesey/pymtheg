// SPDX-License-Identifier: MIT
// C-46: a workspace package entry that points at build output missing from
// an unbuilt checkout, with no compiler proof (C-25), followed to the one
// source a stated convention names, assumption-marked: a bundler config's
// literal entry list, an API Extractor roll-up's main entry, or the `src/`
// twin of the output path. Existing output always wins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript, {
  statistics,
} from "../dist/graph/languages/typescript/index.js";

const root = {
  "package.json": '{"private":true,"workspaces":["packages/*"]}',
  "tsconfig.json":
    '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts"]}',
};

/** Each `calls` link in app.ts by its callee text: the target's
 * `file#identity` and assumptions, or `<resolution>:<reason>`. Links in
 * other top-level files are keyed `<file>:<callee>`. */
async function calls(files) {
  const scratch = await mkdtemp(join(tmpdir(), "c46-"));
  const dir = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c46");
  try {
    for (const [path, text] of Object.entries({ ...root, ...files })) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const report = await indexProject(
      dir,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(
      store.findSymbols().map((s) => [s.id, `${s.file}#${s.identity}`]),
    );
    const out = {};
    for (const link of store.links()) {
      if (link.file.includes("/") || link.kind !== "calls") continue;
      out[
        link.file === "app.ts"
          ? link.targetName
          : `${link.file}:${link.targetName}`
      ] =
        link.resolution === "resolved"
          ? [
              symbols.get(link.targetId),
              link.data?.assumes ?? [],
              link.data?.unbuiltEntry?.source,
            ]
          : `${link.resolution}:${link.data?.reason ?? ""}`;
    }
    return out;
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

const pkg = (name, fields) =>
  JSON.stringify({ name, version: "1.0.0", ...fields });

test("the src/ twin of a missing output: one or two output folders, any source extension", async () => {
  const got = await calls({
    "packages/a/package.json": pkg("a", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/a/src/index.ts": "export function a() {}",
    "packages/b/package.json": pkg("b", {
      exports: {
        ".": { types: "./dist/types/index.d.ts" },
        "./tool": { import: "./dist/tool.mjs" },
      },
      scripts: { build: "node scripts/build.mjs" },
    }),
    "packages/b/src/index.ts": "export function b() {}",
    "packages/b/src/tool.mts": "export function tool() {}",
    "app.ts":
      'import { a } from "a"; import { b } from "b"; import { tool } from "b/tool"; a(); b(); tool();',
  });
  assert.deepEqual(got, {
    a: [
      "packages/a/src/index.ts#a",
      ["ts-unbuilt-entry-is-src-twin"],
      "packages/a/src/index.ts",
    ],
    b: [
      "packages/b/src/index.ts#b",
      ["ts-unbuilt-entry-is-src-twin"],
      "packages/b/src/index.ts",
    ],
    tool: [
      "packages/b/src/tool.mts#tool",
      ["ts-unbuilt-entry-is-src-twin"],
      "packages/b/src/tool.mts",
    ],
  });
});

test("a bundler config's literal entries name the source, through a top-level const and a helper call", async () => {
  // Vitest's shape: `input: dtsUtils.dtsInput(dtsEntries)`, keyed by output name.
  const got = await calls({
    "packages/v/package.json": pkg("v", {
      exports: {
        ".": { types: "./dist/index.d.ts" },
        "./node": { types: "./dist/node.d.ts" },
      },
      scripts: { build: "rollup -c" },
    }),
    "packages/v/rollup.config.js": [
      'import { helpers } from "./helpers.js";',
      "const dtsEntries = {",
      "  index: 'src/public/index.ts',",
      "  node: 'src/public/node.ts',",
      "};",
      "export default [{ input: helpers.dtsInput(dtsEntries), output: { dir: 'dist' } }];",
      "",
    ].join("\n"),
    "packages/v/src/public/index.ts": "export function run() {}",
    "packages/v/src/public/node.ts": "export function serve() {}",
    // A twin that the config contradicts: never chosen.
    "packages/v/src/index.ts": "export function run() {}",
    "app.ts":
      'import { run } from "v"; import { serve } from "v/node"; run(); serve();',
  });
  assert.deepEqual(got, {
    run: [
      "packages/v/src/public/index.ts#run",
      ["ts-unbuilt-entry-is-bundler-entry"],
      "packages/v/src/public/index.ts",
    ],
    serve: [
      "packages/v/src/public/node.ts#serve",
      ["ts-unbuilt-entry-is-bundler-entry"],
      "packages/v/src/public/node.ts",
    ],
  });
});

test("readable entries that list other outputs, two configs that disagree, or no source leave the link unresolved", async () => {
  const got = await calls({
    // The tsup config lists only `cli`; `dist/index.d.ts` is not its output.
    "packages/other/package.json": pkg("other", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/other/tsup.config.ts":
      'import { defineConfig } from "tsup"; export default defineConfig({ entry: { cli: "src/cli.ts" } });',
    "packages/other/src/cli.ts": "export function cli() {}",
    "packages/other/src/index.ts": "export function other() {}",
    // Two configs name different sources for the same output.
    "packages/split/package.json": pkg("split", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup && vite build" },
    }),
    "packages/split/tsup.config.ts":
      'export default { entry: { index: "src/one.ts" } };',
    "packages/split/rollup.config.mjs":
      'export default { input: { index: "src/two.ts" } };',
    "packages/split/src/one.ts": "export function split() {}",
    "packages/split/src/two.ts": "export function split() {}",
    // A generated entry with no source.
    "packages/gen/package.json": pkg("gen", {
      types: "./dist/generated.d.ts",
      scripts: { build: "node codegen.mjs" },
    }),
    "packages/gen/src/index.ts": "export function gen() {}",
    "app.ts": [
      'import { other } from "other";',
      'import { split } from "split";',
      'import { gen } from "gen";',
      "other(); split(); gen();",
    ].join("\n"),
  });
  for (const name of ["other", "split", "gen"])
    assert.match(String(got[name]), /^unresolved:workspace-/, name);
});

test("existing output wins over every convention", async () => {
  const got = await calls({
    "packages/built/package.json": pkg("built", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/built/dist/index.d.ts": "export declare function built(): void;",
    "packages/built/src/index.ts": "export function built() {}",
    "app.ts": 'import { built } from "built"; built();',
  });
  assert.equal(got.built[0], "packages/built/dist/index.d.ts#built");
  assert.deepEqual(got.built[1], []);
});

test("an API Extractor roll-up follows its main entry; trimmed @internal declarations are withheld, @beta trimming has no route", async () => {
  const extractor = (trim, path) =>
    JSON.stringify({
      mainEntryPointFilePath: "<projectFolder>/lib/esm/core.d.ts",
      dtsRollup: { enabled: true, [trim]: path },
    });
  const got = await calls({
    // Puppeteer's shape: `lib/types.d.ts` is the alpha-trimmed roll-up of
    // `lib/esm/core.d.ts`, which the package's tsconfig emits from src/core.ts.
    "packages/core/package.json": pkg("core", {
      types: "./lib/types.d.ts",
      scripts: { build: "wireit" },
      wireit: { build: { command: "tsc -b && api-extractor run" } },
    }),
    "packages/core/tsconfig.json":
      '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"lib/esm"},"include":["src"]}',
    "packages/core/api-extractor.json": extractor(
      "alphaTrimmedFilePath",
      "lib/types.d.ts",
    ),
    "packages/core/src/core.ts":
      "export function launch() {}\n/** @internal */\nexport function secret() {}\n",
    // Public trimming drops @beta declarations, which cannot be withheld one by one.
    "packages/beta/package.json": pkg("beta", {
      types: "./lib/types.d.ts",
      scripts: { build: "api-extractor run" },
    }),
    "packages/beta/tsconfig.json":
      '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"lib/esm"},"include":["src"]}',
    "packages/beta/api-extractor.json": extractor(
      "publicTrimmedFilePath",
      "lib/types.d.ts",
    ),
    "packages/beta/src/core.ts":
      "export function open() {}\n/** @beta */\nexport function preview() {}\n",
    "app.ts": [
      'import { launch, secret } from "core";',
      'import { open } from "beta";',
      "launch(); secret(); open();",
    ].join("\n"),
  });
  assert.deepEqual(got.launch, [
    "packages/core/src/core.ts#launch",
    ["ts-unbuilt-entry-is-rollup-entry"],
    "packages/core/src/core.ts",
  ]);
  assert.match(String(got.secret), /^unresolved:/);
  assert.match(String(got.open), /^unresolved:workspace-/);
});

test("a config a script names with -c, and the compiler emit under Wireit or beside a roll-up", async () => {
  const got = await calls({
    // React Hook Form's shape: `rollup -c ./scripts/rollup/rollup.config.js`.
    "packages/named/package.json": pkg("named", {
      types: "./dist/index.d.ts",
      scripts: { build: "rollup -c ./scripts/rollup/rollup.config.js" },
    }),
    "packages/named/scripts/rollup/rollup.config.js":
      'export default { input: { index: "src/main.ts" }, output: { dir: "dist" } };',
    "packages/named/src/main.ts": "export function named() {}",
    // Puppeteer's shape: `./internal/*` is per-file tsc output beside an
    // API Extractor roll-up of another entry, built under Wireit.
    "packages/core/package.json": pkg("core", {
      types: "./lib/types.d.ts",
      exports: {
        ".": { types: "./lib/types.d.ts" },
        "./internal/*": { import: "./lib/out/*" },
      },
      scripts: { build: "wireit" },
      wireit: { build: { command: "tsc -b && api-extractor run" } },
    }),
    "packages/core/tsconfig.json":
      '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"lib/out"},"include":["src"]}',
    "packages/core/api-extractor.json": JSON.stringify({
      mainEntryPointFilePath: "<projectFolder>/lib/out/index.d.ts",
      dtsRollup: { enabled: true, untrimmedFilePath: "lib/types.d.ts" },
    }),
    "packages/core/src/index.ts": 'export { Page } from "./api/Page.js";',
    "packages/core/src/api/Page.ts": "export class Page { goto() {} }",
    "app.ts": [
      'import { named } from "named";',
      'import { Page } from "core/internal/api/Page.js";',
      "named();",
      "new Page().goto();",
    ].join("\n"),
  });
  assert.deepEqual(got.named, [
    "packages/named/src/main.ts#named",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/named/src/main.ts",
  ]);
  const goto = got["(expression).goto"];
  assert.deepEqual(goto, [
    "packages/core/src/api/Page.ts#Page.goto",
    ["ts-unbuilt-entry-is-wrapped-compiler-emit"],
    "packages/core/src/api/Page.ts",
  ]);
});

test("PR 67 review: rollup output.file, unreadable roll-ups block the twin, stripInternal from every governing config", async () => {
  const got = await calls({
    // rollup-plugin-dts: `input` beside `output.file` names the roll-up's source.
    "packages/r/package.json": pkg("r", {
      types: "./dist/bundle.d.ts",
      scripts: { build: "rollup -c" },
    }),
    "packages/r/rollup.config.mjs":
      "export default [{ input: 'src/main.ts', output: { file: 'dist/bundle.d.ts', format: 'es' } }];",
    "packages/r/src/main.ts": "export function rolled() {}",
    "packages/r/src/bundle.ts": "export function twin() {}",
    // An API Extractor config that does not parse: its roll-up may write the
    // entry, so the twin does not apply.
    "packages/x/package.json": pkg("x", {
      types: "./dist/index.d.ts",
      scripts: { build: "api-extractor run" },
    }),
    "packages/x/api-extractor.json": "{ mainEntryPointFilePath: ",
    "packages/x/src/index.ts": "export function broken() {}",
    // A roll-up field with a token the walk does not expand.
    "packages/y/package.json": pkg("y", {
      types: "./dist/index.d.ts",
      scripts: { build: "api-extractor run" },
    }),
    "packages/y/api-extractor.json": JSON.stringify({
      mainEntryPointFilePath: "<projectFolder>/temp/<unscopedPackageName>.d.ts",
      dtsRollup: {
        enabled: true,
        untrimmedFilePath: "<projectFolder>/dist/index.d.ts",
      },
    }),
    "packages/y/src/index.ts": "export function tokened() {}",
    // A rollup config whose entries are not data.
    "packages/z/package.json": pkg("z", {
      types: "./dist/index.d.ts",
      scripts: { build: "rollup -c" },
    }),
    "packages/z/rollup.config.mjs":
      "import { entries } from './entries.mjs';\nexport default { input: entries(), output: { dir: 'dist' } };",
    "packages/z/src/index.ts": "export function opaque() {}",
    // A build config outside the package governs its sources with stripInternal.
    "packages/s/package.json": pkg("s", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/s/src/index.ts":
      "export function open() {}\n/** @internal */\nexport function hidden() {}\n",
    "tsconfig.build.json":
      '{"compilerOptions":{"stripInternal":true,"declaration":true,"noEmit":false},"include":["packages/s/src"]}',
    "app.ts": [
      'import { rolled } from "r";',
      'import { broken } from "x";',
      'import { tokened } from "y";',
      'import { opaque } from "z";',
      'import { open, hidden } from "s";',
      "rolled(); broken(); tokened(); opaque(); open(); hidden();",
    ].join("\n"),
  });
  assert.deepEqual(got.rolled, [
    "packages/r/src/main.ts#rolled",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/r/src/main.ts",
  ]);
  for (const name of ["broken", "tokened", "opaque"])
    assert.match(String(got[name]), /^unresolved:workspace-/, name);
  assert.deepEqual(got.open, [
    "packages/s/src/index.ts#open",
    ["ts-unbuilt-entry-is-src-twin"],
    "packages/s/src/index.ts",
  ]);
  assert.match(String(got.hidden), /^unresolved:/);
});

test("PR 67 review: the pass without assumed entries extracts only the files that can see one", async () => {
  // Cold cost: the neutral program re-extracted every file of the program.
  const unrelated = Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [
      `lib/u${i}.ts`,
      `export function u${i}() { return ${i}; }\n`,
    ]),
  );
  const before = { ...statistics };
  const got = await calls({
    "tsconfig.json":
      '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts","lib/u0.ts","lib/u1.ts","lib/u2.ts","lib/u3.ts","lib/u4.ts","lib/u5.ts"]}',
    "packages/a/package.json": pkg("a", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/a/src/index.ts": "export function a() {}",
    ...unrelated,
    "app.ts": 'import { a } from "a"; a();',
  });
  assert.deepEqual(got.a, [
    "packages/a/src/index.ts#a",
    ["ts-unbuilt-entry-is-src-twin"],
    "packages/a/src/index.ts",
  ]);
  const extracted = statistics.neutralExtracted - before.neutralExtracted;
  // app.ts and the entry's source, not the six unrelated files.
  assert.ok(
    extracted > 0 && extracted <= 2,
    `neutral extractions: ${extracted}`,
  );
});

test("PR 67 review 2: a noEmit package config that strips internals withholds @internal declarations", async () => {
  // Vitest's shape: tsconfig.base.json sets noEmit and stripInternal, the
  // package config extends it, the bundler builds the declarations.
  const got = await calls({
    "packages/v/package.json": pkg("v", {
      exports: { ".": { types: "./dist/index.d.ts" } },
      scripts: { build: "rollup -c" },
    }),
    "packages/v/tsconfig.json":
      '{"compilerOptions":{"declaration":true,"noEmit":true,"stripInternal":true},"include":["src"]}',
    "packages/v/rollup.config.js":
      "export default { input: { index: 'src/index.ts' } };",
    "packages/v/src/index.ts": [
      "export class Core {",
      "  open() {}",
      "  /** @internal */",
      "  rerunFiles() {}",
      "}",
      "/** @internal */",
      "export function hidden() {}",
      "export function shown() {}",
      "",
    ].join("\n"),
    "app.ts": [
      'import { Core, hidden, shown } from "v";',
      "const core = new Core();",
      "core.open(); core.rerunFiles(); hidden(); shown();",
    ].join("\n"),
  });
  assert.deepEqual(got.shown, [
    "packages/v/src/index.ts#shown",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/v/src/index.ts",
  ]);
  assert.deepEqual(got["core.open"]?.[0], "packages/v/src/index.ts#Core.open");
  assert.match(String(got.hidden), /^unresolved:/);
  assert.match(String(got["core.rerunFiles"]), /^unresolved:/);
});

test("PR 67 review 3: the types entry's own config, API Extractor's extends and tokens, unreadable roll-ups and entries", async () => {
  const extractorBase = JSON.stringify({
    mainEntryPointFilePath: "<projectFolder>/lib/<unscopedPackageName>.d.ts",
    dtsRollup: {
      enabled: true,
      untrimmedFilePath: "<projectFolder>/dist/<unscopedPackageName>.d.ts",
    },
  });
  const got = await calls({
    // A rollup array: the declaration bundle comes from a narrower input.
    "packages/r/package.json": pkg("r", {
      types: "./dist/index.d.ts",
      scripts: { build: "rollup -c" },
    }),
    "packages/r/rollup.config.mjs": [
      "import dts from 'rollup-plugin-dts';",
      "export default [",
      "  { input: 'src/index.ts', output: { file: 'dist/index.js' } },",
      "  { input: 'src/public-api.ts', output: { file: 'dist/index.d.ts' }, plugins: [dts()] },",
      "];",
    ].join("\n"),
    "packages/r/src/index.ts":
      "export * from './public-api';\nexport function internalHelper() {}\n",
    "packages/r/src/public-api.ts": "export function api() {}\n",
    // API Extractor under config/, extending a base, with the package-name token.
    "packages/e/package.json": pkg("@scope/e", {
      types: "./dist/e.d.ts",
      scripts: { build: "wireit" },
      wireit: {
        build: {
          command: "tsc -b && api-extractor run -c config/api-extractor.json",
        },
      },
    }),
    "packages/e/tsconfig.json":
      '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"lib"},"include":["src"]}',
    "packages/e/config/api-extractor.base.json": extractorBase,
    "packages/e/config/api-extractor.json":
      '{ "extends": "./api-extractor.base.json" }',
    "packages/e/src/e.ts": "export function fromRollup() {}\n",
    // API Extractor runs, but its config extends a package: unreadable, no twin.
    "packages/n/package.json": pkg("n", {
      types: "./dist/index.d.ts",
      scripts: { build: "api-extractor run" },
    }),
    "packages/n/api-extractor.json":
      '{ "extends": "@company/configs/api-extractor.json" }',
    "packages/n/src/index.ts": "export function notTwin() {}\n",
    // A template-literal entry: present but not data, so no twin either.
    "packages/t/package.json": pkg("t", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/t/tsup.config.ts":
      "const dir = 'lib';\nexport default { entry: [`${dir}/index.ts`] };",
    "packages/t/src/index.ts": "export function templated() {}\n",
    "app.ts": [
      'import { api, internalHelper } from "r";',
      'import { fromRollup } from "@scope/e";',
      'import { notTwin } from "n";',
      'import { templated } from "t";',
      "api(); internalHelper(); fromRollup(); notTwin(); templated();",
    ].join("\n"),
  });
  assert.deepEqual(got.api, [
    "packages/r/src/public-api.ts#api",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/r/src/public-api.ts",
  ]);
  assert.match(String(got.internalHelper), /^unresolved:/);
  assert.deepEqual(got.fromRollup, [
    "packages/e/src/e.ts#fromRollup",
    ["ts-unbuilt-entry-is-rollup-entry"],
    "packages/e/src/e.ts",
  ]);
  for (const name of ["notTwin", "templated"])
    assert.match(String(got[name]), /^unresolved:workspace-/, name);
});

test("PR 67 review 3: a manifest field as an entry, and output.file beside dir objects", async () => {
  const got = await calls({
    // React Hook Form's shape: `input: pkg.source` with pkg the manifest.
    "packages/m/package.json": pkg("m", {
      source: "src/index.ts",
      types: "./dist/index.d.ts",
      scripts: { build: "rollup -c" },
    }),
    "packages/m/rollup.config.mjs": [
      "import pkg from './package.json' with { type: 'json' };",
      "export default [{ input: pkg.source, output: { dir: 'dist' } }];",
    ].join("\n"),
    "packages/m/src/index.ts": "export function fromManifest() {}\n",
    // One object writes a single file, another a folder: the folder's
    // entries still decide outputs the single file does not name.
    "packages/d/package.json": pkg("d", {
      types: "./dist/index.d.ts",
      scripts: { build: "rollup -c" },
    }),
    "packages/d/rollup.config.mjs": [
      "export default [",
      "  { input: { index: 'src/main.ts' }, output: { dir: 'dist' } },",
      "  { input: 'src/cli.ts', output: { file: 'dist/cli.js' } },",
      "];",
    ].join("\n"),
    "packages/d/src/main.ts": "export function fromDir() {}\n",
    "packages/d/src/cli.ts": "export function cli() {}\n",
    "packages/d/src/index.ts": "export function twinNotUsed() {}\n",
    "app.ts": [
      'import { fromManifest } from "m";',
      'import { fromDir } from "d";',
      "fromManifest(); fromDir();",
    ].join("\n"),
  });
  assert.deepEqual(got.fromManifest, [
    "packages/m/src/index.ts#fromManifest",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/m/src/index.ts",
  ]);
  assert.deepEqual(got.fromDir, [
    "packages/d/src/main.ts#fromDir",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/d/src/main.ts",
  ]);
});

test("PR 67 review 4: an entry source that augments a module or declares globals sends every file through", async () => {
  // A plugin package's shape (Fastify, vue-router, Pinia): the entry's
  // source imports `declare module "host"` and `declare global`, which
  // reach files that never import the entry.
  const variant = (fields, extra = {}) => ({
    "tsconfig.json":
      '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts","app2.ts","app3.ts"]}',
    "packages/p/package.json": pkg("p", fields),
    "packages/p/src/index.ts":
      'import "./aug"; import "./glob"; export function open() {}',
    "packages/p/src/aug.ts":
      'export {}; declare module "host" { interface Thing { extraMethod(): void } }',
    "packages/p/src/glob.ts":
      "export {}; declare global { function pGlobal(): void }",
    "packages/host/package.json": pkg("host", { types: "./index.d.ts" }),
    "packages/host/index.d.ts":
      "export interface Thing { base(): void }\nexport declare function make(): Thing;",
    "app.ts": 'import { open } from "p"; open();',
    "app2.ts": 'import { make } from "host"; make().extraMethod();',
    "app3.ts": "pGlobal();",
    ...extra,
  });
  const before = { ...statistics };
  const routes = {
    // The src/ twin (C-46).
    twin: await calls(
      variant({ types: "./dist/index.d.ts", scripts: { build: "tsup" } }),
    ),
    // The package's compiler emit under a Wireit wrapper (C-46; a plain
    // `tsc` build is C-25's proof, which the real build confirms, so it
    // carries no assumption).
    emit: await calls(
      variant(
        {
          types: "./dist/index.d.ts",
          scripts: { build: "wireit" },
          wireit: { build: { command: "tsc" } },
        },
        {
          "packages/p/tsconfig.json":
            '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"dist"},"include":["src"]}',
        },
      ),
    ),
  };
  const extracted = statistics.neutralExtracted - before.neutralExtracted;
  for (const [route, got] of Object.entries(routes)) {
    const [target, assumes] = got.open;
    assert.equal(target, "packages/p/src/index.ts#open", route);
    assert.equal(assumes.length, 1, route);
    // The links the route alone supplies (through no entry of their own)
    // take the outcome without the route: unresolved, as on main. Before,
    // only app.ts was checked and both were definite with no assumption.
    assert.deepEqual(
      {
        extraMethod: got["app2.ts:(expression).extraMethod"],
        pGlobal: got["app3.ts:pGlobal"],
      },
      { extraMethod: "unresolved:no-symbol", pGlobal: "unresolved:no-symbol" },
      route,
    );
  }
  // Cost: the three files, each route.
  assert.equal(extracted, 6);
});

test("PR 67 review 4: a package config with a missing base or a syntax error gives no route", async () => {
  const twin = (name) => ({
    [`packages/${name}/package.json`]: pkg(name, {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    [`packages/${name}/src/index.ts`]: `export function ${name}() {}`,
  });
  const got = await outcomesIn(
    {
      ...twin("missingbase"),
      "packages/missingbase/tsconfig.json":
        '{"extends":"./tsconfig.base.json","include":["src"]}',
      ...twin("badjson"),
      "packages/badjson/tsconfig.json": '{"include":["src"],}}',
      ...twin("badbase"),
      "packages/badbase/tsconfig.json":
        '{"extends":"./tsconfig.base.json","include":["src"]}',
      // Unterminated (tsconfig JSON allows a trailing comma, so not that).
      "packages/badbase/tsconfig.base.json":
        '{"compilerOptions":{"strict":true',
      ...twin("readable"),
      "packages/readable/tsconfig.json":
        '{"extends":"./tsconfig.base.json","include":["src"]}',
      "packages/readable/tsconfig.base.json":
        '{"compilerOptions":{"strict":true}}',
      "app.ts": [
        'import { missingbase } from "missingbase";',
        'import { badjson } from "badjson";',
        'import { badbase } from "badbase";',
        'import { readable } from "readable";',
        "missingbase();",
        "badjson();",
        "badbase();",
        "readable();",
      ].join("\n"),
    },
    ["app.ts"],
  );
  // No route: unresolved, with no assumption (before review 5 the
  // syntax-error package's links were unresolved but carried the twin's
  // assumption). Its reason depends on which reader met the config first.
  const none = ([resolution, , assumes]) => [resolution, assumes];
  assert.deepEqual(
    {
      missingbase: none(got["app.ts:missingbase"]),
      badjson: none(got["app.ts:badjson"]),
      badbase: none(got["app.ts:badbase"]),
      readable: got["app.ts:readable"],
    },
    {
      missingbase: ["unresolved", []],
      badjson: ["unresolved", []],
      badbase: ["unresolved", []],
      readable: ["resolved", "", ["ts-unbuilt-entry-is-src-twin"]],
    },
  );
});

test("PR 67 review 4: a package with no config of its own under a root config with an unread base gives no route", async () => {
  // The app has its own complete config, so routes are on for it; the root
  // config extends a base that is not installed and sets stripInternal,
  // and covers the package, which has no config of its own: whether the
  // build strips `@internal` is unknown (review 6: the earlier test put the
  // app inside the incomplete root config, where routes were off anyway).
  const got = await outcomesIn(
    {
      "tsconfig.json":
        '{"extends":"@missing/base/tsconfig.json","compilerOptions":{"stripInternal":true},"include":["packages"]}',
      "apps/web/tsconfig.json":
        '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts"]}',
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/p/src/index.ts":
        "/** @internal */\nexport function hidden() {}\nexport function shown() {}\n",
      "apps/web/app.ts":
        'import { hidden, shown } from "p";\nhidden();\nshown();\n',
    },
    ["apps/web/app.ts"],
  );
  const routed = Object.entries(got).filter(
    ([, [resolution, , assumes]]) =>
      resolution !== "unresolved" || assumes.length,
  );
  assert.deepEqual(routed, []);
  assert.ok(got["apps/web/app.ts:hidden"], JSON.stringify(got));
});

/** Every link in the given top-level files: `<file>:<name>` → its
 * resolution, reason and assumptions. */
async function outcomesIn(files, sites) {
  const scratch = await mkdtemp(join(tmpdir(), "c46-"));
  const dir = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "c46");
  try {
    for (const [path, text] of Object.entries({ ...root, ...files })) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const report = await indexProject(
      dir,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const out = {};
    for (const link of store.links())
      if (sites.includes(link.file))
        out[`${link.file}:${link.targetName}`] = [
          link.resolution,
          link.data?.reason ?? "",
          link.data?.assumes ?? [],
        ];
    return out;
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

test("PR 67 review 6: globals a route brings in by /// <reference> mark or leave unresolved the links that rest on them", async () => {
  // tRPC's next-app-dir example: a routed package's library declares
  // `*.css` and globals by reference; files that never import the package
  // linked to them as library links with no marker.
  const tsconfig =
    '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022","lib":["es2022"]},"files":["app.ts","app2.ts","app3.ts","app4.ts"]}';
  const apps = {
    "app.ts": 'import { open } from "p"; open();',
    "app2.ts": 'import "./styles.css";\nexport {};',
    "app3.ts": "fwGlobal();\nexport {};",
    "app4.ts": "document.title;\nexport {};",
  };
  const global =
    'declare module "*.css" {}\ndeclare function fwGlobal(): void;\n';
  const routed = (fw, extra = {}) => ({
    "tsconfig.json": tsconfig,
    "packages/p/package.json": pkg("p", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
      dependencies: { fw: "1.0.0" },
    }),
    "packages/p/src/index.ts":
      'import { fw } from "fw";\nexport function open() { fw(); }',
    "node_modules/fw/package.json": pkg("fw", { types: "./index.d.ts" }),
    "node_modules/fw/index.d.ts": `${fw}\nexport declare function fw(): void;\n`,
    "node_modules/fw/types/global.d.ts": global,
    ...apps,
    ...extra,
  });
  const variants = {
    "reference types": routed('/// <reference types="./types/global" />'),
    "reference path": routed('/// <reference path="./types/global.d.ts" />'),
    "reference lib": routed('/// <reference lib="dom" />'),
    // C-25 alone (Sol 6.2): the compiler-emit assumption, no C-46
    // convention; the package's source references its globals.
    "C-25 compiler emit, reference path": {
      ...routed(""),
      "packages/p/package.json": pkg("p", { types: "./dist/index.d.ts" }),
      "packages/p/tsconfig.json":
        '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"dist"},"include":["src"]}',
      "packages/p/src/index.ts":
        '/// <reference path="./global.d.ts" />\nexport function open() {}',
      "packages/p/src/global.d.ts": global,
    },
    // The checkout package\x27s own source references its globals.
    "checkout reference path": {
      ...routed(""),
      "packages/p/src/index.ts":
        '/// <reference path="./global.d.ts" />\nexport function open() {}',
      "packages/p/src/global.d.ts": global,
    },
  };
  const unmarked = [];
  for (const [name, files] of Object.entries(variants)) {
    const got = await outcomesIn(files, [
      "app.ts",
      "app2.ts",
      "app3.ts",
      "app4.ts",
    ]);
    // The route is taken: the importing file's link is assumption-marked.
    if (!got["app.ts:open"]?.[2].length)
      unmarked.push(
        `${name}: no assumed route (${JSON.stringify(got["app.ts:open"])})`,
      );
    for (const [site, [resolution, reason, assumes]] of Object.entries(got))
      if (
        !site.startsWith("app.ts:") &&
        resolution !== "unresolved" &&
        !assumes.length
      )
        unmarked.push(`${name}: ${site} ${resolution} ${reason}`);
  }
  assert.deepEqual(unmarked, []);
});

test("PR 67 review 6: a bundler config that takes its entry from a shared config is not data and gives no route", async () => {
  // changesets: `defineConfig(baseConfig)` from a root file; read as
  // having no entry it fell to the src/ twin.
  const pack = (name, config) => ({
    [`packages/${name}/package.json`]: pkg(name, {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    [`packages/${name}/src/index.ts`]: `export function ${name}() {}`,
    [`packages/${name}/src/main.ts`]: `export function ${name}() {}`,
    [`packages/${name}/tsup.config.ts`]: config,
  });
  const got = await outcomesIn(
    {
      "tsup.base.ts": 'export default { entry: ["src/main.ts"] };',
      ...pack(
        "called",
        'import { defineConfig } from "tsup";\nimport baseConfig from "../../tsup.base";\nexport default defineConfig(baseConfig);',
      ),
      ...pack(
        "spread",
        'import baseConfig from "../../tsup.base";\nexport default { ...baseConfig };',
      ),
      // Its own entry after the spread: readable.
      ...pack(
        "own",
        'import baseConfig from "../../tsup.base";\nexport default { ...baseConfig, entry: { index: "src/main.ts" } };',
      ),
      "app.ts": [
        'import { called } from "called";',
        'import { spread } from "spread";',
        'import { own } from "own";',
        "called();",
        "spread();",
        "own();",
      ].join("\n"),
    },
    ["app.ts"],
  );
  assert.deepEqual(
    {
      called: got["app.ts:called"]
        .slice(0, 1)
        .concat([got["app.ts:called"][2]]),
      spread: got["app.ts:spread"]
        .slice(0, 1)
        .concat([got["app.ts:spread"][2]]),
      own: got["app.ts:own"],
    },
    {
      called: ["unresolved", []],
      spread: ["unresolved", []],
      own: ["resolved", "", ["ts-unbuilt-entry-is-bundler-entry"]],
    },
  );
});

test("PR 67 review 6: a build config with a syntax error beside a readable one leaves the strip setting unknown", async () => {
  // A readable noEmit tsconfig.json beside a tsconfig.build.json with a JSON
  // syntax error that sets stripInternal: the build's strip setting is
  // unknown, so no route (without it the twin linked the @internal function).
  const got = await outcomesIn(
    {
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup --tsconfig tsconfig.build.json" },
      }),
      "packages/p/tsconfig.json":
        '{"compilerOptions":{"noEmit":true},"include":["src"]}',
      "packages/p/tsconfig.build.json":
        '{"compilerOptions":{"stripInternal":true},"include":["src"]',
      "packages/p/src/index.ts":
        "/** @internal */\nexport function hidden() {}\nexport function shown() {}\n",
      "app.ts": 'import { hidden, shown } from "p";\nhidden();\nshown();\n',
    },
    ["app.ts"],
  );
  assert.deepEqual(
    Object.entries(got).filter(
      ([, [resolution, , assumes]]) =>
        resolution !== "unresolved" || assumes.length,
    ),
    [],
  );
  assert.ok(got["app.ts:hidden"]);
});

test("PR 67 review 6: an app with its own config, a package with none under a root config extending an uninstalled package", async () => {
  const got = await outcomesIn(
    {
      "tsconfig.json":
        '{"extends":"@missing/base/tsconfig.json","include":["packages"]}',
      "apps/web/tsconfig.json":
        '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts"]}',
      "packages/a/package.json": pkg("a", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/a/src/index.ts":
        "export function a() {}\n/** @internal */\nexport function aHidden() {}\n",
      "apps/web/app.ts": 'import { a, aHidden } from "a";\na();\naHidden();\n',
    },
    ["apps/web/app.ts"],
  );
  assert.deepEqual(
    Object.entries(got).filter(
      ([, [resolution, , assumes]]) =>
        resolution !== "unresolved" || assumes.length,
    ),
    [],
  );
  assert.ok(got["apps/web/app.ts:aHidden"]);
});

test("PR 67 review 6: an entry source that itself declares globals or augments a module sends every file through", async () => {
  // The Vue, Pinia and Fastify plugin shape: the entry's own source carries
  // `declare module "host"` and `declare global`.
  const got = await outcomesIn(
    {
      "tsconfig.json":
        '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts","app2.ts","app3.ts"]}',
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/p/src/index.ts": [
        'declare module "host" { interface Thing { extraMethod(): void } }',
        "declare global { function pGlobal(): void }",
        "export function open() {}",
      ].join("\n"),
      "packages/host/package.json": pkg("host", { types: "./index.d.ts" }),
      "packages/host/index.d.ts":
        "export interface Thing { base(): void }\nexport declare function make(): Thing;",
      "app.ts": 'import { open } from "p"; open();',
      "app2.ts": 'import { make } from "host"; make().extraMethod();',
      "app3.ts": "pGlobal();\nexport {};",
    },
    ["app2.ts", "app3.ts"],
  );
  assert.deepEqual(
    Object.entries(got).filter(
      ([site, [resolution, , assumes]]) =>
        /extraMethod|pGlobal/.test(site) &&
        resolution !== "unresolved" &&
        !assumes.length,
    ),
    [],
  );
  assert.ok(got["app3.ts:pGlobal"], JSON.stringify(got));
});

test("PR 67 review 6: an API Extractor config that extends a rig package blocks the twin, though no script names the tool", async () => {
  // Heft runs API Extractor, so `api-extractor` is in no script; the config
  // extends a rig package, so what it writes cannot be read: the twin would
  // name a @beta declaration the roll-up may drop.
  const got = await outcomesIn(
    {
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "heft build --clean" },
      }),
      "packages/p/config/api-extractor.json": JSON.stringify({
        extends:
          "@rushstack/heft-node-rig/profiles/default/config/api-extractor-task.json",
      }),
      "packages/p/src/index.ts": "/** @beta */\nexport function beta() {}\n",
      "app.ts": 'import { beta } from "p";\nbeta();\n',
    },
    ["app.ts"],
  );
  const [resolution, , assumes] = got["app.ts:beta"];
  assert.deepEqual([resolution, assumes], ["unresolved", []]);
});

test("PR 67 review 6 (Sol): a named declaration roll-up decides before a runtime bundler; output names that are not data or not this file give no route", async () => {
  const got = await outcomesIn(
    {
      // Rollup writes the runtime from src/index.ts; dts-bundle-generator
      // writes the declarations from src/public.ts.
      "packages/d/package.json": pkg("d", {
        types: "./dist/index.d.ts",
        scripts: {
          build:
            "rollup -c && dts-bundle-generator -o dist/index.d.ts src/public.ts",
        },
      }),
      "packages/d/rollup.config.mjs":
        "export default { input: 'src/index.ts', output: { file: 'dist/index.js' } };",
      "packages/d/src/index.ts":
        "export function dOpen() {}\nexport function onlyPublic() {}\n",
      "packages/d/src/public.ts": "export { onlyPublic } from './index';\n",
      // Vite library entries with a fileName: `cli` is written as index.js.
      "packages/v/package.json": pkg("v", {
        types: "./dist/index.d.ts",
        scripts: { build: "vite build" },
      }),
      "packages/v/vite.config.ts": [
        "export default {",
        "  build: { lib: {",
        "    entry: { cli: 'src/cli.ts', index: 'src/index.ts' },",
        "    fileName: (format, name) => (name === 'cli' ? 'index.js' : `${name}.js`),",
        "  } },",
        "};",
      ].join("\n"),
      "packages/v/src/index.ts": "export function vOpen() {}\n",
      "packages/v/src/cli.ts": "export function cli() {}\n",
      // A Rollup array whose sole object writes another file.
      "packages/r/package.json": pkg("r", {
        types: "./dist/index.d.ts",
        scripts: { build: "rollup -c" },
      }),
      "packages/r/rollup.config.mjs":
        "export default [{ input: 'src/index.ts', output: { file: 'dist/renamed.js' } }];",
      "packages/r/src/index.ts": "export function rOpen() {}\n",
      "app.ts": [
        'import { dOpen } from "d";',
        'import { vOpen } from "v";',
        'import { rOpen } from "r";',
        "dOpen(); vOpen(); rOpen();",
      ].join("\n"),
    },
    ["app.ts"],
  );
  for (const name of ["dOpen", "vOpen", "rOpen"]) {
    const [resolution, , assumes] = got[`app.ts:${name}`];
    assert.deepEqual([name, resolution, assumes], [name, "unresolved", []]);
  }
});

test("PR 67 review 6 (Sol): API Extractor's scoped package token, inheritance from a nested base, a merged dtsRollup field, and a malformed config", async () => {
  // No `src/` twin can stand in for the roll-up route: each declaration
  // entry's stem has no source of that name.
  const compiled = (name, extra) => ({
    [`packages/${name}/tsconfig.json`]:
      '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"lib"},"include":["src"]}',
    [`packages/${name}/src/main.ts`]: `export function ${name}Main() {}\n`,
    ...extra,
  });
  const got = await outcomesIn(
    {
      // `<packageName>` of a scoped package.
      ...compiled("s", {
        "packages/s/package.json": pkg("@scope/s", {
          types: "./dist/@scope/s.d.ts",
          scripts: { build: "tsc && api-extractor run" },
        }),
        "packages/s/api-extractor.json": JSON.stringify({
          mainEntryPointFilePath: "<projectFolder>/lib/main.d.ts",
          dtsRollup: {
            enabled: true,
            untrimmedFilePath: "<projectFolder>/dist/<packageName>.d.ts",
          },
        }),
      }),
      // Inherited from a base in a nested folder, under a name the scanner
      // does not read on its own.
      ...compiled("g", {
        "packages/g/package.json": pkg("g", {
          types: "./dist/g.d.ts",
          scripts: { build: "tsc && api-extractor run" },
        }),
        "packages/g/config/api-extractor.json":
          '{ "extends": "./shared/api-extractor-base.json" }',
        "packages/g/config/shared/api-extractor-base.json": JSON.stringify({
          mainEntryPointFilePath: "<projectFolder>/lib/main.d.ts",
          dtsRollup: {
            enabled: true,
            untrimmedFilePath: "<projectFolder>/dist/g.d.ts",
          },
        }),
      }),
      // The child overrides one dtsRollup field; `enabled` comes from the base.
      ...compiled("h", {
        "packages/h/package.json": pkg("h", {
          types: "./dist/h.d.ts",
          scripts: { build: "tsc && api-extractor run" },
        }),
        "packages/h/config/api-extractor.json": JSON.stringify({
          extends: "./shared/api-extractor-base.json",
          dtsRollup: { untrimmedFilePath: "<projectFolder>/dist/h.d.ts" },
        }),
        "packages/h/config/shared/api-extractor-base.json": JSON.stringify({
          mainEntryPointFilePath: "<projectFolder>/lib/main.d.ts",
          dtsRollup: {
            enabled: true,
            untrimmedFilePath: "<projectFolder>/dist/old.d.ts",
          },
        }),
      }),
      // A config that does not parse blocks the twin (no script names the
      // tool, and a twin exists).
      "packages/m/package.json": pkg("m", {
        types: "./dist/index.d.ts",
        scripts: { build: "heft build" },
      }),
      "packages/m/config/api-extractor.json": "{ not json",
      "packages/m/src/index.ts": "export function mTwin() {}\n",
      "app.ts": [
        'import { sMain } from "@scope/s";',
        'import { gMain } from "g";',
        'import { hMain } from "h";',
        'import { mTwin } from "m";',
        "sMain(); gMain(); hMain(); mTwin();",
      ].join("\n"),
    },
    ["app.ts"],
  );
  for (const name of ["sMain", "gMain", "hMain"])
    assert.deepEqual(
      [name, got[`app.ts:${name}`]],
      [name, ["resolved", "", ["ts-unbuilt-entry-is-rollup-entry"]]],
    );
  const [resolution, , assumes] = got["app.ts:mTwin"];
  assert.deepEqual([resolution, assumes], ["unresolved", []]);
});

test("PR 67 review 6, mutation pass: a bundler beside a compiler config without declarations still routes; another package's config does not decide", async () => {
  const got = await outcomesIn(
    {
      // p: tsup writes the declarations; its tsconfig emits none.
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/p/tsconfig.json":
        '{"compilerOptions":{"outDir":"dist"},"include":["src"]}',
      "packages/p/tsup.config.ts":
        'export default { entry: { index: "src/index.ts" }, dts: true };\n',
      "packages/p/src/index.ts": "export function fromP() {}\n",
      // q: no bundler; another package's config emits into q's folder
      // without declarations.
      "packages/q/package.json": pkg("q", { types: "./dist/index.d.ts" }),
      "packages/q/src/index.ts": "export function fromQ() {}\n",
      "packages/other/package.json": pkg("other", {}),
      "packages/other/tsconfig.json":
        '{"compilerOptions":{"outDir":"../q/dist"},"include":["../q/src"]}',
      "app.ts":
        'import { fromP } from "p";\nimport { fromQ } from "q";\nfromP();\nfromQ();\n',
    },
    ["app.ts"],
  );
  for (const site of ["app.ts:fromP", "app.ts:fromQ"]) {
    const [resolution, , assumes] = got[site];
    assert.equal(resolution, "resolved", site);
    assert.ok(assumes.length, site);
  }
});

test("PR 67 review 6, mutation pass: an importer of the entry that declares globals from it sends every file through", async () => {
  // `app.ts` imports `p` and declares a global typed by it; `app2.ts` never
  // imports `p` but calls through that global.
  const got = await outcomesIn(
    {
      "tsconfig.json":
        '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts","app2.ts"]}',
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/p/src/index.ts": "export interface Api { run(): void }\n",
      "app.ts":
        'import type { Api } from "p";\ndeclare global { var api: Api }\nexport {};\n',
      "app2.ts": "api.run();\nexport {};\n",
    },
    ["app2.ts"],
  );
  const [resolution, , assumes] = got["app2.ts:api.run"];
  assert.ok(resolution === "unresolved" || assumes.length, JSON.stringify(got));
});

test("PR 67 review 6, mutation pass: a build script that writes the output itself, and a roll-up whose main entry exists, give no route", async () => {
  const got = await outcomesIn(
    {
      // q: a script writes the declaration entry itself after the bundler.
      "packages/q/package.json": pkg("q", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup && node scripts/fix-types.mjs" },
      }),
      "packages/q/scripts/fix-types.mjs":
        'import { writeFileSync } from "node:fs";\nwriteFileSync("dist/index.d.ts", "export declare function fromQ(): void;\\n");\n',
      "packages/q/src/index.ts": "export function fromQ() {}\n",
      // r: API Extractor rolls up a main entry that is in the checkout.
      "packages/r/package.json": pkg("r", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsc && api-extractor run" },
      }),
      "packages/r/api-extractor.json": JSON.stringify({
        mainEntryPointFilePath: "<projectFolder>/lib/index.d.ts",
        dtsRollup: {
          enabled: true,
          untrimmedFilePath: "<projectFolder>/dist/index.d.ts",
        },
      }),
      "packages/r/lib/index.d.ts": "export declare function fromR(): void;\n",
      "packages/r/src/index.ts": "export function fromR() {}\n",
      "app.ts":
        'import { fromQ } from "q";\nimport { fromR } from "r";\nfromQ();\nfromR();\n',
    },
    ["app.ts"],
  );
  for (const site of ["app.ts:fromQ", "app.ts:fromR"]) {
    const [resolution, , assumes] = got[site];
    assert.deepEqual([resolution, assumes], ["unresolved", []], site);
  }
});

test("PR 67 review 6, mutation pass: a compiler config that strips internals over tagged sources gives no compiler proof", async () => {
  const got = await outcomesIn(
    {
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsc" },
      }),
      "packages/p/tsconfig.json":
        '{"compilerOptions":{"outDir":"dist","rootDir":"src","declaration":true,"stripInternal":true},"include":["src"]}',
      "packages/p/src/index.ts":
        "/** @internal */\nexport function hidden() {}\nexport function shown() {}\n",
      "app.ts": 'import { hidden, shown } from "p";\nhidden();\nshown();\n',
    },
    ["app.ts"],
  );
  // No unmarked compiler-proven link to either function.
  for (const site of ["app.ts:hidden", "app.ts:shown"]) {
    const [resolution, , assumes] = got[site];
    assert.ok(
      resolution === "unresolved" || assumes.length,
      `${site} ${JSON.stringify(got[site])}`,
    );
  }
  assert.equal(got["app.ts:hidden"][0], "unresolved");
});

test("PR 67 follow-up: a block-bodied config must return a readable entry", async () => {
  const got = await calls({
    "shared.ts": 'export default { entry: ["src/main.ts"] };',
    "packages/p/package.json": pkg("p", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/p/tsup.config.ts":
      'import baseConfig from "../../shared"; export default defineConfig(() => { return baseConfig; });',
    "packages/p/src/index.ts": "export function fromShared() {}",
    "packages/p/src/main.ts": "export function fromShared() {}",
    "packages/q/package.json": pkg("q", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/q/tsup.config.ts":
      'const entries = { index: "src/index.ts" }; export default defineConfig(() => { const entries = { index: "src/main.ts" }; const cfg = { entry: entries }; return cfg; });',
    "packages/q/src/index.ts": "export function fromLiteral() {}",
    "packages/q/src/main.ts": "export function fromLiteral() {}",
    "packages/r/package.json": pkg("r", {
      types: "./dist/index.d.ts",
      scripts: { build: "tsup" },
    }),
    "packages/r/tsup.config.ts":
      'import baseConfig from "../../shared"; const alias = baseConfig; export default defineConfig(() => { const baseConfig = {}; return alias; });',
    "packages/r/src/index.ts": "export function fromAlias() {}",
    "app.ts":
      'import { fromShared } from "p"; import { fromLiteral } from "q"; import { fromAlias } from "r"; fromShared(); fromLiteral(); fromAlias();',
  });
  assert.match(got.fromShared, /^unresolved:/);
  assert.match(got.fromAlias, /^unresolved:/);
  assert.deepEqual(got.fromLiteral, [
    "packages/q/src/main.ts#fromLiteral",
    ["ts-unbuilt-entry-is-bundler-entry"],
    "packages/q/src/main.ts",
  ]);
});

test("PR 67 follow-up: a disabled extractor config cannot account for a declaration generator", async () => {
  const got = await calls({
    "packages/p/package.json": pkg("p", {
      types: "./dist/index.d.ts",
      scripts: {
        build:
          "rollup -c && dts-bundle-generator -o dist/index.d.ts src/public.ts",
      },
    }),
    "packages/p/api-extractor.json": JSON.stringify({
      mainEntryPointFilePath: "<projectFolder>/lib/index.d.ts",
      dtsRollup: { enabled: false },
    }),
    "packages/p/rollup.config.mjs":
      'export default { input: "src/index.ts", output: { file: "dist/index.js" } };',
    "packages/p/src/index.ts": "export function runtimeOnly() {}",
    "packages/p/src/public.ts": "export function publicApi() {}",
    "app.ts": 'import { runtimeOnly } from "p"; runtimeOnly();',
  });
  assert.match(got.runtimeOnly, /^unresolved:/);
});

test("PR 67 follow-up: a direct augmentation can depend on an assumed entry", async () => {
  const got = await outcomesIn(
    {
      "tsconfig.json":
        '{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"files":["app.ts","aug.ts"]}',
      "packages/p/package.json": pkg("p", {
        types: "./dist/index.d.ts",
        scripts: { build: "tsup" },
      }),
      "packages/p/src/index.ts":
        "export interface Base { run(): void }\nexport interface Api {}\nexport function open() {}",
      "app.ts": 'import { open } from "p"; open();',
      "aug.ts":
        'export {}; declare module "p" { interface Api extends Base {} }',
    },
    ["app.ts", "aug.ts"],
  );
  assert.deepEqual(got["app.ts:open"], [
    "resolved",
    "",
    ["ts-unbuilt-entry-is-src-twin"],
  ]);
  const [resolution, , assumes] = got["aug.ts:Base"];
  assert.ok(resolution === "unresolved" || assumes.length, JSON.stringify(got));
});
