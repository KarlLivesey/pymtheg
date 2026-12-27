// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import * as graphStore from "../dist/graph/store.js";
import { reachingNames } from "../dist/graph/languages/typescript/assumption-reach.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { project, clean } from "./graph-typescript-fixture.ts";

test("a missing declaration follows its exact emit path and the barrel's renamed exports", async () => {
  await project(
    {
      "package.json": '{"workspaces":["packages/*"],"type":"module"}',
      "packages/lib/package.json": JSON.stringify({
        name: "fixture-library",
        type: "module",
        scripts: {
          build: 'rimraf dist && tsc --project "tsconfig.build.json"',
        },
        exports: {
          types: "./definitions/start.d.mts",
          default: "./dist/start.mjs",
        },
      }),
      "packages/lib/tsconfig.json":
        '{"compilerOptions":{"rootDir":"unused","declarationDir":"definitions","declaration":true,"emitDeclarationOnly":true,"module":"NodeNext"},"files":["unused/start.mts"]}',
      "packages/lib/unused/start.mts": "export function open() {}",
      "packages/lib/tsconfig.build.json": JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          composite: true,
          emitDeclarationOnly: true,
          outDir: "dist",
          declarationDir: "definitions",
          rootDir: "source",
          tsBuildInfoFile: "tmp/metadata",
        },
        include: ["source"],
      }),
      "packages/lib/source/start.mts":
        'export { create as open } from "./build.mjs";',
      "packages/lib/source/build.mts":
        "class Session { ping() {} } export function create() { return new Session(); }",
      "use.ts": 'import { open } from "fixture-library"; open().ping();',
    },
    async (graph, report) => {
      clean(report);
      for (const [name, target] of [
        ["open", "create"],
        ["ping", "Session.ping"],
      ]) {
        const call = graph.link("use.ts", name, "calls");
        assert.equal(
          graph.target(call),
          `packages/lib/source/build.mts#${target}`,
        );
        assert.deepEqual(call.data.unbuiltEntry, {
          proof: "tsconfig-emit",
          build: "packages/lib/package.json",
          config: "packages/lib/tsconfig.build.json",
          output: "packages/lib/definitions/start.d.mts",
          source: "packages/lib/source/start.mts",
        });
      }
    },
  );
});

test("the importer selects source conditions, and an existing output leads to its source", async () => {
  await project(
    {
      "package.json": '{"workspaces":["packages/*"],"type":"module"}',
      "packages/lib/package.json": JSON.stringify({
        name: "fixture-library",
        type: "module",
        exports: {
          ".": {
            "@fixture/source": "./src/development.ts",
            default: "./dist/index.js",
          },
          "./only": { development: "./src/development.ts" },
        },
      }),
      "packages/lib/tsconfig.json":
        '{"compilerOptions":{"rootDir":"src","outDir":"dist","composite":true,"module":"NodeNext"},"include":["src"]}',
      "packages/lib/src/index.ts": "export function open() {}",
      "packages/lib/src/development.ts": "export function open() {}",
      "packages/lib/dist/index.d.ts":
        'import { shut } from "./shut.js"; export declare function open(): typeof shut;',
      "packages/lib/dist/shut.d.ts": "export declare function shut(): number;",
      "packages/lib/src/shut.ts": "export function shut() { return 1; }",
      "packages/ordinary/tsconfig.json":
        '{"compilerOptions":{"module":"NodeNext"},"references":[{"path":"../lib"}]}',
      "packages/ordinary/use.ts":
        'import { open } from "fixture-library"; import "fixture-library/only"; open();',
      "packages/dev/tsconfig.json":
        '{"compilerOptions":{"module":"NodeNext","customConditions":["@fixture/source","development"]}}',
      "packages/dev/use.ts":
        'import { open } from "fixture-library"; import "fixture-library/only"; open();',
    },
    async (graph, report) => {
      clean(report);
      for (const [folder, target] of [
        ["ordinary", "src/index.ts"],
        ["dev", "src/development.ts"],
      ]) {
        const call = graph.link(`packages/${folder}/use.ts`, "open", "calls");
        assert.equal(graph.target(call), `packages/lib/${target}#open`);
        assert.equal(call.data.unbuiltEntry, undefined);
      }
      // The built files keep their own entries and links.
      assert.equal(
        graph.target(
          graph.link("packages/lib/dist/index.d.ts", "shut", "imports"),
        ),
        "packages/lib/dist/shut.d.ts#shut",
      );
      assert.equal(
        graph.link(
          "packages/ordinary/use.ts",
          '"fixture-library/only"',
          "imports",
        ).resolution,
        "unresolved",
      );
      assert.equal(
        graph.link("packages/dev/use.ts", '"fixture-library/only"', "imports")
          .resolution,
        "resolved",
      );
    },
  );
});

