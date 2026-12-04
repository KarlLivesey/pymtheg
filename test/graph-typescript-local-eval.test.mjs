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
