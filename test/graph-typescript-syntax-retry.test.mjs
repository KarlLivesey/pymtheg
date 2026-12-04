// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript, {
  statistics,
} from "../dist/graph/languages/typescript/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

test("an unchanged index rechecks JavaScript syntax without rebuilding its project", async () => {
  const folder = mkdtempSync(join(tmpdir(), "graph-syntax-retry-"));
  const root = join(folder, "checkout");
  mkdirSync(root);
  const graph = join(folder, "incremental.sqlite");
  const store = new SqliteGraphStore(graph);
  const registry = new LanguageRegistry([typescript]);
  const write = (name, text) => writeFileSync(join(root, name), text);
  const configure = (experimentalDecorators) =>
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { allowJs: true, experimentalDecorators, types: [] },
        include: ["*.js"],
      }),
    );
  const coldEquals = async (name) => {
    const database = join(folder, `${name}.sqlite`);
    const cold = new SqliteGraphStore(database, store.projectId);
    try {
      await indexProject(root, registry, cold);
    } finally {
      cold.close();
    }
    assert.deepEqual(compareRows(storeRows(graph), storeRows(database)), []);
  };
  try {
    configure(false);
    write("syntax.js", "export function f() {}\ntype Token = number;\n");
    write(
      "decorated.js",
      "export class C { method(@tag value) { return value; } }\n",
    );
    write("main.js", 'import { f } from "./syntax.js";\nf();\n');
    const initial = await indexProject(root, registry, store);
    assert.equal(initial.failedCount, 2);

    const before = statistics.programs;
    const warm = await indexProject(root, registry, store);
    assert.equal(warm.failedCount, 2);
    assert.equal(statistics.programs, before);
    assert.deepEqual(warm.analysisPaths, [
      { module: "typescript", path: "reused" },
    ]);
    await coldEquals("unchanged");

    configure(true);
    const changed = await indexProject(root, registry, store);
    assert.equal(changed.failedCount, 1);
    assert.equal(changed.analysisPaths[0].path, "full");
    await coldEquals("config-edited");
  } finally {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
