// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { classify } from "../dist/graph/languages/typescript/rename.js";
import {
  agrees,
  analyse,
  buildCorpus,
  checkEmitted,
  runOracle,
} from "./fixtures/graph-typescript/scope-oracle.mjs";
import * as graphStore from "../dist/graph/store.js";

// The scope analysis of `require` against Node itself: every call site in a
// deterministic corpus is run in Node; the analysis' classification AND the
// links the module actually emits for that site must agree with Node.
test("the require scope analysis and the emitted links agree with Node on every corpus site", async () => {
  const cases = buildCorpus();
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-scope-oracle-"));
  const corpus = join(scratch, "corpus");
  let store;
  try {
    const node = await runOracle(corpus, cases);
    store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "oracle");
    const report = await indexProject(
      corpus,
      new LanguageRegistry([typescript]),
      graphStore.graphStorage(store),
    );
    assert.deepEqual(report.analysisErrors, []);
    const links = graphStore.links(store);
    const depSymbols = graphStore.findSymbols(store, { file: "dep.cjs" });
    assert.ok(
      depSymbols.some((symbol) => symbol.kind === "module"),
      "dep.cjs is indexed",
    );
    // Every symbol of the dependency: its module and its members.
    const dep = { all: new Set(depSymbols.map((symbol) => symbol.id)) };
    const disagreements = [];
    let sites = 0;
    for (const item of cases) {
      const ours = analyse(classify, item);
      for (const id of item.sites) {
        sites++;
        if (!agrees(item.category, node[id], ours[id]))
          disagreements.push(
            `${item.file} [${item.mode}] ${item.template} ${id}: node=${node[id]} ours=${ours[id]}`,
          );
        const emitted = checkEmitted(item, id, node[id], ours[id], links, dep);
        if (emitted)
          disagreements.push(
            `${item.file} [${item.mode}] ${item.template} ${id}: emitted: ${emitted} (node=${node[id]} ours=${ours[id]})`,
          );
      }
    }
    assert.ok(sites >= 200, `corpus has ${sites} sites`);
    assert.deepEqual(disagreements, []);
  } finally {
    if (store) graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
});
