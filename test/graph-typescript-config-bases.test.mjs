// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./graph-typescript-fixture.ts";
import * as graphStore from "../dist/graph/store.js";

// Round 4: an uncaptured base config never yields a confident link. A
// base the extends chain names in the checkout is captured and read.
const incomplete = (graph, file, at, kind) => {
  const found = graph.link(file, at, kind);
  assert.equal(found.resolution, "unresolved", `${at} ${kind}`);
  assert.equal(found.data.reason, "incomplete-config", `${at} ${kind}`);
  return found;
};
test("settings from a base config the extends chain names: paths alias", async () => {
  await project(
    {
      // A key may be spelt with an escape.
      "tsconfig.json": JSON.stringify({
        extends: "./base.json",
        compilerOptions: { baseUrl: "." },
      }).replace("extends", "\\u0065xtends"),
      "base.json": JSON.stringify({
        compilerOptions: { paths: { service: ["right.ts"] } },
        files: ["use.ts", "right.ts", "service.ts"],
      }),
      // The base above the checkout must not inherit the local base's
      // aliases or file list, which would exclude this nested source.
      "nested/tsconfig.json": JSON.stringify({ extends: "../../base.json" }),
      "nested/use.ts": 'import { run } from "service"; run();',
      "service.ts": "export function run() {}\n",
      "right.ts": "export function run() {}\n",
      "use.ts":
        'import { run } from "service";\nrun();\nfunction own() {}\nown();\n',
    },
    async (graph, report) => {
      assert.ok(!report.partial.includes("use.ts"));
      assert.ok(report.partial.includes("nested/use.ts"));
      incomplete(graph, "nested/use.ts", "run", "calls");
      assert.equal(
        graph.target(graph.link("use.ts", "run", "calls")),
        "right.ts#run",
      );
      assert.equal(
        graph.target(graph.link("use.ts", "own", "calls")),
        "use.ts#own",
      );
    },
  );
});

