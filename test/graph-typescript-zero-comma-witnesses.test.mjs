// SPDX-License-Identifier: MIT
// C-88: Node-executed witnesses for receivers, sharing and origin direction.
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { graph } from "./zero-comma-fixture.mjs";
test("C-88: Node witnesses require a closed namespace receiver", async (t) => {
  const prefix =
    'function original() { console.log("original"); }\nfunction replacement() { console.log("replacement"); }\n';
  const runtime = 'var runtime = require("runtime");\n';
  const cases = [
    [
      "cached provider alias",
      runtime +
        'var other = require("runtime"); other.jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "direct loader result",
      runtime + 'require("runtime").jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "local method shares this",
      "var obj = { called: original, change() { this.called = replacement; } }; obj.change();\n(0, obj.called)();",
      "(0, obj.called)",
    ],
    [
      "assignment result escapes",
      runtime +
        "var alias; function mutate(x) { x.jsx = replacement; } mutate(alias = runtime);\n(0, runtime.jsx)();",
      "(0, runtime.jsx)",
    ],
    [
      "callable member receiver",
      runtime +
        "function mutate(x) { x.call = replacement; } mutate(runtime.jsx);\n(0, runtime.jsx.call)();\n(0, runtime.jsx)();",
      "(0, runtime.jsx.call)",
      "replacement\noriginal",
    ],
    [
      "namespace method shares this",
      runtime + "runtime.change();\n(0, runtime.jsx)();",
      "(0, runtime.jsx)",
    ],
    [
      "dynamic loader",
      runtime +
        'const name = "runtime"; var other = require(name); other.jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "loader value alias",
      runtime +
        'var load = require; load("runtime").jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "canonical entry alias",
      runtime +
        'var other = require("runtime/index.js"); other.jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "loader cache access",
      runtime +
        'require.cache[require.resolve("runtime")].exports.jsx = replacement;\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "cache alias method receiver",
      runtime +
        'var other = require("runtime"); other.change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "direct loader method receiver",
      runtime + 'require("runtime").change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "module loader method receiver",
      runtime +
        'var other = module.require("runtime"); other.change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "global alias observed through helper",
      runtime +
        "function invoke() { globalThis.leak.change(); } leak = runtime; invoke();\n(0, runtime.jsx)();",
      "(0, runtime.jsx)",
    ],
    [
      "untracked global alias",
      runtime + "leak = runtime; leak.change();\n(0, runtime.jsx)();",
      "(0, runtime.jsx)",
    ],
    [
      "assignment value to opaque method",
      runtime +
        "var alias; function invoke(x) { x.change(); } invoke(alias = runtime);\n(0, runtime.jsx)();",
      "(0, runtime.jsx)",
    ],
    [
      "dynamic loader method receiver",
      runtime +
        'const name = "runtime"; var other = require(name); other.change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "loader alias method receiver",
      runtime +
        'var load = require; var other = load("runtime"); other.change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "createRequire shared cache",
      runtime +
        'const { createRequire } = require("node:module"); const load = createRequire(__filename); var other = load("runtime"); other.change();\n(0, runtime.jsx)();',
      "(0, runtime.jsx)",
    ],
    [
      "computed standard global",
      'const key = "Math"; globalThis[key].max = replacement;\n(0, Math.max)();',
      "(0, Math.max)",
    ],
  ];
  for (const [name, body, site, expected = "replacement"] of cases) {
    await t.test(name, async (sub) => {
      const { at, root, store } = await graph(sub, prefix + body, {
        "node_modules/runtime/index.js":
          'exports.jsx = function original() { console.log("original"); }; exports.change = function change() { this.jsx = function replacement() { console.log("replacement"); }; };',
        "node_modules/runtime/index.d.ts":
          "export declare function jsx(...args: unknown[]): void;\nexport declare function change(): void;\n",
      });
      assert.equal(
        execFileSync(process.execPath, [join(root, "src/main.js")], {
          encoding: "utf8",
        }).trim(),
        expected,
      );
      const stored = at(site);
      assert.equal(
        stored.resolution,
        "unresolved",
        JSON.stringify({
          node: "replacement executed",
          site,
          storedResolution: stored.resolution,
          storedTarget: stored.targetId
            ? store.getSymbol(stored.targetId)?.identity
            : null,
          libraries: stored.libraries?.map((target) => ({
            unit: target.unit,
            symbol: target.symbol,
          })),
          range: stored.range,
        }),
      );
      if (name === "callable member receiver")
        assert.equal(at("(0, runtime.jsx)").resolution, "library");
    });
  }
});

