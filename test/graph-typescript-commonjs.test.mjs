// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.mjs";
import * as graphStore from "../dist/graph/store.js";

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

test("CommonJS destructuring proves the written export and leaves rest, nesting and defaults open", async () => {
  await project(
    {
      "use.cjs": `const { 'readFileSync': read } = require('node:fs');
        const { ...rest } = require('node:path');
        const { posix: { basename: nested } } = require('node:path');
        const { 'writeFileSync': write = () => 1 } = require('node:fs');
        read('x'); rest.join('a', 'b'); nested('x'); write('x');`,
    },
    async (graph, report) => {
      clean(report);
      const at = (text, kind) => graph.link("use.cjs", text, kind);
      for (const [text, kind] of [
        ["'readFileSync': read", "imports"],
        ["read", "calls"],
      ])
        assert.equal(libraryTarget(at(text, kind)).symbol, "readFileSync");
      for (const [text, kind] of [
        ["...rest", "imports"],
        ["join", "calls"],
        ["nested", "calls"],
      ])
        assert.deepEqual(libraryTarget(at(text, kind)), {
          ecosystem: "node",
          unit: "path",
          evidence: "import-path",
        });
      assert.equal(
        libraryTarget(at("'writeFileSync': write = () => 1", "imports")).symbol,
        undefined,
      );
      assert.equal(at("write", "calls").resolution, "unresolved");
    },
  );
});