test("settings from a base config the extends chain names: workspace packages shadowed by paths", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        private: true,
        workspaces: ["packages/*"],
      }),
      "base.json": JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@core/*": ["./app/src/core/*"] },
        },
      }),
      "app/tsconfig.json": JSON.stringify({
        extends: "../base.json",
        include: ["src"],
      }),
      "app/src/config.ts": "export function load() {}\n",
      "app/src/core/util.ts": "export function util() {}\n",
      "app/src/use.ts":
        'import { load } from "config";\nload();\nimport { util } from "@core/util";\nutil();\n',
      "packages/config/package.json": JSON.stringify({
        name: "config",
        main: "./index.ts",
      }),
      "packages/config/index.ts": "export function load() {}\n",
      "packages/util/package.json": JSON.stringify({
        name: "@core/util",
        main: "./index.ts",
      }),
      "packages/util/index.ts": "export function util() {}\n",
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("app/src/use.ts", "util", "calls")),
        "app/src/core/util.ts#util",
      );
      assert.equal(
        graph.target(graph.link("app/src/use.ts", "load", "calls")),
        "packages/config/index.ts#load",
      );
    },
  );
});

test("settings from an uncaptured base config: a package base", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        extends: "@company/tsconfig/base.json",
        compilerOptions: { baseUrl: "." },
      }),
      "service.ts": "export function run() {}\n",
      "use.ts": 'import { run } from "service";\nrun();\n',
    },
    async (graph) => {
      incomplete(graph, "use.ts", "run", "calls");
      incomplete(graph, "use.ts", '"service"', "imports");
    },
  );
});

test("settings from a base config the extends chain names: moduleResolution", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/pkg/package.json": JSON.stringify({
        name: "pkg",
        main: "./legacy.ts",
        exports: { ".": "./modern.ts" },
      }),
      "packages/pkg/legacy.ts": "export function go() {}\n",
      "packages/pkg/modern.ts": "export function go() {}\n",
      "app/package.json": JSON.stringify({
        name: "app",
        exports: { "./feature": "./build/feature.js" },
        imports: { "#feature": "./build/feature.js" },
      }),
      "app/tsconfig.json": JSON.stringify({
        extends: "./base.json",
        include: ["*.ts"],
      }),
      "app/base.json": JSON.stringify({
        compilerOptions: {
          moduleResolution: "bundler",
          module: "esnext",
          rootDir: ".",
          outDir: "build",
        },
      }),
      "app/feature.ts": "export function work() {}\n",
      "app/use.ts": [
        'import { go } from "pkg";',
        'import { work } from "app/feature";',
        'import { work as local } from "#feature";',
        "go(); work(); local();",
      ].join("\n"),
      "base.json": '{"compilerOptions":{"composite":true,"module":"NodeNext"}}',
      "lib/tsconfig.json": JSON.stringify({
        extends: "../base.json",
        compilerOptions: { outDir: "nested/dist" },
        include: ["**/*.ts"],
      }),
      "lib/package.json": '{"imports":{"#task":"./nested/dist/task.js"}}',
      "lib/task.ts": "export function task() {}",
      "lib/use.ts": 'import { task } from "#task"; task();',
      // The same output path cannot map through a config outside this package.
      "lib/nested/package.json": '{"imports":{"#task":"./dist/task.js"}}',
      "lib/nested/use.ts": 'import { task } from "#task"; task();',
    },
    async (graph) => {
      assert.equal(
        graph.target(graph.link("app/use.ts", "go", "calls")),
        "packages/pkg/modern.ts#go",
      );
      for (const name of ["work", "local"])
        assert.equal(
          graph.target(graph.link("app/use.ts", name, "calls")),
          "app/feature.ts#work",
        );
      assert.equal(
        graph.target(graph.link("lib/use.ts", "task", "calls")),
        "lib/task.ts#task",
      );
      assert.equal(
        graph.link("lib/nested/use.ts", "task", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("a tied file records its tied configs and no single project", async () => {
  await project(
    {
      "tsconfig.a.json": JSON.stringify({ include: ["src"] }),
      "tsconfig.b.json": JSON.stringify({ include: ["src"] }),
      "src/a.ts": "export const a = 1;\n",
    },
    async (graph) => {
      const data = graphStore.getFile(graph.store, "src/a.ts").result.data;
      assert.deepEqual(data.projects, ["tsconfig.a.json", "tsconfig.b.json"]);
      assert.equal("project" in data, false);
    },
  );
});

for (const [label, text] of [
  ["an array", "[1, 2]"],
  ["null", "null"],
  ["unparsable", "{ broken"],
])
  test(`a sibling config whose root is ${label} never fails a healthy config's files`, async () => {
    await project(
      {
        "tsconfig.json": JSON.stringify({
          files: [],
          references: [
            { path: "./tsconfig.web.json" },
            { path: "./tsconfig.tools.json" },
          ],
        }),
        "tsconfig.web.json": JSON.stringify({ include: ["web/**/*.ts"] }),
        "tsconfig.tools.json": text,
        "web/a.ts": "export function a() {}\n",
        "web/b.ts": 'import { a } from "./a";\na();\n',
        "tools/build.ts": "export const build = 1;\n",
      },
      async (graph, report) => {
        // Only files no healthy config selects fall back to the broken config.
        assert.deepEqual(report.failed, ["tools/build.ts"]);
        assert.equal(
          graphStore.getFile(graph.store, "web/a.ts").result.data.project,
          "tsconfig.web.json",
        );
        assert.equal(
          graph.target(graph.link("web/b.ts", "a", "calls")),
          "web/a.ts#a",
        );
      },
    );
  });

for (const [key, value] of [
  ["include", 42],
  ["files", "a.ts"],
  ["exclude", { x: 1 }],
])
  test(`a config with a non-array "${key}" is an unreadable selection`, async () => {
    await project(
      {
        "tsconfig.json": JSON.stringify({ [key]: value }),
        "a.ts": "export const a = 1;\n",
      },
      async (graph, report) => {
        assert.deepEqual(report.failed, ["a.ts"]);
        assert.match(
          graphStore.getFile(graph.store, "a.ts").result.diagnostics[0].message,
          new RegExp(`invalid "${key}"`),
        );
      },
    );
  });