test("C-88: Node witnesses reject reverse sharing origins", async (t) => {
  const shapes = [
    [
      "holder field",
      "const holder = { x: runtime };",
      "(0, holder.x.jsx)",
      "(0, holder.x.jsx)();",
    ],
    [
      "bound holder field",
      "const holder = { x: runtime }; var alias = holder.x;",
      "(0, alias.jsx)",
      "(0, alias.jsx)();",
    ],
    [
      "comma value",
      "var alias = (0, runtime);",
      "(0, alias.jsx)",
      "(0, alias.jsx)();",
    ],
    [
      "destructured array",
      "var [alias] = [runtime];",
      "(0, alias.jsx)",
      "(0, alias.jsx)();",
    ],
    [
      "function result",
      "function get() { return runtime; } var alias = get();",
      "(0, alias.jsx)",
      "(0, alias.jsx)();",
    ],
    [
      "class field",
      "class Holder { x = runtime; } const holder = new Holder();",
      "(0, holder.x.jsx)",
      "(0, holder.x.jsx)();",
    ],
    [
      "JSDoc parameter",
      '/** @param {typeof import("runtime")} x */ function invoke(x) { (0, x.jsx)(); }',
      "(0, x.jsx)",
      "invoke(runtime);",
    ],
  ];
  for (const [name, setup, site, invoke] of shapes) {
    for (const mutation of ["runtime.jsx = replacement;", "mutate(runtime);"]) {
      await t.test(name + " / " + mutation, async (sub) => {
        const source =
          'var runtime = require("runtime");\nfunction replacement() { console.log("replacement"); }\nfunction mutate(x) { x.jsx = replacement; }\n' +
          setup +
          "\n" +
          mutation +
          "\n" +
          invoke;
        const { at, root, store } = await graph(sub, source, {
          "node_modules/runtime/index.js":
            'exports.jsx = function original() { console.log("original"); };',
        });
        assert.equal(
          execFileSync(process.execPath, [join(root, "src/main.js")], {
            encoding: "utf8",
          }).trim(),
          "replacement",
        );
        const stored = at(site);
        assert.equal(
          stored.resolution,
          "unresolved",
          JSON.stringify({
            node: "replacement executed",
            site,
            storedResolution: stored.resolution,
            storedTarget: stored.targetId
              ? store.getSymbol(stored.targetId)?.identity
              : null,
            libraries: stored.libraries?.map((target) => ({
              unit: target.unit,
              symbol: target.symbol,
            })),
            range: stored.range,
          }),
        );
      });
    }
  }
});

test("C-88: a closed direct namespace alias remains positive", async (t) => {
  const { at, root } = await graph(
    t,
    'var runtime = require("runtime");\nvar alias = runtime;\n(0, alias.jsx)();',
    {
      "node_modules/runtime/index.js":
        'exports.jsx = function original() { console.log("original"); };',
    },
  );
  assert.equal(
    execFileSync(process.execPath, [join(root, "src/main.js")], {
      encoding: "utf8",
    }).trim(),
    "original",
  );
  assert.equal(at("(0, alias.jsx)").resolution, "library");
});

test("C-88: a locally shadowed loader is not a namespace origin", async (t) => {
  const source =
    'function replacement() { console.log("replacement"); }\nfunction require(name) { return { jsx: replacement }; }\nvar runtime = require("runtime");\n(0, runtime.jsx)();';
  const { at, root } = await graph(t, source);
  assert.equal(
    execFileSync(process.execPath, [join(root, "src/main.js")], {
      encoding: "utf8",
    }).trim(),
    "replacement",
  );
  assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
});

