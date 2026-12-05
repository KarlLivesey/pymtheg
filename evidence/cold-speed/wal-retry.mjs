// SPDX-License-Identifier: MIT
// Reproducer: a reader inside a read transaction on a store at rest when a
// cold index makes its first write. The write-ahead-log switch is refused (it never waits, C-6);
// the reader then lets go. Reports the run's commits and journal mode.
//   node wal-retry.mjs <dist> <source root> <new store path>
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

const [dist, root, path] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(resolve(dist, file)).href);
const graphStore = await load("graph/store.js");
const { discoverLanguages, indexProject, openSqliteGraphStore } =
  await load("graph/index.js");
const { graphWork } = await load("graph/work.js");
const languages = await discoverLanguages();
// A store at rest: created, then closed (back to the rollback journal).
graphStore.close(openSqliteGraphStore(path, "wal-retry"));
// The reader takes its shared lock, says so, and lets go after one second,
// while the writer's commit waits on it.
const locked = new Int32Array(new SharedArrayBuffer(4));
const reader = new Worker(
  `const { workerData } = require("node:worker_threads");
   const { DatabaseSync } = require("node:sqlite");
   const db = new DatabaseSync(workerData.path, { readOnly: true });
   db.exec("BEGIN");
   db.prepare("SELECT count(*) FROM graph_meta").get();
   Atomics.store(workerData.locked, 0, 1);
   Atomics.notify(workerData.locked, 0);
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
   db.exec("COMMIT");
   db.close();`,
  { eval: true, workerData: { path, locked } },
);
Atomics.wait(locked, 0, 0);
const store = openSqliteGraphStore(path, "wal-retry");
const report = await indexProject(
  root,
  languages,
  graphStore.graphStorage(store),
  { excludeDirectories: [".pymtheg"], signal: new AbortController().signal },
);
const mode = store.db.prepare("PRAGMA journal_mode").get().journal_mode;
graphStore.close(store);
await reader.terminate();
console.log(
  JSON.stringify({
    files: report.indexed,
    links: report.links,
    commits: graphWork.counts["store.writeCommits"],
    writesWithoutLog: report.writesWithoutLog ?? 0,
    journalAtEnd: mode,
    writeStages: Object.fromEntries(
      Object.entries(graphWork.stages)
        .filter(([name]) => name.endsWith(".write"))
        .map(([name, s]) => [name, Math.round(s.wallMs)]),
    ),
  }),
);
