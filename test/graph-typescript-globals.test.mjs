// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.mjs";

const libraryTarget = (link) => {
  assert.equal(
    link.resolution,
    "library",
    `${link.targetName} ${JSON.stringify(link.data)}`,
  );
  assert.equal(link.libraries.length, 1);
  const target = { ...link.libraries[0] };
  delete target.id;
  return target;
};

test("an expected missing global type package keeps overlapping runtime declarations open; another missing one withholds globals", async () => {
  const source = `console.log('x'); setTimeout(() => {}, 1);
    const urlValue = new URL('https://example.test'); urlValue.toString();
    const init: RequestInit = {}; new Response().json(); fetch('https://example.test', init);
    const stream = new ReadableStream(); stream.getReader();
    const channel = new MessageChannel(); channel.port2.postMessage('x');
    navigator.vibrate(500); performance.now(); new TextEncoder().encode('x');
    declare const canvas: HTMLCanvasElement;
    declare const context: CanvasRenderingContext2D;
    context.drawImage(canvas, 0, 0);
    const values = [1]; values.map(String); Promise.resolve(); JSON.parse('{}');`;
  await project(
    {
      "manifest/package.json": '{"devDependencies":{"@types/node":"^24"}}',
      "manifest/use.ts": source,
      "options/tsconfig.json":
        '{"compilerOptions":{"target":"es2022","types":["node"]},"files":["use.ts"]}',
      "options/use.ts": source,
      "reference/tsconfig.json":
        '{"compilerOptions":{"target":"es2022","types":[]},"files":["use.ts"]}',
      "reference/use.ts": '/// <reference types="node" />\n' + source,
      "other/package.json": '{"devDependencies":{"@types/node":"^24"}}',
      "other/tsconfig.json":
        '{"compilerOptions":{"target":"es2022","types":["node","app-env/client"]},"files":["use.ts"]}',
      "other/use.ts": source,
      "other-browser/tsconfig.json":
        '{"compilerOptions":{"target":"es2022","types":["app-env/client"]},"files":["use.ts"]}',
      "other-browser/use.ts": source,
      "browser/package.json": '{"devDependencies":{"@types/node":"^24"}}',
      "browser/tsconfig.base.json":
        '{"compilerOptions":{"target":"es2022","types":[]}}',
      "browser/tsconfig.json":
        '{"extends":"./tsconfig.base.json","files":["use.ts"]}',
      "browser/use.ts": source,
      "web/tsconfig.json":
        '{"compilerOptions":{"target":"es2022"},"files":["use.ts"]}',
      "web/use.ts": source,
    },
    async (graph, report) => {
      clean(report);
      for (const root of ["manifest", "options", "reference"]) {
        const file = root + "/use.ts";
        for (const [name, node] of [
          ["log", "console"],
          ["setTimeout", "timers"],
          ["URL", "url"],
          ["fetch", "globals"],
          ["toString", "url"],
          ["now", "perf_hooks"],
          ["encode", "util"],
          ["postMessage", "worker_threads"],
        ]) {
          const call = graph.link(file, name, "calls");
          assert.equal(call.resolution, "ambiguous");
          assert.deepEqual(
            call.libraries.map(({ unit }) => unit).sort(),
            ["dom", node].sort(),
          );
        }
        for (const [text, kind, dom, node] of [
          ["RequestInit", "references", "RequestInit", "RequestInit"],
          ["json", "calls", "Body.prototype.json", "Response.prototype.json"],
          [
            "getReader",
            "calls",
            "ReadableStream.prototype.getReader",
            "ReadableStream.prototype.getReader",
          ],
        ]) {
          const link = graph.link(file, text, kind);
          assert.equal(link.resolution, "ambiguous");
          assert.deepEqual(
            link.libraries
              .map(({ ecosystem, symbol }) => [ecosystem, symbol])
              .sort(),
            [
              ["dom", dom],
              ["node", node],
            ],
          );
          if (text === "getReader")
            assert.equal(
              link.libraries.find(({ ecosystem }) => ecosystem === "node").unit,
              "stream/web",
            );
        }
        const member = graph.link(file, "vibrate", "calls");
        assert.equal(member.resolution, "unresolved");
        assert.equal(member.data.reason, "missing-global-types");
        for (const name of ["map", "resolve", "parse"])
          assert.equal(
            libraryTarget(graph.link(file, name, "calls")).unit,
            "es",
          );
      }
      for (const root of ["browser", "web"])
        for (const name of [
          "log",
          "setTimeout",
          "json",
          "getReader",
          "drawImage",
        ])
          assert.equal(
            libraryTarget(graph.link(root + "/use.ts", name, "calls")).unit,
            "dom",
          );
      // A requested type entry that is missing may declare or merge into
      // any global: every global answer is withheld.
      for (const root of ["other", "other-browser"])
        for (const name of ["log", "setTimeout", "json", "drawImage", "map"])
          assert.equal(
            graph.link(root + "/use.ts", name, "calls").data.reason,
            "missing-global-types",
          );
    },
  );
});

