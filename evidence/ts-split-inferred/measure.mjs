// SPDX-License-Identifier: MIT
// A TypeScript-only cold index of <root> into a new store, with the options
// `graph index` uses and a fixed project id (so link ids compare across
// builds), then counts for the files no config includes (stored
// `project: null`). Wall time and peak RSS come from GNU time around it.
//   node evidence/ts-split-inferred/measure.mjs <dist> <root> <graph.sqlite> <project id>
import "../../scripts/isolated-home.mjs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [dist, root, graph, projectId] = process.argv.slice(2);
if (!projectId)
  throw Error("usage: measure.mjs <dist> <root> <graph.sqlite> <project id>");
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const graphStore = await load("graph/store.js");
const { discoverLanguages, indexProject, LanguageRegistry, openSqliteGraphStore } =
  await load("graph/index.js");
const { statistics } = await load(
  "graph/languages/typescript/analysis-common.js",
);
const all = await discoverLanguages();
const languages = new LanguageRegistry(
  all.modules.filter((module) => module.id === "typescript"),
);
const store = openSqliteGraphStore(graph, projectId);
const started = performance.now();
try {
  const report = await indexProject(
    root,
    languages,
    graphStore.graphStorage(store),
    { excludeDirectories: [".pymtheg"], signal: new AbortController().signal },
  );
  if (report.analysisErrors.length || report.resolutionErrors.length)
    console.error(JSON.stringify(report.analysisErrors).slice(0, 2000));
} finally {
  graphStore.close(store);
}
const wallSeconds = Math.round((performance.now() - started) / 1000);
console.log(
  JSON.stringify({ wallSeconds, programs: statistics.programs, ...counts(graph) }),
);

/** Files, links and Level 2 links, all and for files of no config. */
export function counts(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const inferred = new Set();
    let files = 0;
    for (const { path: file, body } of db
      .prepare("SELECT path, body FROM graph_files")
      .iterate()) {
      files++;
      if (JSON.parse(body).result?.data?.project === null) inferred.add(file);
    }
    const tally = { links: 0, level2: 0 };
    const inferredTally = { links: 0, level2: 0 };
    const level2 = db.prepare(
      "SELECT 1 FROM graph_library_targets WHERE link=? AND role='target' AND symbol IS NOT NULL LIMIT 1",
    );
    for (const link of db
      .prepare("SELECT id, file, target FROM graph_links")
      .iterate()) {
      const counted = link.target !== null || level2.get(link.id) !== undefined;
      for (const t of inferred.has(link.file)
        ? [tally, inferredTally]
        : [tally]) {
        t.links++;
        if (counted) t.level2++;
      }
    }
    return { files, inferredFiles: inferred.size, ...tally, inferred: inferredTally };
  } finally {
    db.close();
  }
}
