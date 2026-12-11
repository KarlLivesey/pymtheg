// SPDX-License-Identifier: MIT
// A cold index of <root> into a new store at <graph.sqlite> with the given
// project id (ids hash it), with the options `graph index` uses, so the store
// can be compared row for row with an incremental one (dump.ts).
//   node scripts/reindex/cold-once.ts <dist> <root> <graph.sqlite> <project id>
import "../isolated-home.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, graph, projectId, metrics] = process.argv.slice(2);
if (!dist || !root || !graph || !projectId)
  throw Error("usage: cold-once.ts <dist> <root> <graph.sqlite> <project id>");
const load = <T>(path: string) =>
  import(pathToFileURL(resolve(dist, path)).href) as Promise<T>;
const graphStore = await load<{
  graphStorage: (store: unknown) => unknown;
  close: (store: unknown) => void;
}>("graph/store.js");
const { discoverLanguages, indexProject, openSqliteGraphStore } = await load<{
  discoverLanguages: () => Promise<unknown>;
  indexProject: (
    root: string,
    languages: unknown,
    storage: unknown,
    options: { excludeDirectories: string[]; signal: AbortSignal },
  ) => Promise<{ analysisErrors: unknown[]; resolutionErrors: unknown[] }>;
  openSqliteGraphStore: (path: string, projectId: string) => unknown;
}>("graph/index.js");
const store = openSqliteGraphStore(graph, projectId);
try {
  const started = performance.now();
  const report = await indexProject(
    root,
    await discoverLanguages(),
    graphStore.graphStorage(store),
    {
      excludeDirectories: [".pymtheg"],
      signal: new AbortController().signal,
    },
  );
  if (report.analysisErrors.length || report.resolutionErrors.length)
    throw Error(
      JSON.stringify({
        analysis: report.analysisErrors,
        resolution: report.resolutionErrors,
      }),
    );
  if (metrics) {
    const { graphWork } = await load<{
      graphWork: { counts: unknown; stages: unknown };
    }>("graph/work.js");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(
      metrics,
      JSON.stringify({
        report,
        counts: graphWork.counts,
        stages: graphWork.stages,
        wallMs: Math.round(performance.now() - started),
      }),
    );
  }
} finally {
  graphStore.close(store);
}
