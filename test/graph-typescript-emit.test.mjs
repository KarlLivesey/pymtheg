// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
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

test("the importer selects source conditions and existing outputs before considering emit proofs", async () => {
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
      "packages/lib/dist/index.d.ts": "export declare function open(): number;",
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
        ["ordinary", "dist/index.d.ts"],
        ["dev", "src/development.ts"],
      ]) {
        const call = graph.link(`packages/${folder}/use.ts`, "open", "calls");
        assert.equal(graph.target(call), `packages/lib/${target}#open`);
        assert.equal(call.data.unbuiltEntry, undefined);
      }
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
      await graph.write(
        "src/a.ts",
        `import data from "../package.json"; ${plain} void data;`,
      );
      clean(await graph.reindex());
      assert.equal(open().resolution, "unresolved");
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
