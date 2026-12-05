// SPDX-License-Identifier: MIT
// C-52: a file an analyse-only module was asked about comes back with a
// result or a named failure cause, never the indexer's "Awaiting project
// analysis" placeholder (microsoft/TypeScript at SW-7 stored 8,409 such
// files from a pre-merge build).
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import toy from "../dist/graph/languages/toy/index.js";
import * as graphStore from "../dist/graph/store.js";

// Each row: the module is handed every record and returns its results, or
// reads its input by path, or also emits each result as it has it.
for (const [reads, emits] of [
  [false, false],
  [true, false],
  [true, true],
])
  test(`a module that answers a file with the placeholder fails that file with a named cause${reads ? " (reading its input by path)" : ""}${emits ? " (emitting its results)" : ""}`, async () => {
    const scratch = await mkdtemp(join(tmpdir(), "c52-placeholder-"));
    const root = join(scratch, "project");
    await mkdir(root);
    await writeFile(join(root, "a.toy"), "def a\n");
    await writeFile(join(root, "b.toy"), "def b\ncall a\n");
    // Analyse-only: answers b.toy properly, and hands a.toy's stored input
    // (the placeholder) back.
    const { parse, ...rest } = toy;
    const module = {
      ...rest,
      ...(reads ? { readsAnalysisInput: true } : {}),
      ...(emits ? { emitsAnalysisResults: true } : {}),
      async analyze(context) {
        if (reads) assert.equal(context.files.length, 0);
        const files = reads
          ? await context.input.read(context.input.paths)
          : context.files;
        const results = files.map((file) =>
          file.path === "a.toy"
            ? { path: file.path, result: file.result }
            : {
                path: file.path,
                result: parse({ path: file.path, text: file.text }),
              },
        );
        if (!emits) return results;
        for (const result of results) context.emit(result);
        return [];
      },
    };
    const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "c52");
    try {
      const report = await indexProject(
        root,
        new LanguageRegistry([module]),
        graphStore.graphStorage(store),
      );
      const a = graphStore.getFile(store, "a.toy").result;
      assert.equal(a.status, "failed");
      assert.notEqual(a.diagnostics[0].message, "Awaiting project analysis");
      assert.match(
        a.diagnostics[0].message,
        /module returned no result for this file/,
      );
      assert.equal(a.failureKind, "transient");
      assert.equal(graphStore.getFile(store, "b.toy").result.status, "clean");
      assert.deepEqual(report.analysisErrors, [
        { module: module.id, message: "returned no result for 1 files" },
      ]);
    } finally {
      graphStore.close(store);
      await rm(scratch, { recursive: true, force: true });
    }
  });