test("conflicting emit configurations leave the missing package entry unresolved", async () => {
  await project(
    {
      "package.json": '{"workspaces":["packages/*"]}',
      "packages/lib/package.json":
        '{"name":"fixture-library","types":"./dist/index.d.ts","scripts":{"build":"tsc --build"}}',
      "packages/lib/tsconfig.json":
        '{"files":[],"references":[{"path":"./tsconfig.one.json"},{"path":"./tsconfig.two.json"}]}',
      "packages/lib/tsconfig.one.json":
        '{"compilerOptions":{"rootDir":"one","composite":true,"outDir":"dist"},"files":["one/index.ts"]}',
      "packages/lib/tsconfig.two.json":
        '{"compilerOptions":{"rootDir":"two","composite":true,"outDir":"dist"},"files":["two/index.ts"]}',
      "packages/lib/one/index.ts": "export function run() {}",
      "packages/lib/two/index.ts": "export function run() {}",
      "use.ts": 'import { run } from "fixture-library"; run();',
      "packages/app/tsconfig.json":
        '{"references":[{"path":"../lib/tsconfig.one.json"},{"path":"../lib/tsconfig.two.json"}]}',
      "packages/app/use.ts": 'import { run } from "fixture-library"; run();',
      "path.ts": 'import { run } from "./packages/lib/dist/index.js"; run();',
    },
    async (graph, report) => {
      clean(report);
      const path = graph.link("path.ts", "run", "calls");
      assert.equal(path.resolution, "unresolved");
      for (const file of ["use.ts", "packages/app/use.ts"]) {
        const call = graph.link(file, "run", "calls");
        assert.equal(call.resolution, "unresolved");
        assert.equal(call.data.reason, "workspace-build-output-missing");
      }
    },
  );
});

