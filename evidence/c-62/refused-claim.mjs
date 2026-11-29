// SPDX-License-Identifier: MIT
// C-62. Usage: node refused-claim.mjs DIST CORPUS SCRATCH EXT (`.go` for
// restic, `.rs` for vector); one JSON line per run, as in refused-claim.jsonl.
// What the index after a refused claim does: the claim removed the
// command completion (command-complete, completion-sequence), wrote no rows
// (so analysis-complete stays), and released its mark. Compared with
// the same one-file edit indexed from a complete store.
import { cpSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const [dist, corpus, scratch, ext] = process.argv.slice(2);
const { executeGraph } = await import(join(dist, "graph/commands.js"));
const { graphWork, resetGraphWork } = await import(join(dist, "graph/work.js"));
const root = join(scratch, "refused-" + corpus.split("/").pop());
cpSync(corpus, root, { recursive: true, verbatimSymlinks: true });
execFileSync("chmod", ["-R", "u+w", root]);
const cold = await executeGraph({ command: "index", root });
const find = (dir) => { for (const e of readdirSync(dir).sort()) { const p = join(dir, e); if (statSync(p).isDirectory()) { if (e.startsWith(".") || e === "target") continue; const f = find(p); if (f) return f; } else if (e.endsWith(ext) && !e.includes("test")) return p; } };
const file = find(root);
const measure = async (what) => {
  resetGraphWork();
  const started = performance.now();
  const r = await executeGraph({ command: "index", root });
  const c = graphWork.counts;
  console.log(JSON.stringify({ corpus: corpus.split("/").pop(), what, complete: r.sync.complete, indexed: r.sync.report?.indexed, analyzed: r.sync.report?.analyzed, unchanged: r.sync.report?.unchanged, filesRead: c["index.filesRead"] ?? 0, bytesRead: c["index.bytesRead"] ?? 0, writeCommits: c["store.writeCommits"] ?? 0, sqlStatements: c["store.sqlStatements"] ?? 0, wallS: Math.round((performance.now() - started) / 100) / 10 }));
};
const refuse = () => {
  // The state a refused, released claim leaves.
  const db = new DatabaseSync(join(root, ".pymtheg/rebuildable/graph.sqlite"));
  db.exec("DELETE FROM graph_meta WHERE key IN ('command-complete','completion-sequence')");
  db.close();
};
console.log(JSON.stringify({ corpus: corpus.split("/").pop(), coldComplete: cold.sync.complete, file: file.slice(root.length + 1) }));
writeFileSync(file, readFileSync(file, "utf8") + "\n// edit 1\n");
await measure("one-file edit, complete store");
writeFileSync(file, readFileSync(file, "utf8") + "\n// edit 2\n");
refuse();
await measure("one-file edit, after a refused claim");
refuse();
await measure("no edit, after a refused claim");
