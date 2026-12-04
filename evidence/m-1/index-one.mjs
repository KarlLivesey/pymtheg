// SPDX-License-Identifier: MIT
// One cold index of <root> into a new store, as `graph index` runs it, with
// the Go toolchain route off (`source`) or on (`toolchain`: `go` from PATH,
// its rebuildable directory under <work>). Run with Node's default heap.
//   node evidence/m-1/index-one.mjs <dist> <root> <graph.sqlite> <project id> <source|toolchain> <work> <metrics.json>
import "../../scripts/isolated-home.mjs";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, graph, projectId, mode, work, metrics] =
  process.argv.slice(2);
if (!metrics || !["source", "toolchain"].includes(mode))
  throw Error(
    "usage: index-one.mjs <dist> <root> <graph> <project id> <source|toolchain> <work> <metrics>",
  );
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { discoverLanguages, indexProject, SqliteGraphStore } =
  await load("graph/index.js");
const store = new SqliteGraphStore(graph, projectId);
try {
  const started = performance.now();
  const report = await indexProject(root, await discoverLanguages(), store, {
    excludeDirectories: [".pymtheg"],
    signal: new AbortController().signal,
    ...(mode === "toolchain"
      ? {
          toolchains: { go: true },
          toolchainDirectory: join(work, "toolchain"),
        }
      : {}),
  });
  writeFileSync(
    metrics,
    JSON.stringify({
      wallMs: Math.round(performance.now() - started),
      analysisErrors: report.analysisErrors,
      resolutionErrors: report.resolutionErrors,
      toolchains: report.toolchains ?? [],
    }),
  );
} finally {
  store.close();
}
