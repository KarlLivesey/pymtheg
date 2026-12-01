// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
async function graph(t, source, extra = {}) {
  const work = await mkdtemp(join(tmpdir(), "pym-zero-comma-")),
    root = join(work, "project");
  t.after(() => rm(work, { recursive: true, force: true }));
  const files = {
    "package.json": '{"name":"fixture","type":"commonjs"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
      include: ["src"],
    }),
    "src/api.ts": "export function called() {}\nexport class C {}\n",
    "src/main.js": source,
    "node_modules/runtime/package.json":
      '{"name":"runtime","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/runtime/index.d.ts":
      "export declare function jsx(...args: unknown[]): object;\nexport declare namespace nested { function jsx(): object; }\n",
    ...extra,
  };
  for (const [path, text] of Object.entries(files)) {
    const p = join(root, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text);
  }
  const store = new SqliteGraphStore(join(work, "graph.sqlite"), "zero-comma");
  t.after(() => store.close());
  const report = await indexProject(
    root,
    new LanguageRegistry([typescript]),
    store,
  );
  assert.deepEqual(
    [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
    [],
  );
  const calls = store
    .moduleLinks("typescript")
    .filter((l) => l.file === "src/main.js" && l.kind === "calls");
  const at = (text) => {
    const start = source.indexOf(text);
    assert.ok(start >= 0);
    const found = calls.filter(
      (l) => l.range.start === start && l.range.end === start + text.length,
    );
    assert.equal(found.length, 1, text);
    return found[0];
  };
  return { store, report, calls, at, root };
}
test("C-88: zero-comma checkout and declared CommonJS members preserve the full written site", async (t) => {
  const source =
    'var ns = require("./api");\nvar runtime = require("runtime");\n(0, ns.called)();\n(0, runtime.jsx)({});\n(0, Math.max)(1, 2);\n';
  const { store, at } = await graph(t, source);
  const direct = at("(0, ns.called)");
  assert.equal(direct.resolution, "resolved");
  assert.equal(store.getSymbol(direct.targetId).identity, "called");
  assert.equal(direct.targetName, "(expression)");
  const library = at("(0, runtime.jsx)");
  assert.equal(library.resolution, "library");
  assert.equal(library.targetName, "(expression)");
  assert.equal(library.libraries[0].unit, "runtime");
  assert.equal(library.libraries[0].symbol, "jsx");
  assert.equal(at("(0, Math.max)").resolution, "unresolved");
});
test("C-88: effectful, unsupported and nonordinary callees keep their prior open outcome", async (t) => {
  const source =
    'var ns = require("./api");\nfunction effect() {}\n(effect(), ns.called)();\nnew (0, ns.C)();\n(0, ns.called)`tag`;\n(0, ns["called"])();\n(0, ns.called)?.();\n(0, ns?.called)();\n(1, ns.called)();\n((0), ns.called)();\n(0, 0, ns.called)();\n(0x0, ns.called)();\nconst f = () => ns.called; f()();\n(0, f().called)();\n';
  const { calls, at } = await graph(t, source);
  const commaCalls = calls.filter(
    (l) =>
      l.targetName === "(expression)" &&
      source.slice(l.range.start, l.range.end).includes(","),
  );
  assert.equal(commaCalls.length, 11);
  for (const call of commaCalls)
    assert.equal(
      call.resolution,
      "unresolved",
      source.slice(call.range.start, call.range.end),
    );
  assert.equal(at("f()").resolution, "unresolved");
  assert.equal(
    calls.find((l) => l.targetName === "effect").resolution,
    "resolved",
  );
  assert.ok(
    calls.some(
      (l) => l.targetName === "(expression)" && l.resolution === "unresolved",
    ),
  );
});
test("C-88: dynamic receivers, scope and rebinding do not gain a target", async (t) => {
  const source =
    'var runtime = require("runtime");\nruntime = globalThis.unknown;\n(0, runtime.jsx)();\nfunction f(anything) { (0, anything.jsx)(); }\nwith ({}) { (0, runtime.jsx)(); }\n';
  const { calls } = await graph(t, source);
  const zero = calls.filter((l) => l.targetName === "(expression)");
  assert.equal(zero.length, 3);
  for (const l of zero) assert.equal(l.resolution, "unresolved");
});
test("C-88: union ambiguity and failed declarations remain guarded", async (t) => {
  const source =
    'const { value, missing } = require("./types");\n(0, value.run)();\n(0, missing.run)();\n';
  const { at, report } = await graph(t, source, {
    "src/types.ts":
      'import { Broken } from "./broken";\nexport declare const missing: Broken;\nexport declare const value: { run(): void } | { run(): void };\n',
    "src/broken.ts": "export interface Broken { run(\n",
  });
  assert.ok(report.failed.length >= 1);
  assert.equal(at("(0, value.run)").resolution, "ambiguous");
  const failed = at("(0, missing.run)");
  assert.equal(failed.resolution, "unresolved");
  assert.equal(failed.data.reason, "invalid-code");
});

test("C-88: member writes, global rebinding and direct eval do not become named calls", async (t) => {
  const source =
    'var runtime = require("runtime");\nruntime.jsx = globalThis.unknown;\n(0, runtime.jsx)();\nMath = globalThis.unknown;\n(0, Math.max)();\n';
  const { at } = await graph(t, source);
  assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
  assert.equal(at("(0, Math.max)").resolution, "unresolved");
  const evaluated = await graph(
    t,
    'var runtime = require("runtime");\neval("runtime = anything");\n(0, runtime.jsx)();\n',
  );
  assert.equal(evaluated.at("(0, runtime.jsx)").resolution, "unresolved");
});

