// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

test("direct eval withholds local calls only where their bindings can change", async () => {
  const source = `
    function unrelated() { eval("0"); }
    function independent() {
      function readable() { return 1; }
      let readableArrow = () => 1;
      readable();
      readableArrow();
    }
    function enclosing() {
      function writable() { return 1; }
      function dynamicWrite() { eval("writable = () => 2"); }
      dynamicWrite();
      return writable();
    }
    function enclosingShadow() {
      function shadowable() { return 1; }
      function dynamicShadow() {
        eval("var shadowable = () => 2");
        return shadowable();
      }
      return dynamicShadow();
    }
    function written() {
      function reassigned() { return 1; }
      reassigned = () => 2;
      return reassigned();
    }
    function mapped(aliased) {
      function aliased() { return 1; }
      arguments[0] = () => 2;
      return aliased();
    }
    {
      function blockGlobal() { return 1; }
      blockGlobal();
    }
  `;
  const root = await mkdtemp(join(tmpdir(), "pym-local-eval-"));
  const store = new SqliteGraphStore(":memory:", "local-eval");
  try {
    await writeFile(join(root, "input.js"), source);
    await writeFile(
      join(root, "cast.ts"),
      `
        export function outer() {
          function castTarget() { return 1; }
          (eval as any)("castTarget = () => 2");
          return castTarget();
        }
      `,
    );
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(store.findSymbols().map((item) => [item.id, item]));
    const calls = new Map(
      store
        .links()
        .filter((link) => link.kind === "calls")
        .map((link) => [link.targetName, link]),
    );
    for (const name of ["readable", "readableArrow"]) {
      const call = calls.get(name);
      assert.equal(call?.resolution, "resolved", name);
      assert.equal(symbols.get(call.targetId)?.name, name);
    }
    for (const name of [
      "writable",
      "shadowable",
      "reassigned",
      "aliased",
      "blockGlobal",
      "castTarget",
    ]) {
      const call = calls.get(name);
      assert.equal(call?.resolution, "unresolved", name);
    }
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

// Annex B.3.3: in sloppy code, entering a block assigns its function
// declaration to the same-named var binding of the enclosing function or
// script, so a call there may reach either declaration. Strict code keeps
// the block declaration inside its block.
test("sloppy block functions withhold same-named local calls", async () => {
  const sloppy = (name) => `
    function ${name}Run(flag) {
      function ${name}() { return 1; }
      if (flag) { function ${name}() { return 2; } }
      return ${name}();
    }
  `;
  const files = {
    "eval.cjs": `
      function unrelated() { eval("0"); }
      function run(flag) {
        function target() { return 1; }
        if (flag) { function target() { return 2; } }
        return target();
      }
    `,
    "plain.cjs": `
      ${sloppy("plainTarget")}
      function switched(kind) {
        function caseTarget() { return 1; }
        switch (kind) { case 1: function caseTarget() { return 2; } }
        return caseTarget();
      }
      function hoisting(flag) {
        if (flag) { function hoistedTarget() { return 2; } }
        return hoistedTarget();
      }
      function hoistedTarget() { return 1; }
      function prologueRun(flag) {
        "use strict";
        function prologueTarget() { return 1; }
        if (flag) { function prologueTarget() { return 2; } }
        return prologueTarget();
      }
    `,
    // The compiler reads a plain script as sloppy and merges both.
    "script.js": sloppy("scriptTarget"),
    "strict.cjs": `"use strict";\n${sloppy("strictTarget")}`,
    "module.mjs": `export ${sloppy("moduleTarget").trim()}`,
    "class.cjs": `
      module.exports = class Runner {
        run(flag) {
          function classTarget() { return 1; }
          if (flag) { function classTarget() { return 2; } }
          return classTarget();
        }
      };
    `,
  };
  const root = await mkdtemp(join(tmpdir(), "pym-annex-b-"));
  const store = new SqliteGraphStore(":memory:", "annex-b");
  try {
    for (const [path, text] of Object.entries(files))
      await writeFile(join(root, path), text);
    const report = await indexProject(
      root,
      new LanguageRegistry([typescript]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    const symbols = new Map(store.findSymbols().map((item) => [item.id, item]));
    const calls = new Map(
      store
        .links()
        .filter((link) => link.kind === "calls")
        .map((link) => [link.targetName, link]),
    );
    for (const name of [
      "target",
      "plainTarget",
      "caseTarget",
      "hoistedTarget",
    ]) {
      const call = calls.get(name);
      assert.equal(call?.resolution, "unresolved", name);
    }
    const merged = calls.get("scriptTarget");
    assert.equal(merged?.resolution, "ambiguous");
    assert.deepEqual(
      merged.candidates
        .map(({ id }) => symbols.get(id))
        .map((target) =>
          files[target.file].slice(target.range.start, target.range.end),
        )
        .sort(),
      [
        "function scriptTarget() { return 1; }",
        "function scriptTarget() { return 2; }",
      ],
    );
    for (const name of [
      "prologueTarget",
      "strictTarget",
      "moduleTarget",
      "classTarget",
    ]) {
      const call = calls.get(name);
      assert.equal(call?.resolution, "resolved", name);
      const target = symbols.get(call.targetId);
      const text = files[target.file];
      assert.equal(
        text.slice(target.range.start, target.range.end),
        `function ${name}() { return 1; }`,
        name,
      );
    }
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