test("Node runtime evidence in a JavaScript file keeps shared globals open", async () => {
  const shared = "console.log('start'); setTimeout(() => {}, 10);\n";
  await project(
    {
      "package.json": '{"dependencies":{"lit":"^3.0.0"}}',
      "scripts/release.js":
        shared +
        "const fs = require('fs'); console.info(fs.readFileSync('x', 'utf8'));",
      "scripts/check.mjs":
        shared +
        "import { execSync } from 'node:child_process'; execSync('git status');",
      "scripts/hashbang.js": "#!/usr/bin/env node\n" + shared,
      "scripts/working-directory.js": shared + "process.cwd();",
      "scripts/directory.js": shared + "const current = __dirname;",
      "scripts/colors.cjs": shared + "require('picocolors');",
      "scripts/computed.cjs": shared + "require(packageName);",
      "commonjs/package.json": '{"type":"commonjs"}',
      "commonjs/colors.js": shared + "require('picocolors');",
      "commonjs/shadowed/tsconfig.json":
        '{"compilerOptions":{"allowJs":true},"files":["script.cjs"]}',
      "commonjs/shadowed/script.cjs":
        shared + "function use(require) { require('picocolors'); }",
      "commonjs/esm/package.json": '{"type":"module"}',
      "commonjs/esm/tsconfig.json":
        '{"compilerOptions":{"module":"esnext","moduleResolution":"bundler","allowJs":true},"files":["colors.js"]}',
      "commonjs/esm/colors.js": shared + "require('picocolors'); export {};",
      "browser/tsconfig.json":
        '{"compilerOptions":{"allowJs":true},"files":["script.js"]}',
      "browser/script.js":
        shared + "export {}; const process = {cwd() {}}; process.cwd();",
      "polyfill/package.json": '{"dependencies":{"path":"^0.12.0"}}',
      "polyfill/tsconfig.json":
        '{"compilerOptions":{"allowJs":true},"files":["browser.js"]}',
      "polyfill/browser.js":
        shared + "import * as path from 'path'; path.join('a', 'b');",
    },
    async (graph, report) => {
      clean(report);
      for (const path of [
        "scripts/release.js",
        "scripts/check.mjs",
        "scripts/hashbang.js",
        "scripts/working-directory.js",
        "scripts/directory.js",
        "scripts/colors.cjs",
        "scripts/computed.cjs",
        "commonjs/colors.js",
      ])
        for (const [name, unit] of [
          ["log", "console"],
          ["setTimeout", "timers"],
        ]) {
          const link = graph.link(path, name, "calls");
          assert.equal(link.resolution, "ambiguous", path + " " + name);
          assert.deepEqual(
            link.libraries.map(({ unit }) => unit).sort(),
            ["dom", unit].sort(),
          );
        }
      assert.equal(
        libraryTarget(graph.link("scripts/release.js", "readFileSync", "calls"))
          .symbol,
        "readFileSync",
      );
      for (const path of [
        "browser/script.js",
        "polyfill/browser.js",
        "commonjs/shadowed/script.cjs",
        "commonjs/esm/colors.js",
      ])
        assert.equal(
          libraryTarget(graph.link(path, "log", "calls")).unit,
          "dom",
        );
    },
  );
});