test("C-88: a write beneath the receiver namespace stays open", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nruntime.nested.jsx = globalThis.unknown;\n(0, runtime.nested.jsx)();\n',
  );
  assert.equal(at("(0, runtime.nested.jsx)").resolution, "unresolved");
});

test("C-88: a rebound const alias does not bypass its binding write", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nconst alias = runtime;\nalias = globalThis.unknown;\n(0, alias.jsx)();\n',
  );
  assert.equal(at("(0, alias.jsx)").resolution, "unresolved");
});

test("C-88: mutable namespace aliases cannot hide object writes", async (t) => {
  for (const setup of [
    "var alias = runtime;",
    "let alias = runtime;",
    "var alias; alias = runtime;",
    "var alias = runtime.nested;",
  ]) {
    const { at } = await graph(
      t,
      `var runtime = require("runtime");\n${setup}\nalias.jsx = globalThis.unknown;\n(0, runtime.jsx)();\n`,
    );
    assert.equal(at("(0, runtime.jsx)").resolution, "unresolved", setup);
  }
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nvar alias = runtime; alias = globalThis.unknown;\n(0, runtime.jsx)();\n',
  );
  assert.equal(at("(0, runtime.jsx)").resolution, "library");
});

test("C-88: escaped namespace objects and sharing aliases stay open", async (t) => {
  for (const escape of [
    "function mutate(x) { x.jsx = replacement; } mutate(runtime);",
    "const holder = { x: runtime }; holder.x.jsx = replacement;",
    "const alias = runtime; function mutate(x) { x.jsx = replacement; } mutate(alias);",
    "let alias; alias = runtime; const holder = [alias]; holder[0].jsx = replacement;",
    "class Holder { field = runtime; } const holder = new Holder(); holder.field.jsx = replacement;",
    "function expose() { return runtime; } expose().jsx = replacement;",
    "module.exports = runtime;",
    "export { runtime };",
    "export const exported = runtime;",
    'Reflect.set(runtime, "jsx", replacement);',
    'const alias = runtime; Object.defineProperty(alias, "jsx", { value: replacement });',
    "const nested = { x: runtime.nested }; nested.x.jsx = replacement;",
    "var alias = runtime || {}; alias.jsx = replacement;",
    "var alias = globalThis.condition ? runtime : {}; alias.jsx = replacement;",
    "var alias = (0, runtime); alias.jsx = replacement;",
    "var [alias] = [runtime]; alias.jsx = replacement;",
  ]) {
    await t.test(escape, async (sub) => {
      const { at } = await graph(
        sub,
        `var runtime = require("runtime");\nconst replacement = globalThis.unknown;\n${escape}\n(0, runtime.jsx)();\n`,
      );
      assert.equal(at("(0, runtime.jsx)").resolution, "unresolved");
    });
  }
});

test("C-88: member uses and binding-only alias reassignment preserve the namespace", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nvar alias = runtime;\nconst used = runtime.jsx; used(); consume(used); consume(runtime.jsx);\nalias = globalThis.unknown;\n(0, runtime.jsx)();\n',
  );
  assert.equal(at("(0, runtime.jsx)").resolution, "library");
});

test("C-88: an escaped callable namespace member stays open", async (t) => {
  const { at } = await graph(
    t,
    'var runtime = require("runtime");\nfunction mutate(x) { x.jsx = globalThis.unknown; }\nmutate(runtime.factory);\n(0, runtime.factory.jsx)();\n',
    {
      "node_modules/runtime/index.d.ts":
        "export declare function factory(): void;\nexport declare namespace factory { function jsx(): object; }\n",
    },
  );
  assert.equal(at("(0, runtime.factory.jsx)").resolution, "unresolved");
});

test("C-88: global namespace member aliases do not hide escapes or writes", async (t) => {
  for (const setup of [
    "globalThis.Math.max = globalThis.unknown;",
    "const alias = globalThis.Math; alias.max = globalThis.unknown;",
    "function mutate(x) { x.max = globalThis.unknown; } mutate(globalThis.Math);",
  ]) {
    const { at } = await graph(t, setup + "\n(0, Math.max)();\n");
    assert.equal(at("(0, Math.max)").resolution, "unresolved", setup);
  }
});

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

test("C-88: an unobserved installed helper cannot prove a distinct loader object", async (t) => {
  for (const typed of [false, true])
    await t.test(typed ? "observed declaration" : "runtime only", async (t) => {
      const source =
        'var runtime = require("runtime"); var helper = require("conditional-helper"); helper();\n(0, runtime.jsx)();';
      const { at, root } = await graph(t, source, {
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            allowJs: true,
            checkJs: true,
            strict: true,
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
          },
          include: ["src"],
        }),
        "node_modules/runtime/index.js":
          'exports.jsx = function original() { console.log("original"); };',
        "node_modules/conditional-helper/package.json": JSON.stringify({
          name: "conditional-helper",
          version: "1.0.0",
          exports: {
            ".": {
              ...(typed ? { types: "./index.d.ts" } : {}),
              import: "./missing.mjs",
              require: "./index.js",
            },
          },
        }),
        "node_modules/conditional-helper/index.js":
          "module.exports = function helper() {};",
        ...(typed
          ? {
              "node_modules/conditional-helper/index.d.ts":
                "declare function helper(): void; export = helper;",
            }
          : {}),
      });
      assert.equal(
        execFileSync(process.execPath, [join(root, "src/main.js")], {
          encoding: "utf8",
        }).trim(),
        "original",
      );
      assert.equal(
        at("(0, runtime.jsx)").resolution,
        typed ? "library" : "unresolved",
      );
    });
});
