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
  typescriptModule,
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

test("an unchanged index with a JavaScript syntax check does not keep a passed compiler limit", async () => {
  const folder = mkdtempSync(join(tmpdir(), "graph-syntax-retry-limit-"));
  const root = join(folder, "checkout");
  mkdirSync(join(root, "fixtures"), { recursive: true });
  const write = (name, text) => writeFileSync(join(root, name), text);
  let overflow = true;
  const registry = new LanguageRegistry([
    typescriptModule({
      // Only the first index's checker runs out of stack at `task()`.
      checkerFault(method, node) {
        if (
          overflow &&
          node?.getSourceFile().fileName.endsWith("/main.ts") &&
          node.getText() === "task"
        )
          throw new RangeError("Maximum call stack size exceeded");
      },
    }),
  ]);
  const graph = join(folder, "incremental.sqlite");
  const store = new SqliteGraphStore(graph);
  const database = join(folder, "cold.sqlite");
  const cold = new SqliteGraphStore(database, store.projectId);
  const taskCall = (graphStore) => {
    const link = graphStore
      .links()
      .find((item) => item.file === "main.ts" && item.kind === "calls");
    return {
      resolution: link.resolution,
      reason: link.data?.reason ?? null,
      target: link.targetId && graphStore.getSymbol(link.targetId).file,
    };
  };
  try {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { types: [] } }));
    write("lib.ts", "export function task() {}\n");
    write("main.ts", 'import { task } from "./lib";\ntask();\n');
    write(
      "fixtures/jsconfig.json",
      JSON.stringify({ compilerOptions: { types: [] } }),
    );
    write("fixtures/broken.js", "type Token = number;\n");
    const first = await indexProject(root, registry, store);
    assert.deepEqual(first.failed, ["fixtures/broken.js"]);
    assert.deepEqual(taskCall(store), {
      resolution: "unresolved",
      reason: "compiler-limit",
      target: null,
    });

    overflow = false;
    const warm = await indexProject(root, registry, store);
    assert.deepEqual(warm.failed, ["fixtures/broken.js"]);
    assert.deepEqual(taskCall(store), {
      resolution: "resolved",
      reason: null,
      target: "lib.ts",
    });
    const fresh = await indexProject(root, registry, cold);
    assert.deepEqual(fresh.failed, ["fixtures/broken.js"]);
    assert.deepEqual(compareRows(storeRows(graph), storeRows(database)), []);
  } finally {
    store.close();
    cold.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an unchanged index reuses its analysis beside a tied config's syntax failure", async () => {
  const folder = mkdtempSync(join(tmpdir(), "graph-syntax-retry-tied-"));
  const root = join(folder, "checkout");
  mkdirSync(join(root, "flow"), { recursive: true });
  const write = (name, text) => writeFileSync(join(root, name), text);
  const registry = new LanguageRegistry([typescript]);
  const graph = join(folder, "incremental.sqlite");
  const store = new SqliteGraphStore(graph);
  const database = join(folder, "cold.sqlite");
  const cold = new SqliteGraphStore(database, store.projectId);
  try {
    write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { allowJs: true, types: [] },
        include: ["*.js"],
      }),
    );
    write("syntax.js", "export function f() {}\ntype Token = number;\n");
    write("main.js", 'import { f } from "./syntax.js";\nf();\n');
    // Two configs of the same rank load it (Babel's
    // packages/babel-generator/test/fixtures/flow/import-typeof/input.ts).
    const tied = JSON.stringify({
      compilerOptions: { types: [] },
      include: ["*.ts"],
    });
    write("flow/tsconfig.a.json", tied);
    write("flow/tsconfig.b.json", tied);
    write("flow/input.ts", 'import typeof U from "x"\n');
    const first = await indexProject(root, registry, store);
    assert.deepEqual(first.failed, ["flow/input.ts", "syntax.js"]);
    const { result } = store.getFile("flow/input.ts");
    assert.deepEqual(
      { failureKind: result.failureKind, data: result.data },
      { failureKind: "content", data: undefined },
    );

    const warm = await indexProject(root, registry, store);
    assert.deepEqual(warm.failed, ["flow/input.ts", "syntax.js"]);
    assert.deepEqual(warm.analysisPaths, [
      { module: "typescript", path: "reused" },
    ]);
    const fresh = await indexProject(root, registry, cold);
    assert.deepEqual(fresh.failed, ["flow/input.ts", "syntax.js"]);
    assert.deepEqual(compareRows(storeRows(graph), storeRows(database)), []);
  } finally {
    store.close();
    cold.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