test("require in a JavaScript package without a type field supplies Node evidence", async () => {
  const shared = "console.log('start'); setTimeout(() => {}, 10);";
  await project(
    {
      "package.json": "{}",
      "direct/tsconfig.json": '{"files":["entry.js"]}',
      "direct/entry.js": "require('./dep.cjs'); " + shared,
      "direct/dep.cjs": "module.exports = {};",
      "parenthesised/tsconfig.json": '{"files":["entry.js"]}',
      "parenthesised/entry.js": "(require)('./dep.cjs'); " + shared,
      "parenthesised/dep.cjs": "module.exports = {};",
    },
    async (graph, report) => {
      clean(report);
      for (const file of ["direct/entry.js", "parenthesised/entry.js"])
        for (const name of ["log", "setTimeout"]) {
          const link = graph.link(file, name, "calls");
          assert.equal(link.resolution, "ambiguous");
          assert.deepEqual(
            link.libraries.map(({ ecosystem }) => ecosystem).sort(),
            ["dom", "node"],
          );
        }
    },
  );
});

test("Node evidence from sibling files and missing package types applies to the compiler program", async () => {
  const shared = "new URL('https://example.test'); structuredClone({});";
  const isolated =
    '{"compilerOptions":{"types":[]},"files":["browser.ts","entry.ts"]}';
  const importVite = "import { build } from 'vite'; export { build };";
  await project(
    {
      "missing/package.json":
        '{"devDependencies":{"@types/node":"^24","vite":"^8"}}',
      "missing/tsconfig.json": isolated,
      "missing/entry.ts": importVite,
      "missing/browser.ts": shared,
      "twin/tsconfig.json": isolated,
      "twin/entry.ts": importVite,
      "twin/browser.ts": shared,
      "captured/package.json":
        '{"devDependencies":{"@types/node":"^24","vite":"^8"}}',
      "captured/tsconfig.json":
        '{"compilerOptions":{"types":[],"paths":{"vite":["./vite.d.ts"]}},"files":["browser.ts","entry.ts"]}',
      "captured/entry.ts": importVite,
      "captured/browser.ts": shared,
      "captured/vite.d.ts": "export declare function build(): void;",
      "referenced/tsconfig.json":
        '{"compilerOptions":{"types":[],"paths":{"vite":["./vite.d.ts"]}},"files":["browser.ts","entry.ts"]}',
      "referenced/entry.ts": importVite,
      "referenced/browser.ts": shared,
      "referenced/vite.d.ts":
        '/// <reference types="node" />\nexport declare function build(): void;',
      "runtime/tsconfig.json": isolated,
      "runtime/entry.ts":
        "import { readFileSync } from 'node:fs'; export { readFileSync };",
      "runtime/browser.ts": shared,
      "bun/tsconfig.json":
        '{"compilerOptions":{"allowJs":true},"files":["script.js"]}',
      "bun/script.js": "#!/usr/bin/env bun\n" + shared,
      "deno/tsconfig.json":
        '{"compilerOptions":{"allowJs":true},"files":["script.js"]}',
      "deno/script.js": "#!/usr/bin/env deno\n" + shared,
    },
    async (graph, report) => {
      clean(report);
      for (const root of ["missing", "referenced", "runtime"])
        for (const name of ["URL", "structuredClone"])
          assert.deepEqual(
            graph
              .link(root + "/browser.ts", name, "calls")
              .libraries.map(({ ecosystem }) => ecosystem)
              .sort(),
            ["dom", "node"],
          );
      for (const root of ["twin", "captured"])
        assert.equal(
          libraryTarget(graph.link(root + "/browser.ts", "URL", "calls")).unit,
          "dom",
        );
      for (const root of ["bun", "deno"])
        assert.equal(
          graph.link(root + "/script.js", "URL", "calls").data.reason,
          "missing-global-types",
        );
    },
  );
});
