// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "./graph-typescript-fixture.mjs";

const dep6 = "export function real() {}\nexport class K { run() {} }\n";
const linksInto = (graph, file, target = "dep.ts") =>
  graph.store
    .links()
    .filter(
      (l) =>
        l.file === file &&
        [l.targetId, ...l.candidates.map((c) => c.id)].some(
          (id) =>
            graph.store.findSymbols().find((s) => s.id === id)?.file === target,
        ),
    )
    .map((l) => `${l.kind} ${l.targetName}`)
    .sort();

test("a free require in an ES module is linked but flagged as a bundler assumption", async () => {
  await project(
    {
      "dep.ts": dep6,
      "esm.js":
        'export {};\nconst d = require("./dep");\nd.real();\nconst { real } = require("./dep");\nreal();\n',
      "cjs.js": 'const d = require("./dep");\nd.real();\n',
    },
    async (graph) => {
      for (const link of graph.links("esm.js", '"./dep"', "imports"))
        assert.deepEqual(link.data.assumes, ["bundler-require"]);
      assert.deepEqual(graph.link("esm.js", "d", "imports").data.assumes, [
        "bundler-require",
      ]);
      const member = graph.store
        .links()
        .find((l) => l.file === "esm.js" && l.targetName === "d.real");
      assert.equal(graph.target(member), "dep.ts#real");
      assert.deepEqual(member.data.assumes, ["bundler-require"]);
      const destructured = graph.store
        .links()
        .find(
          (l) =>
            l.file === "esm.js" &&
            l.kind === "calls" &&
            l.targetName === "real",
        );
      assert.deepEqual(destructured.data.assumes, ["bundler-require"]);
      // An ordinary CommonJS file carries no assumption.
      assert.equal(
        graph.link("cjs.js", '"./dep"', "imports").data.assumes,
        undefined,
      );
    },
  );
});

test("createRequire with a base other than this file is unresolved with its own reason", async () => {
  await project(
    {
      "dep.ts": dep6,
      "sub/dep.ts": dep6,
      "base.mjs": [
        'import { createRequire } from "node:module";',
        'const require = createRequire(new URL("./sub/", import.meta.url));',
        'const m = require("./dep");',
        "m.real();",
        "",
      ].join("\n"),
      "own.mjs": [
        'import { createRequire } from "node:module";',
        "const require = createRequire(import.meta.url);",
        'const m = require("./dep");',
        "m.real();",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const edge = graph.link("base.mjs", '"./dep"', "imports");
      assert.equal(edge.resolution, "unresolved");
      assert.equal(edge.data.reason, "createrequire-base");
      assert.equal(edge.data.targets, undefined);
      assert.deepEqual(linksInto(graph, "base.mjs"), []);
      assert.deepEqual(linksInto(graph, "base.mjs", "sub/dep.ts"), []);
      assert.ok(linksInto(graph, "own.mjs").includes("imports ./dep"));
    },
  );
});

test("the bundler assumption travels through aliases, destructuring, re-exports and barrels", async () => {
  const depCjs = "module.exports = { real() {} };\n";
  await project(
    {
      "dep.cjs": depCjs,
      "a.mjs": [
        'export const d = require("./dep.cjs");',
        "const alias = d;",
        "alias.real();",
        'const { real } = require("./dep.cjs");',
        "export { real };",
        "export default d;",
        "",
      ].join("\n"),
      "barrel.mjs": 'export * from "./a.mjs";\n',
      "consumer.ts": [
        'import { d, real } from "./a.mjs";',
        'import dflt from "./a.mjs";',
        'import { d as viaBarrel } from "./barrel.mjs";',
        "d.real();",
        "real();",
        "dflt.real();",
        "viaBarrel.real();",
        "",
      ].join("\n"),
      "c.js": 'import * as ns from "./a.mjs";\nns.d.real();\n',
    },
    async (graph) => {
      const dep = new Set(
        graph.store.findSymbols({ file: "dep.cjs" }).map((s) => s.id),
      );
      const intoDep = (l) =>
        dep.has(l.targetId) || l.candidates.some((c) => dep.has(c.id));
      for (const file of ["a.mjs", "consumer.ts", "c.js"]) {
        const reached = graph.store
          .links()
          .filter(
            (l) => l.file === file && intoDep(l) && l.kind !== "contains",
          );
        assert.ok(reached.length > 0, file);
        for (const link of reached)
          assert.deepEqual(
            link.data.assumes,
            ["bundler-require"],
            `${file} ${link.kind} ${link.targetName}`,
          );
      }
      // The consumer's bindings and calls are among them.
      for (const name of ["d.real", "real", "dflt.real", "viaBarrel.real"])
        assert.ok(
          graph.store
            .links()
            .some(
              (l) =>
                l.file === "consumer.ts" && l.targetName === name && intoDep(l),
            ),
          name,
        );
    },
  );
});

test("indirect loader forms emit untyped-require bindings and members", async () => {
  await project(
    {
      "dep.ts": dep6,
      "p.js":
        'const p = (0, require)("./dep");\np.real();\nconst { real } = (require)("./dep");\n',
    },
    async (graph) => {
      const whole = graph.link("p.js", "p", "imports");
      assert.equal(whole.data.reason, "untyped-require");
      assert.equal(
        graph.link("p.js", "real", "imports").data.reason,
        "untyped-require",
      );
      const member = graph.store
        .links()
        .find((l) => l.file === "p.js" && l.targetName === "p.real");
      assert.equal(member.data.reason, "untyped-require");
    },
  );
});

test("failed and invalid targets get their own reasons, never not-a-module", async () => {
  await project(
    {
      "failed.js":
        'export {};\nfunction require(n) { return {}; }\n\\u{0072}equire("x");\n',
      "partial.js": "var x = ;\n",
      "use.js":
        'const f = require("./failed");\nconst q = require("./partial");\n',
    },
    async (graph, report) => {
      assert.ok(report.failed.includes("failed.js"));
      const failedEdge = graph.link("use.js", '"./failed"', "imports");
      assert.equal(failedEdge.data.notAModule, undefined);
      assert.equal(failedEdge.data.reason, "target-unavailable");
      assert.equal(
        graph.link("use.js", "f", "imports").data.reason,
        "target-unavailable",
      );
      // A syntax error: the file failed, the edge and binding fail with it.
      assert.ok(report.failed.includes("partial.js"));
      const invalidEdge = graph.link("use.js", '"./partial"', "imports");
      assert.equal(invalidEdge.data.notAModule, undefined);
      assert.equal(invalidEdge.data.reason, "invalid-code");
      assert.equal(invalidEdge.data.cause.file, "partial.js");
      assert.equal(
        graph.link("use.js", "q", "imports").data.reason,
        "invalid-code",
      );
    },
  );
});

// ----- Round 9: the differential analysis (untrusted.ts) -----

const FLAG = "no-unseen-declarations";
const flagged = (graph, link, target, what) => {
  assert.equal(link.resolution, "resolved", what);
  assert.equal(graph.target(link), target, what);
  assert.ok(link.data.assumes?.includes(FLAG), `${what}: flagged`);
};