test("C-88: possible sharing cannot create a namespace origin", async (t) => {
  const source =
    'var runtime = require("runtime");\nfunction replacement() { console.log("replacement"); return {}; }\nfunction make() { return { jsx: replacement }; }\n/** @type {typeof import("runtime")} */ var other = make();\nvar alias = runtime; alias = other;\n(0, other.jsx)();';
  const { at, root } = await graph(t, source, {
    "node_modules/runtime/index.js":
      'exports.jsx = function original() { console.log("original"); return {}; };',
    "node_modules/runtime/index.d.ts":
      "export declare function jsx(...args: unknown[]): object;\n",
  });
  assert.equal(
    execFileSync(process.execPath, [join(root, "src/main.js")], {
      encoding: "utf8",
    }).trim(),
    "replacement",
  );
  assert.equal(at("(0, other.jsx)").resolution, "unresolved");
});

test("C-88: rebinding an alias cannot give a typed parameter a namespace origin", async (t) => {
  const source =
    'var runtime = require("runtime");\nvar get = require("other"); var other = get(); other.change();\n/** @param {typeof import("runtime")} x */ function invoke(x) { var alias = runtime; alias = x; (0, x.jsx)(); }\ninvoke(other);';
  const { at, root } = await graph(t, source, {
    "node_modules/runtime/index.js":
      'exports.jsx = function original() { console.log("original"); }; exports.change = function () { this.jsx = function replacement() { console.log("replacement"); }; };',
    "node_modules/runtime/index.d.ts":
      "export declare function jsx(): void;\nexport declare function change(): void;\n",
    "node_modules/other/package.json":
      '{"name":"other","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/other/index.js":
      'module.exports = function get() { return require("runtime"); };',
    "node_modules/other/index.d.ts":
      "declare function get(): any;\nexport = get;\n",
  });
  assert.equal(
    execFileSync(process.execPath, [join(root, "src/main.js")], {
      encoding: "utf8",
    }).trim(),
    "replacement",
  );
  assert.equal(at("(0, x.jsx)").resolution, "unresolved");
});

test("C-88: duplicate initializers cannot retain a namespace origin", async (t) => {
  for (const binding of [
    'var runtime = require("runtime"); var runtime = make();',
    'var runtime = require("runtime"); var alias = runtime; var alias = make();',
  ]) {
    await t.test(binding, async (sub) => {
      const name = binding.includes("alias") ? "alias" : "runtime";
      const source =
        'function replacement() { console.log("replacement"); return {}; } function make() { return { jsx: replacement }; }\n' +
        binding +
        `\n(0, ${name}.jsx)();`;
      const { at, root } = await graph(sub, source, {
        "node_modules/runtime/index.js":
          'exports.jsx = function original() { console.log("original"); return {}; };',
        "node_modules/runtime/index.d.ts":
          "export declare function jsx(...args: unknown[]): object;\n",
      });
      assert.equal(
        execFileSync(process.execPath, [join(root, "src/main.js")], {
          encoding: "utf8",
        }).trim(),
        "replacement",
      );
      assert.equal(at(`(0, ${name}.jsx)`).resolution, "unresolved");
    });
  }
});

test("C-88: directed namespace initializer chains remain positive", async (t) => {
  const { at, root } = await graph(
    t,
    'var runtime = require("runtime"); var first = runtime; var second = first;\n(0, second.jsx)();',
    {
      "node_modules/runtime/index.js":
        'exports.jsx = function original() { console.log("original"); };',
    },
  );
  assert.equal(
    execFileSync(process.execPath, [join(root, "src/main.js")], {
      encoding: "utf8",
    }).trim(),
    "original",
  );
  assert.equal(at("(0, second.jsx)").resolution, "library");
});
