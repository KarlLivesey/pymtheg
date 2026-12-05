// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./graph-typescript-fixture.mjs";
import * as graphStore from "../dist/graph/store.js";

// Round 4: an uncaptured base config never yields a confident link.
const incomplete = (graph, file, at, kind) => {
  const found = graph.link(file, at, kind);
  assert.equal(found.resolution, "unresolved", `${at} ${kind}`);
  assert.equal(found.data.reason, "incomplete-config", `${at} ${kind}`);
  return found;
};
test("settings from an uncaptured base config: paths alias", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        extends: "./base.json",
        compilerOptions: { baseUrl: "." },
      }),
      "base.json": JSON.stringify({
        compilerOptions: { paths: { service: ["right.ts"] } },
      }),
      "service.ts": "export function run() {}\n",
      "right.ts": "export function run() {}\n",
      "use.ts":
        'import { run } from "service";\nrun();\nfunction own() {}\nown();\n',
    },
    async (graph, report) => {
      assert.ok(report.partial.includes("use.ts"));
      const call = incomplete(graph, "use.ts", "run", "calls");
      assert.deepEqual(
        call.data.targets.map((t) => t.file),
        ["service.ts"],
      );
      incomplete(graph, "use.ts", "run", "imports");
      incomplete(graph, "use.ts", '"service"', "imports");
      // A same-file call reached without any import stays definite.
      assert.equal(
        graph.target(graph.link("use.ts", "own", "calls")),
        "use.ts#own",
      );
    },
  );
});

test("settings from an uncaptured base config: workspace packages shadowed by paths", async () => {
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
      for (const at of ["load", "util"]) {
        incomplete(graph, "app/src/use.ts", at, "calls");
        incomplete(graph, "app/src/use.ts", at, "imports");
      }
      incomplete(graph, "app/src/use.ts", '"config"', "imports");
      incomplete(graph, "app/src/use.ts", '"@core/util"', "imports");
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

test("settings from an uncaptured base config: moduleResolution", async () => {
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
      "app/tsconfig.json": JSON.stringify({
        extends: "./base.json",
        include: ["*.ts"],
      }),
      "app/base.json": JSON.stringify({
        compilerOptions: { moduleResolution: "bundler", module: "esnext" },
      }),
      "app/use.ts": 'import { go } from "pkg";\ngo();\n',
    },
    async (graph) => {
      const call = incomplete(graph, "app/use.ts", "go", "calls");
      assert.equal(call.data.targets.length, 1);
      incomplete(graph, "app/use.ts", '"pkg"', "imports");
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