test("CommonJS require binds in JS files; a computed require and a require in a .ts file do not", async () => {
  await project(
    {
      "util.ts": "export function add() {}\n",
      "cjs.js": [
        "exports.helper = function () {};",
        "module.exports.other = () => 1;",
        "",
      ].join("\n"),
      "use.js": [
        'const { add } = require("./util");',
        'const whole = require("./cjs");',
        "const name = './util';",
        "const dynamic = require(name);",
        "add();",
        "whole.helper();",
        "dynamic.add();",
        "",
      ].join("\n"),
      // A module, so its `require` declaration does not leak into the global scope.
      "use.ts":
        'export {};\ndeclare const require: any;\nconst x = require("./util");\nx.add();\n',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("use.js", '"./util"')),
        "util.ts#util.ts",
      );
      const [direct, viaDynamic] = graph
        .links("use.js", "add", "calls")
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(graph.target(direct), "util.ts#add");
      assert.equal(
        graph.target(graph.link("use.js", "helper", "calls")),
        "cjs.js#helper",
      );
      graph.symbol("cjs.js", "other", "function");
      // A computed require is an unresolvable import, not a call to `require`.
      const computed = graph.link("use.js", "require(name)", "imports");
      assert.equal(computed.resolution, "unresolved");
      assert.equal(computed.targetName, "(computed require)");
      assert.equal(computed.data.reason, "computed-specifier");
      assert.equal(graph.links("use.js", "require", "calls").length, 0);
      assert.equal(viaDynamic.resolution, "unresolved");
      // In TypeScript, `require` is an ordinary call: no import edge, no guess.
      assert.equal(graph.links("use.ts", '"./util"', "imports").length, 0);
      assert.equal(
        graph.link("use.ts", "add", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("a locally bound require, module or exports is not CommonJS", async () => {
  await project(
    {
      "dep.ts": "export const real = 1;\n",
      "fn.js": [
        "export {};",
        "function require(name) { return 42; }",
        'require("./dep");',
        'const x = require("./dep");',
        "",
      ].join("\n"),
      "param.js": [
        "export function load(require) {",
        '  const { real } = require("./dep");',
        "  return real;",
        "}",
        "",
      ].join("\n"),
      "imported.js": [
        'import { require } from "./loader";',
        'require("./dep");',
        "",
      ].join("\n"),
      "loader.js": "export function require(name) { return name; }\n",
      "shadow.js": [
        "const exports = {};",
        "exports.notExported = function () {};",
        "",
      ].join("\n"),
      "real.js": 'const { real } = require("./dep");\nexports.ok = real;\n',
    },
    async (graph, report) => {
      clean(report);
      for (const file of ["fn.js", "param.js", "imported.js"])
        assert.equal(
          graph.links(file, '"./dep"', "imports").length,
          0,
          `no import edge in ${file}`,
        );
      const calls = graph
        .links("fn.js", "require", "calls")
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(calls.length, 2);
      for (const call of calls)
        assert.equal(graph.target(call), "fn.js#require");
      // The variable is an ordinary constant, not an import binding.
      graph.symbol("fn.js", "x", "constant");
      assert.equal(graph.links("fn.js", "x", "imports").length, 0);
      assert.equal(
        graph.target(graph.link("param.js", "require", "calls")),
        "param.js#load.[param].require",
      );
      assert.equal(graph.links("param.js", "real", "imports").length, 0);
      assert.equal(
        graph.target(graph.link("imported.js", "require", "calls")),
        "loader.js#require",
      );
      // A file-level `exports` binding shadows the CommonJS object.
      assert.equal(
        graphStore.findSymbols(graph.store, {
          file: "shadow.js",
          name: "notExported",
        }).length,
        0,
      );
      // Control: the unshadowed forms are still CommonJS.
      assert.equal(
        graph.target(graph.link("real.js", '"./dep"')),
        "dep.ts#dep.ts",
      );
      assert.equal(
        graph.target(graph.link("real.js", "real", "imports")),
        "dep.ts#real",
      );
      graph.symbol("real.js", "ok", "constant");
    },
  );
});

// Locally bound require: the compiler sees a same-length rename (rename.ts),
// so every route a value can take is typed correctly with no tracking.
const shadowDep = "export function real() {}\nexport class K { run() {} }\n";
test("a require shadowed only inside one function is renamed only there", async () => {
  await project(
    {
      "dep.ts": shadowDep,
      "mixed.js": [
        'const outer = require("./dep");',
        "outer.real();",
        "function inner(require) {",
        '  const m = require("./dep");',
        "  m.real();",
        "}",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const calls = graphStore
        .links(graph.store)
        .filter(
          (l) =>
            l.file === "mixed.js" &&
            l.kind === "calls" &&
            /real$/.test(l.targetName),
        );
      const byName = Object.fromEntries(calls.map((l) => [l.targetName, l]));
      assert.equal(graph.target(byName["outer.real"]), "dep.ts#real");
      assert.equal(byName["m.real"].resolution, "unresolved");
      assert.equal(graph.links("mixed.js", '"./dep"', "imports").length, 1);
    },
  );
});

test("a locally declared module or exports is not read as CommonJS exports", async () => {
  await project(
    {
      "a.js":
        "const module = { exports: {} };\nmodule.exports = { fake() {} };\n",
      "b.js": "const exports = {};\nexports.fake2 = function () {};\n",
      "c.js":
        'const x = require("./a");\nx.fake();\nconst y = require("./b");\ny.fake2();\n',
    },
    async (graph) => {
      assert.equal(
        graphStore.findSymbols(graph.store, { file: "b.js", name: "fake2" })
          .length,
        0,
      );
      assert.equal(
        graphStore.findSymbols(graph.store, {
          file: "a.js",
          name: "module.exports",
        }).length,
        0,
      );
      graph.symbol("a.js", "module", "constant");
      for (const name of ["x.fake", "y.fake2"])
        assert.equal(
          graphStore
            .links(graph.store)
            .find((l) => l.file === "c.js" && l.targetName === name).resolution,
          "unresolved",
          name,
        );
    },
  );
});

// Round 6: exact scope, dynamic scope, createRequire origin, spelling,
// cross-file names, containment and labels.
const freshFor = async (files) => {
  const { freshNames } = await import(
    "../dist/graph/languages/typescript/rename.js"
  );
  return freshNames(Object.values(files).map(String));
};
/** No compiler-only name may appear in any stored fact, identity or diagnostic. */
async function assertNoFreshNames(graph, files) {
  const fresh = await freshFor(files);
  const names = [
    ...Object.values(fresh.local),
    ...Object.values(fresh.uncertain),
  ];
  const stored =
    JSON.stringify(graphStore.files(graph.store).map((file) => file.result)) +
    JSON.stringify(graphStore.findSymbols(graph.store)) +
    JSON.stringify(graphStore.links(graph.store));
  for (const name of names)
    assert.ok(!stored.includes(name), `fresh name ${name} leaked`);
}
const dep6 = "export function real() {}\nexport class K { run() {} }\n";
const linksInto = (graph, file, target = "dep.ts") =>
  graphStore
    .links(graph.store)
    .filter(
      (l) =>
        l.file === file &&
        [l.targetId, ...l.candidates.map((c) => c.id)].some(
          (id) =>
            graphStore.findSymbols(graph.store).find((s) => s.id === id)
              ?.file === target,
        ),
    )
    .map((l) => `${l.kind} ${l.targetName}`)
    .sort();

test("direct eval and with make require uncertain; indirect eval does not", async () => {
  const files = {
    "dep.ts": dep6,
    "direct.js": [
      "function run() {",
      '  eval("var require = () => ({})");',
      '  const m = require("./dep");',
      "  m.real();",
      "}",
      "",
    ].join("\n"),
    "within.js": [
      "with ({ require: () => ({}) }) {",
      '  const w = require("./dep");',
      "  w.real();",
      "}",
      "",
    ].join("\n"),
    "indirect.js": [
      '(0, eval)("var require = () => ({})");',
      'globalThis.eval("var require = 1");',
      'new Function("var require = 1")();',
      'const m = require("./dep");',
      "m.real();",
      "",
    ].join("\n"),
  };
  await project(files, async (graph, report) => {
    assert.deepEqual(report.failed, []);
    for (const file of ["direct.js", "within.js"]) {
      assert.deepEqual(linksInto(graph, file), [], file);
      const result = graphStore.getFile(graph.store, file).result;
      assert.equal(result.status, "partial", file);
      assert.match(
        result.diagnostics.map((d) => d.message).join("\n"),
        /cannot be decided statically/,
      );
      const imported = graph.link(file, '"./dep"', "imports");
      assert.equal(imported.resolution, "unresolved");
      assert.equal(imported.data.reason, "dynamic-scope");
      assert.deepEqual(imported.data.targets, [
        { file: "dep.ts", key: "module" },
      ]);
      const member = graphStore
        .links(graph.store)
        .find(
          (l) =>
            l.file === file && l.kind === "calls" && /real$/.test(l.targetName),
        );
      assert.equal(member.data.reason, "dynamic-scope", file);
      assert.equal(
        graph.link(file, "require", "calls").data.reason,
        "dynamic-scope",
      );
    }
    assert.equal(
      graphStore.getFile(graph.store, "indirect.js").result.status,
      "clean",
    );
    assert.ok(linksInto(graph, "indirect.js").includes("imports ./dep"));
    await assertNoFreshNames(graph, files);
  });
});

test("createRequire is recognised by origin, not spelling", async () => {
  const files = {
    "dep.ts": dep6,
    "spoof.js": [
      "export {};",
      "function createRequire() { return (n) => ({ real() {} }); }",
      "const require = createRequire();",
      'const m = require("./dep");',
      "m.real();",
      "",
    ].join("\n"),
    "renamed.mjs": [
      'import { createRequire as cr } from "node:module";',
      "const createRequire = () => () => ({});",
      "const require = createRequire();",
      'require("./dep").real();',
      "",
    ].join("\n"),
    "namespace.mjs": [
      'import * as nodeModule from "node:module";',
      "const require = nodeModule.createRequire(import.meta.url);",
      'const m = require("./dep");',
      "m.real();",
      "",
    ].join("\n"),
    "commonjs.js": [
      'const { createRequire } = require("module");',
      "function load() {",
      "  const require = createRequire(__filename);",
      '  const m = require("./dep");',
      "  return m.real();",
      "}",
      "",
    ].join("\n"),
  };
  await project(files, async (graph) => {
    assert.deepEqual(linksInto(graph, "spoof.js"), []);
    assert.deepEqual(linksInto(graph, "renamed.mjs"), []);
    for (const file of ["namespace.mjs", "commonjs.js"]) {
      const out = linksInto(graph, file);
      assert.ok(
        out.includes("imports ./dep") && out.includes("calls m.real"),
        `${file}: ${out}`,
      );
    }
    await assertNoFreshNames(graph, files);
  });
});

test("renamed names agree across files and never bind to a look-alike export", async () => {
  const files = {
    "e.js":
      "export function require(n) { return 1; }\nexport const requirf = 2;\n",
    "imp.js": 'import { require } from "./e.js";\nrequire("x");\n',
    "alias.js": 'import { require as r } from "./e.js";\nr("x");\n',
    "loader.js":
      "function require(n) { return 1; }\nexport { require as loader };\n",
    "useLoader.js": 'import { loader } from "./loader.js";\nloader("x");\n',
  };
  await project(files, async (graph, report) => {
    clean(report);
    assert.equal(
      graph.target(graph.link("imp.js", "require", "imports")),
      "e.js#require",
    );
    assert.equal(
      graph.target(graph.link("imp.js", "require", "calls")),
      "e.js#require",
    );
    assert.equal(
      graph.target(graph.link("alias.js", "require as r", "imports")),
      "e.js#require",
    );
    assert.equal(
      graph.target(graph.link("alias.js", "r", "calls")),
      "e.js#require",
    );
    assert.equal(
      graph.target(graph.link("useLoader.js", "loader", "calls")),
      "loader.js#require",
    );
    await assertNoFreshNames(graph, files);
  });
});

test("requiring an existing script file links to it and labels its bindings not-a-module", async () => {
  await project(
    {
      "script.js": "var counter = 0;\ncounter++;\n",
      "use.js": 'const s = require("./script");\nrequire("./missing");\n',
    },
    async (graph) => {
      const edge = graph.link("use.js", '"./script"', "imports");
      assert.equal(graph.target(edge), "script.js#script.js");
      assert.equal(edge.data.notAModule, true);
      assert.equal(
        graph.link("use.js", "s", "imports").data.reason,
        "not-a-module",
      );
      assert.equal(
        graph.link("use.js", '"./missing"', "imports").data.reason,
        "missing-module",
      );
    },
  );
});

test("not-a-module means only that the target file has no exports", async () => {
  await project(
    {
      "script.js": "var counter = 0;\ncounter++;\n",
      "dep.ts": dep6,
      "use.js": [
        'const s = require("./script");',
        'const d = (0, require)("./dep");',
        'const e = \\u{0072}equire("./dep");',
        "",
      ].join("\n"),
    },
    async (graph) => {
      const script = graph.link("use.js", '"./script"', "imports");
      assert.equal(graph.target(script), "script.js#script.js");
      assert.equal(script.data.notAModule, true);
      for (const edge of graph.links("use.js", '"./dep"', "imports")) {
        assert.equal(graph.target(edge), "dep.ts#dep.ts");
        assert.equal(edge.data.notAModule, undefined);
      }
      for (const binding of graphStore
        .links(graph.store)
        .filter(
          (l) => l.file === "use.js" && l.kind === "imports" && l.data.reason,
        ))
        assert.notEqual(
          binding.data.reason === "not-a-module" && binding.targetName !== "*",
          true,
        );
      assert.equal(
        graph.link("use.js", "s", "imports").data.reason,
        "not-a-module",
      );
    },
  );
});

test("parenthesised, comma and module.require forms keep the import", async () => {
  await project(
    {
      "dep.ts": dep6,
      "forms.js": [
        'const a = (require)("./dep");',
        'const b = (0, require)("./dep");',
        'const c = module.require("./dep");',
        "",
      ].join("\n"),
    },
    async (graph) => {
      const edges = graph.links("forms.js", '"./dep"', "imports");
      assert.equal(edges.length, 3);
      assert.deepEqual(edges.map((edge) => edge.data.calleeForm).sort(), [
        "(0, require)",
        "(require)",
        "module.require",
      ]);
      for (const edge of edges)
        assert.equal(graph.target(edge), "dep.ts#dep.ts");
    },
  );
});
