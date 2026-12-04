// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.mjs";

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
    },
    async (graph, report) => {
      clean(report);
      for (const file of ["use.ts", "packages/app/use.ts"]) {
        const call = graph.link(file, "run", "calls");
        assert.equal(call.resolution, "unresolved");
        assert.equal(call.data.reason, "workspace-build-output-missing");
      }
    },
  );
});

test("a tsup CLI entry can override the manifest entry", async () => {
  await project(
    {
      "package.json": '{"workspaces":["packages/*"],"type":"module"}',
      "packages/lib/package.json": JSON.stringify({
        name: "fixture-library",
        type: "module",
        exports: {
          types: "./generated/public.d.ts",
          default: "./generated/public.js",
        },
        scripts: { build: "tsup src/alternate/index.ts" },
        tsup: {
          entry: { public: "src/public.ts" },
          outDir: "generated",
          format: ["esm"],
          bundle: false,
        },
      }),
      "packages/lib/tsconfig.json":
        '{"compilerOptions":{"rootDir":"src","outDir":"generated","declaration":true},"files":["src/public.ts"]}',
      "packages/lib/src/public.ts": "export function open() {}",
      "packages/lib/src/alternate/index.ts": "export function other() {}",
      "use.ts": 'import { open } from "fixture-library"; open();',
    },
    async (graph, report) => {
      clean(report);
      const call = graph.link("use.ts", "open", "calls");
      assert.equal(call.resolution, "unresolved");
      assert.equal(call.data.reason, "workspace-build-output-missing");
      assert.equal(call.data.assumes, undefined);
    },
  );
});

test("plain builds prove a declaration entry, and visible rollups and rewrites rule out the assumption", async () => {
  const variants = {
    plain: { build: "rm -rf dist && tsc --build tsconfig.build.json" },
    bundled: {
      build: "tsc -p tsconfig.build.json && api-extractor run --local",
    },
    generated: { build: "dts-bundle-generator src/index.ts" },
    rollup: { build: "rollup -c" },
    wrapped: { build: "wireit" },
    rewritten: {
      build: "tsc -p tsconfig.build.json",
      postbuild: "node rewrite.mjs",
    },
    packed: {
      build: "tsc -p tsconfig.build.json",
      prepack: "node rewrite.mjs",
    },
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
          [`packages/${name}/src/index.ts`, "export function open() {}"],
        ]),
      ),
      "packages/bundled/src/index.ts":
        "/** @internal */ export function open() {}",
      "packages/bundled/api-extractor.json":
        '{"mainEntryPointFilePath":"<projectFolder>/dist/index.d.ts","dtsRollup":{"enabled":true,"publicTrimmedFilePath":"<projectFolder>/dist/index.d.ts"}}',
      "packages/rollup/rollup.config.mjs":
        'import dts from "rollup-plugin-dts"; export default { input: "src/index.ts", plugins: [dts()] };',
      "packages/wrapped/package.json":
        '{"name":"wrapped","types":"./dist/index.d.ts","scripts":{"build":"wireit"},"wireit":{"build":{"command":"tsc -b","output":["dist/**"]}}}',
      "packages/rewritten/rewrite.mjs":
        'import { writeFileSync } from "node:fs"; writeFileSync("dist/index.d.ts", "export declare function other(): void;");',
      "packages/packed/rewrite.mjs":
        'import { writeFileSync } from "node:fs"; writeFileSync("dist/index.d.ts", "export declare function other(): void;");',
      "use.ts": Object.keys(variants)
        .map((name) => `import { open as ${name} } from "${name}"; ${name}();`)
        .join("\n"),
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
      // C-46: no compiler proof, but a stated convention names the source,
      // assumption-marked; a rewrite of the output still rules it out.
      const outcome = (name) => {
        const call = graph.link("use.ts", name, "calls");
        return call.resolution === "resolved"
          ? [graph.target(call), call.data.assumes]
          : [call.resolution, call.data.reason, call.data.assumes];
      };
      assert.deepEqual(
        Object.fromEntries(
          [
            "bundled",
            "generated",
            "rollup",
            "wrapped",
            "rewritten",
            "packed",
          ].map((name) => [name, outcome(name)]),
        ),
        {
          // The trimmed roll-up drops the @internal `open`: withheld.
          bundled: ["unresolved", "workspace-build-output-missing", undefined],
          // dts-bundle-generator runs and has no readable config: its
          // roll-up could drop what the twin names (C-46 review 3).
          generated: [
            "unresolved",
            "workspace-build-output-missing",
            undefined,
          ],
          rollup: [
            "packages/rollup/src/index.ts#open",
            ["ts-unbuilt-entry-is-bundler-entry"],
          ],
          wrapped: [
            "packages/wrapped/src/index.ts#open",
            ["ts-unbuilt-entry-is-src-twin"],
          ],
          rewritten: [
            "unresolved",
            "workspace-build-output-missing",
            undefined,
          ],
          packed: ["unresolved", "workspace-build-output-missing", undefined],
        },
      );
    },
  );
});

test("a visible bundler config must name the mapped source literally", async () => {
  const variants = {
    alternate:
      'export default defineConfig({entry: {index: "src/actual.ts"}, dts: true});',
    opaque:
      "export default defineConfig({entry: {index: chooseEntry()}, dts: true});",
    matching:
      'export default defineConfig({entry: {index: "./src/index.ts"}, dts: true});',
  };
  await project(
    {
      "package.json": '{"workspaces":["packages/*"]}',
      ...Object.fromEntries(
        Object.entries(variants).flatMap(([name, config]) => [
          [
            `packages/${name}/package.json`,
            JSON.stringify({
              name,
              types: "dist/index.d.ts",
              scripts: { build: "tsup" },
            }),
          ],
          [
            `packages/${name}/tsconfig.build.json`,
            '{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"dist"},"files":["src/index.ts"]}',
          ],
          [`packages/${name}/src/index.ts`, "export function run() {}"],
          [`packages/${name}/src/actual.ts`, "export function run() {}"],
          [
            `packages/${name}/tsup.config.ts`,
            `import { defineConfig } from "tsup"; ${config}`,
          ],
        ]),
      ),
      "app.ts": Object.keys(variants)
        .map((name) => `import {run as ${name}} from "${name}"; ${name}();`)
        .join("\n"),
    },
    async (graph, report) => {
      clean(report);
      // C-25 proves neither. C-46: the literal entry list names the source
      // of `dist/index.d.ts` (src/actual.ts); an entry that is not data
      // leaves the src/ twin.
      const alternate = graph.link("app.ts", "alternate", "calls");
      assert.equal(
        graph.target(alternate),
        "packages/alternate/src/actual.ts#run",
      );
      assert.deepEqual(alternate.data.assumes, [
        "ts-unbuilt-entry-is-bundler-entry",
      ]);
      assert.equal(
        alternate.data.unbuiltEntry.config,
        "packages/alternate/tsup.config.ts",
      );
      // An entry that is present but not data could name any source: no
      // twin (C-46 review 3).
      const opaque = graph.link("app.ts", "opaque", "calls");
      assert.equal(graph.target(opaque), null);
      assert.equal(opaque.resolution, "unresolved");
      const call = graph.link("app.ts", "matching", "calls");
      assert.equal(graph.target(call), "packages/matching/src/index.ts#run");
      assert.deepEqual(call.data.assumes, [
        "ts-unbuilt-entry-is-compiler-emit",
      ]);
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
    },
    async (graph, report) => {
      clean(report);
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