test("a plain tsc build proves a declaration entry; without one a declared entry is assumed compiler emit", async () => {
  const variants = {
    plain: { build: "rm -rf dist && tsc --build tsconfig.build.json" },
    unconfigured: {},
  };
  await project(
    {
      "package.json":
        '{"workspaces":["packages/*"],"scripts":{"build":"turbo run build"}}',
      ...Object.fromEntries(
        Object.entries(variants).flatMap(([name, scripts]) => [
          [
            `packages/${name}/package.json`,
            JSON.stringify({ name, scripts, types: "./dist/index.d.ts" }),
          ],
          [
            `packages/${name}/tsconfig.build.json`,
            '{"compilerOptions":{"rootDir":"src","outDir":"dist","declaration":true},"files":["src/index.ts"]}',
          ],
          [
            `packages/${name}/src/index.ts`,
            '/// <reference path="./globals.d.ts" />\nexport function open() { return 1; }',
          ],
          [
            `packages/${name}/src/globals.d.ts`,
            `interface From_${name} { go(): void }\ndeclare module "virtual:${name}" { export const data: number; }`,
          ],
          [`packages/${name}/src/other.ts`, "export function other() {}"],
        ]),
      ),
      "use.ts":
        Object.keys(variants)
          .map(
            (name) => `import { open as ${name} } from "${name}"; ${name}();`,
          )
          .join("\n") +
        '\nimport { other } from "unconfigured/dist/other"; other();' +
        '\nimport { open as path } from "./packages/plain/dist/index"; path();' +
        '\nimport * as all from "unconfigured"; all.open().toFixed();\nfunction own() {} own();',
      "tsconfig.json":
        '{"files":["use.ts","global.ts","hidden.ts","virtual.ts","apart.ts"]}',
      "global.ts":
        "export function run(from: From_unconfigured) { from.go(); }",
      // A value hides the global type of its name; no import names the entry.
      "hidden.ts":
        "export const From_unconfigured: From_unconfigured = { go() {} }; From_unconfigured.go();",
      "virtual.ts": 'import "virtual:unconfigured";',
      "apart.ts":
        "export const list = [1]; list.map(String); export type Own = From_plain;",
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("use.ts", "plain", "calls")),
        "packages/plain/src/index.ts#open",
      );
      assert.equal(
        graph.link("use.ts", "plain", "calls").data.assumes,
        undefined,
      );
      // A path into the output folder needs no package entry.
      const path = graph.link("use.ts", "path", "calls");
      assert.equal(graph.target(path), "packages/plain/src/index.ts#open");
      assert.equal(path.data.assumes, undefined);
      assert.equal(
        path.data.unbuiltEntry.config,
        "packages/plain/tsconfig.build.json",
      );
      const assumed = graph.link("use.ts", "unconfigured", "calls");
      assert.equal(
        graph.target(assumed),
        "packages/unconfigured/src/index.ts#open",
      );
      assert.deepEqual(assumed.data.assumes, [
        "ts-unbuilt-entry-is-compiler-emit",
      ]);
      assert.equal(
        assumed.data.unbuiltEntry.output,
        "packages/unconfigured/dist/index.d.ts",
      );
      // Every answer that can come through the assumed entry says so, a
      // library's too, with or without an import; no other does.
      const label = ["ts-unbuilt-entry-is-compiler-emit"];
      for (const [file, name, assumes, kind = "calls"] of [
        ["use.ts", "toFixed", label],
        ["use.ts", "own", undefined],
        ["global.ts", "go", label],
        ["hidden.ts", "go", label],
        ["hidden.ts", "From_unconfigured", label, "references"],
        ["virtual.ts", '"virtual:unconfigured"', label, "imports"],
        ["apart.ts", "map", undefined],
      ]) {
        const link = graph.link(file, name, kind);
        assert.notEqual(link.resolution, "unresolved", name);
        assert.deepEqual(link.data.assumes, assumes, name);
      }
      // The names by which it reaches files stand once, whatever loads it.
      const records = graphStore
        .files(graph.store)
        .map(({ result }) => result.data);
      const lists = records.flatMap(({ reachingLists }) =>
        Object.entries(reachingLists ?? {}),
      );
      assert.equal(lists.length, 1);
      const [digest, names] = lists[0];
      assert.deepEqual(names, ["From_unconfigured"]);
      const held = records.filter((data) => data.reachingNames === digest);
      assert.ok(held.length > 5, `${held.length} files`);
      // One that reaches files by imports alone is recorded too, without names.
      assert.deepEqual(reachingNames([undefined, []]), []);
      assert.equal(reachingNames([undefined]), undefined);
      // An output the manifest does not declare is not mapped.
      assert.equal(
        graph.link("use.ts", "other", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("a JavaScript-only emit cannot lend the TypeScript source's types or values", async () => {
  await project(
    {
      "package.json": '{"workspaces":["packages/*"],"type":"module"}',
      "tsconfig.json":
        '{"compilerOptions":{"allowJs":true,"module":"NodeNext"}}',
      "packages/lib/package.json":
        '{"name":"fixture-library","type":"module","exports":"./dist/index.js","scripts":{"build":"tsc"}}',
      "packages/lib/tsconfig.json":
        '{"compilerOptions":{"rootDir":"src","outDir":"dist","module":"NodeNext"},"files":["src/index.ts"]}',
      "packages/lib/src/index.ts":
        "export interface Hidden {} export function open() {}",
      "use.ts":
        'import type { Hidden } from "fixture-library"; import { open } from "fixture-library"; export type Alias = Hidden; open();',
      "path.mjs":
        'import { open } from "./packages/lib/dist/index.js"; open();',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("path.mjs", "open", "calls")),
        "packages/lib/src/index.ts#open",
      );
      for (const [name, kind] of [
        ["Hidden", "imports"],
        ["Hidden", "references"],
        ["open", "calls"],
      ]) {
        const link = graph.link("use.ts", name, kind);
        assert.equal(link.resolution, "unresolved");
        assert.equal(link.data.unbuiltEntry, undefined);
        assert.equal(link.data.assumes, undefined);
      }
    },
  );
  // Without `rootDir` the output repeats the paths below the common folder
  // of all inputs, and an imported JSON file is one of them.
  const plain = "export function open() {}";
  await project(
    {
      "package.json": '{"type":"module"}',
      "tsconfig.json":
        '{"compilerOptions":{"outDir":"dist","module":"NodeNext"},"include":["src"]}',
      "src/a.ts": plain,
      "src/b.ts": 'import { open } from "../dist/a.js"; open();',
    },
    async (graph, report) => {
      clean(report);
      const names = () => graphWork.counts["typescript.outputNames"];
      const open = () => graph.link("src/b.ts", "open", "calls");
      assert.equal(graph.target(open()), "src/a.ts#open");
      const use = (n) =>
        `import { open } from "../dist/a.js"; open();` +
        Array.from({ length: n }, (_, i) => ` import "../dist/x${i}.js";`).join(
          "",
        );
      const worked = [];
      for (const n of [10, 20]) {
        await graph.write("src/b.ts", use(n));
        resetGraphWork();
        clean(await graph.reindex());
        worked.push(names());
      }
      // The names are worked out once for each input, not for each import.
      assert.deepEqual(worked, [2, 2]);
      const config = (paths) =>
        JSON.stringify({
          compilerOptions: { outDir: "dist", module: "NodeNext", ...paths },
          include: ["src"],
        });
      for (const [source, paths] of [
        [`import data from "../package.json"; ${plain} void data;`],
        [
          `/\`/; ${plain}\nexport * as data from "../package.json" with { type: "json" };`,
        ],
        [plain, { paths: { manifest: ["./package.json"] } }],
      ]) {
        await graph.write("tsconfig.json", config(paths));
        await graph.write("src/a.ts", source);
        clean(await graph.reindex());
        assert.equal(open().resolution, "unresolved", source);
      }
      // A source outside the folder of the inputs moves the output only if a
      // file in it can lead there.
      await graph.write("tsconfig.json", config());
      await graph.write("src/b.ts", "export {};");
      await graph.write(
        "tool.js",
        'import { open } from "./dist/a.js"; open();',
      );
      for (const [first, target] of [
        ["", "src/a.ts#open"],
        ["/* don't */ export const path = '../tool.js'; ", "src/a.ts#open"],
        ["/* don't */ import '../tool.js'; ", null],
        ["import '#tool'; ", null],
      ]) {
        await graph.write("src/a.ts", first + plain);
        clean(await graph.reindex());
        const call = graph.link("tool.js", "open", "calls");
        assert.equal(
          call.resolution === "resolved" ? graph.target(call) : null,
          target,
          first,
        );
      }
    },
  );
});

test("the checkout names the source of a package entry that is not built", async () => {
  const lib = (name, exports, files) => ({
    [`packages/${name}/package.json`]: JSON.stringify({ name, exports }),
    ...Object.fromEntries(
      files.map((file) => [
        `packages/${name}/src/${file}`,
        "export function open() {}",
      ]),
    ),
  });
  resetGraphWork();
  await project(
    {
      "package.json": '{"workspaces":["packages/*"],"type":"module"}',
      // Conditions of the same entry: one that a config sets, one that none does.
      ...lib(
        "conditions",
        {
          ".": { "@own/source": "./src/index.ts", default: "./dist/index.js" },
          "./web": { test: "./src/mock/web.ts", default: "./dist/mock/web.js" },
        },
        ["index.ts", "mock/web.ts"],
      ),
      // A `paths` entry of a config, here of a project that is not the importer's.
      ...lib("mapped", "./dist/index.js", ["index.ts"]),
      ...lib("twice", "./dist/index.js", ["index.ts", "other/index.ts"]),
      "packages/conditions/tsconfig.json":
        '{"compilerOptions":{"module":"ESNext","moduleResolution":"bundler","customConditions":["@own/source"],"stripInternal":true},"files":["src/index.ts"]}',
      // Left out of what the package declares; the rest of it is not.
      "packages/conditions/src/index.ts":
        "export function open() {}\n/** @internal */\nexport function hidden() {}",
      "internal.ts": 'import { hidden } from "conditions"; hidden();',
      "packages/mapped/tsconfig.json":
        '{"compilerOptions":{"paths":{"mapped":["./src"],"twice":["../twice/src"]}},"files":["src/index.ts"]}',
      "packages/twice/tsconfig.json":
        '{"compilerOptions":{"paths":{"twice":["./src/other"]}},"files":["src/index.ts"]}',
      // Says the same as the one it extends, and is not asked again.
      "packages/twice/tsconfig.again.json":
        '{"extends":"../mapped/tsconfig.json","files":["src/index.ts"]}',
      // The output settings of a config that only checks; a file of the
      // package imports it by its own name, which `node` does not allow.
      ...lib("checked", "./dist/index.js", ["index.ts"]),
      "packages/checked/tsconfig.json":
        '{"compilerOptions":{"rootDir":"src","outDir":"dist","declaration":true,"noEmit":true},"files":["src/index.ts"]}',
      "packages/checked/test/tsconfig.json":
        '{"compilerOptions":{"module":"ESNext","moduleResolution":"node"}}',
      "packages/checked/test/own.ts": 'import { open } from "checked"; open();',
      // Two configs that only check, and disagree on what the output is of.
      ...lib("apart", "./dist/index.js", ["index.ts", "../examples/index.ts"]),
      "packages/apart/tsconfig.json":
        '{"compilerOptions":{"rootDir":"./src","outDir":"dist","declaration":true,"noEmit":true},"include":["src"]}',
      "packages/apart/examples/tsconfig.json":
        '{"extends":"../tsconfig.json","compilerOptions":{"rootDir":"."},"include":["."]}',
      // Which of two files a package's own name is, as the code loads it.
      "packages/both/package.json":
        '{"name":"both","exports":{".":{"import":"./esm.mjs","require":"./index.js"}}}',
      "packages/both/esm.mjs": "export function open() {}",
      "packages/both/index.js":
        "function open() {}\nmodule.exports = { open };",
      "packages/both/test/tsconfig.json":
        '{"compilerOptions":{"module":"commonjs","moduleResolution":"node","allowJs":true}}',
      "packages/both/test/required.js":
        'const { open } = require("both"); open();',
      "packages/both/test/compiled.ts": 'import { open } from "both"; open();',
      "packages/both/modules/tsconfig.json":
        '{"compilerOptions":{"module":"esnext","moduleResolution":"node"}}',
      "packages/both/modules/own.ts": 'import { open } from "both"; open();',
      "use.ts": [
        "conditions",
        "conditions/web",
        "mapped",
        "twice",
        "checked",
        "apart",
      ]
        .map(
          (name, at) => `import { open as o${at} } from "${name}"; o${at}();`,
        )
        .join("\n"),
    },
    async (graph, report) => {
      clean(report);
      assert.equal(graphWork.counts["typescript.namedSources"], 7);
      const target = (file, name) => {
        const call = graph.link(file, name, "calls");
        return call.resolution === "resolved" ? graph.target(call) : null;
      };
      assert.deepEqual(
        [0, 1, 2, 3, 4, 5].map((at) => target("use.ts", `o${at}`)),
        [
          "packages/conditions/src/index.ts#open",
          null,
          "packages/mapped/src/index.ts#open",
          null,
          "packages/checked/src/index.ts#open",
          null,
        ],
      );
      assert.deepEqual(
        ["test/required.js", "test/compiled.ts", "modules/own.ts"].map((file) =>
          target(`packages/both/${file}`, "open"),
        ),
        ["index.js", "index.js", "esm.mjs"].map(
          (file) => `packages/both/${file}#open`,
        ),
      );
      assert.equal(
        target("packages/checked/test/own.ts", "open"),
        "packages/checked/src/index.ts#open",
      );
      assert.equal(target("internal.ts", "hidden"), null);
      assert.deepEqual(graph.link("use.ts", "o2", "calls").data.assumes, [
        "ts-unbuilt-entry-is-compiler-emit",
      ]);
      // Linked under a name that is not its own: inside it, only that one leads
      // to its `exports`.
      await graph.write("app/use.ts", 'import { open } from "alias"; open();');
      await mkdir(join(graph.root, "app/node_modules"));
      await symlink(
        "../../packages/conditions",
        join(graph.root, "app/node_modules/alias"),
        "dir",
      );
      clean(await graph.reindex());
      assert.equal(
        target("app/use.ts", "open"),
        "packages/conditions/src/index.ts#open",
      );
    },
  );
});

test("a build config that states an entry's file and its source leads to it", async () => {
  const stated = (input, file) =>
    `import { resolve } from "node:path";\nimport { shared } from "./shared.config.js";\nexport default tool([{ ...shared, input: ${input}, output: [{ file: ${file}, banner: read("x.js") }], plugins: [Promise.resolve(), ["a", "b"].join()], sourcemap: !process.env.CI }]);`;
  const lib = (name, files) => [
    [
      `packages/${name}/package.json`,
      JSON.stringify({ name, exports: "./dist/main.js" }),
    ],
    [`packages/${name}/shared.config.js`, "export const shared = { a: 'b' };"],
    ...["src/one.ts", "src/two.ts", "src/main.ts"].map((file) => [
      `packages/${name}/${file}`,
      "export function open() {}",
    ]),
    ...Object.entries(files).map(([file, text]) => [
      `packages/${name}/${file}`,
      text,
    ]),
  ];
  const here = 'resolve(import.meta.dirname, "dist/main.js")';
  const config = (text) => ({ "tool.config.js": `export default ${text};` });
  const stating = {
    stated: {
      "tool.config.js": stated('"src/one.ts"', here),
      "src/one.ts":
        "export function open() {}\nexport interface Has<R> { one: R }\n",
    },
    pattern: {
      "tool.config.js":
        'import { resolve } from "node:path";\nconst here = import.meta.dirname;\nexport default { input: { main: resolve(here, "src/one.ts"), other: "src/two.ts" }, output: { dir: "dist", names: "[name].js" } };',
    },
    // A later property replaces an earlier one.
    replaced: {
      "tool.config.js":
        'const base = tool({ input: "src/main.ts", file: "dist/main.js" });\nexport default { ...base, input: "src/two.ts" };',
    },
  };
  const file = 'output: { file: "dist/main.js" }';
  const main = 'entry: "src/main.ts"';
  const silent = {
    // Computed, or found by a pattern.
    computed: { "tool.config.js": stated("find()", here) },
    nested: config(`{ build: { entry: find() }, test: { ${main} }, ${file} }`),
    beside: config(
      '{ input: ["src/one.ts", find()], output: { file: "dist/main.js" } }',
    ),
    found: {
      "tool.config.js": stated('["src/main.ts", "src/*.ts"]', here),
    },
    twice: {
      "a.config.js": stated('"src/one.ts"', here),
      "b.config.js": stated('"src/two.ts"', here),
    },
    several: {
      "tool.config.js": stated('["src/one.ts", "src/two.ts"]', here),
    },
    unextended: config(
      '{ input: ["src/one.ts", "src/two"], output: { file: "dist/main.js" } }',
    ),
    // How the output is called in a folder, no object says.
    folder: config(`{ ${main}, outDir: "dist" }`),
    elsewhere: config(
      '{ entry: { main: "src/one.ts" }, output: { path: "lib", filename: "[name].js" }, server: { from: "./dist" } }',
    ),
    // Not the source, and not the output.
    made: config(
      '{ input: "src/made.js", helper: "src/one.ts", output: { file: "dist/main.js" } }',
    ),
    listed: config('{ input: "src/one.ts", external: ["./dist/main.js"] }'),
    // The object is not what the config gives, or not all of it.
    changed: {
      "tool.config.js": `const config = { ${main}, file: "dist/main.js" };\nconfig.entry = "src/two.ts";\nexport default config;`,
    },
    pushed: {
      "tool.config.js": `const entry = ["src/main.ts"];\nentry.push("src/two.ts");\nexport default { entry, file: "dist/main.js" };`,
    },
    assigned: config(`Object.assign({}, { ${main}, file: "dist/main.js" })`),
    merged: config(`merge({ ${main}, file: "dist/main.js" }, other)`),
    either: config(
      `(env) => { if (env) return { ${main}, file: "dist/main.js" }; return {}; }`,
    ),
    hidden: {
      "tool.config.js": `const entry = "src/main.ts";\nexport default (entry) => ({ entry, file: "dist/main.js" });`,
    },
  };
  const names = Object.keys(stating);
  const open = Object.keys(silent);
  await project(
    Object.fromEntries([
      ["package.json", '{"workspaces":["packages/*"],"type":"module"}'],
      ...Object.entries({ ...stating, ...silent }).flatMap(([name, files]) =>
        lib(name, files),
      ),
      // Its interface is extended.
      [
        "again.ts",
        'import "stated";\ndeclare module "stated" { interface Has<R> { again: R } }',
      ],
      // Such a name handed to a function without a type for it.
      [
        "hand.ts",
        'import { open } from "folder";\nfunction run(tool) { tool.start(); }\nrun(open);',
      ],
      [
        "make.ts",
        'import { Made } from "placed"; import { two } from "two-alike"; new Made(); two();\nimport { way } from "branches"; import { both, sure } from "stars"; import { later } from "types-first"; import { inner } from "folder-of-it"; import { sided } from "sides"; import { mid, brought } from "passed"; import { rival } from "rivals"; import { deep } from "above"; sided(); mid(); brought(); rival(); deep(); way(); both(); sure(); later(); inner();\nimport type { later as typed } from "types-first"; typed(); function own() {} (later ?? own)(); later()();',
      ],
      // The output folder before the source's whole path; two sources that it can be; the branch of an import, not that
      // of a `require`; two `export *` with one name; declarations whose
      // name no source has; and a source that is a folder's index. Then a
      // source of another condition; a name passed on from two; a folder's
      // index beside a test of the same path; and a source named above.
      ...[
        ["placed", "./dist/src/made.js", "src/made.ts", "export class Made {}"],
        [
          "two-alike",
          "./dist/two.js",
          "src/two.ts",
          "export function two() {}",
        ],
        [
          "branches",
          {
            import: { source: "./src/esm.ts", default: "./dist/esm.js" },
            require: "./src/cjs.cts",
          },
          "src/esm.ts",
          "export function way() {}",
        ],
        [
          "folder-of-it",
          { source: "./src/diff/index.ts", default: "./dist/diff.js" },
          "src/diff/index.ts",
          "export function inner() {}",
        ],
        [
          "stars",
          "./dist/index.js",
          "src/index.ts",
          'export * from "./a.js"; export * from "./b.js"; export { sure } from "./b.js";',
        ],
        [
          "types-first",
          { types: "./dist/index.d.ts", default: "./dist/main.js" },
          "src/main.ts",
          "export function later() {}",
        ],
      ].flatMap(([name, exports, file, text]) => [
        [`packages/${name}/package.json`, JSON.stringify({ name, exports })],
        [`packages/${name}/${file}`, text],
      ]),
      ...[
        [
          "sides",
          {
            browser: "./src/browser/index.ts",
            node: {
              development: "./src/server.ts",
              default: "./dist/node/index.js",
            },
          },
          ["src/browser/index.ts", "src/server.ts"],
          "export function sided() {}",
        ],
        [
          "passed",
          "./dist/index.js",
          ["src/index.ts"],
          'import { brought } from "./mid.js"; export { mid } from "./mid.js"; export { brought };',
        ],
        [
          "rivals",
          "./dist/diff.js",
          ["src/diff/index.ts", "test/diff.ts"],
          "export function rival() {}",
        ],
        [
          "above",
          {
            source: "./src/public/index.ts",
            import: { types: "./dist/index.d.ts", default: "./dist/index.js" },
          },
          ["src/public/index.ts"],
          "export function deep() {}",
        ],
      ].flatMap(([name, exports, files, text]) => [
        [`packages/${name}/package.json`, JSON.stringify({ name, exports })],
        ...files.map((file) => [`packages/${name}/${file}`, text]),
      ]),
      [
        "packages/passed/src/mid.ts",
        'export * from "./a.js"; export * from "./b.js";',
      ],
      [
        "packages/passed/src/a.ts",
        "export function mid() {} export function brought() {}",
      ],
      [
        "packages/passed/src/b.ts",
        "export function mid() {} export function brought() {}",
      ],
      ["packages/two-alike/lib/two.ts", "export function two() {}"],
      ["packages/branches/src/cjs.cts", "export function way() {}"],
      ["packages/branches/test/esm.ts", "export function way() {}"],
      ...["a", "b"].map((name) => [
        `packages/stars/src/${name}.ts`,
        "export function both() {} export function sure() {}",
      ]),
      [
        "use.ts",
        [...names, ...open]
          .map(
            (name) => `import { open as ${name} } from "${name}"; ${name}();`,
          )
          .join("\n"),
      ],
    ]),
    async (graph, report) => {
      clean(report);
      const own = graph.link("again.ts", "R", "references");
      assert.equal(own.data.localBinding?.name, "R");
      const calls = (each) =>
        each.map((name) => graph.link("use.ts", name, "calls"));
      const found = calls(names);
      assert.deepEqual(
        found.map((link) => graph.target(link)),
        [
          "packages/stated/src/one.ts#open",
          "packages/pattern/src/one.ts#open",
          "packages/replaced/src/two.ts#open",
        ],
      );
      assert.deepEqual(found[0].data.assumes, [
        "ts-unbuilt-entry-is-stated-by-build",
      ]);
      const handed = graph.link("hand.ts", "start", "calls").data;
      assert.deepEqual(
        [handed.reason, handed.callers],
        ["any-receiver", undefined],
      );
      assert.deepEqual(
        graphStore
          .linksForFile(graph.store, "make.ts")
          .filter(({ kind }) => kind === "calls")
          .flatMap(({ targetName, data }) =>
            data.reason === "named-by-package-entry"
              ? [[targetName, ...data.targets.map(({ file }) => file)]]
              : [],
          ),
        // Only the name itself, called: not what it gives, nor a choice.
        [
          ["Made", "packages/placed/src/made.ts"],
          ["deep", "packages/above/src/public/index.ts"],
          ["way", "packages/branches/src/esm.ts"],
          ["sure", "packages/stars/src/b.ts"],
          ["later", "packages/types-first/src/main.ts"],
          ["inner", "packages/folder-of-it/src/diff/index.ts"],
          ["later", "packages/types-first/src/main.ts"],
        ],
      );
      for (const link of calls(open))
        assert.deepEqual(
          [link.resolution, link.data.reason, link.data.targets],
          [
            "unresolved",
            "named-by-package-entry",
            // What the source of that name exports: possible, not proven.
            [
              {
                file: `packages/${link.targetName}/src/main.ts`,
                key: "function:open",
              },
            ],
          ],
          link.targetName,
        );
    },
  );
});

test("only configured output directories establish that a workspace entry needs building", async () => {
  await project(
    {
      "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
      "packages/pkg/package.json": JSON.stringify({
        name: "demo",
        exports: {
          "./manual": "./lib/false-build.js",
          "./built": "./generated/output.js",
        },
      }),
      "packages/pkg/tsconfig.json": JSON.stringify({
        compilerOptions: { outDir: "generated" },
      }),
      "packages/pkg/lib/source.ts": "export const source = 1;",
      "use.ts": 'import "demo/manual"; import "demo/built";',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.link("use.ts", '"demo/manual"', "imports").data.reason,
        "workspace-entry-unavailable",
      );
      assert.equal(
        graph.link("use.ts", '"demo/built"', "imports").data.reason,
        "workspace-build-output-missing",
      );
    },
  );
});
