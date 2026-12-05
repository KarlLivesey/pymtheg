// Level 2 per pin for one language from a sweep results file (same rule as
// evidence/rank-go/scan.mjs: resolved, or a library target at level 2).
// usage: node level2.mjs SCRATCH RESULTS.json MODULE
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const { storedLibraryIdentity } = await import(join(process.cwd(), "scripts/sweep/coverage-rules.mjs"));
const [scratch, results, module] = process.argv.slice(2);
let links = 0, level2 = 0;
for (const repo of JSON.parse(readFileSync(results, "utf8")).repos) {
  if (repo.outcome !== "finished") { console.log(`${repo.id}\t${repo.outcome}`); continue; }
  const db = new DatabaseSync(join(scratch, repo.attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
  let n = 0, l2 = 0;
  for (const row of db.prepare(`SELECT l.file, l.resolution, t.unit, t.symbol, t.evidence, t.ecosystem FROM graph_links l
    LEFT JOIN graph_library_targets t ON l.resolution='library' AND t.link=l.id AND t.role='target' WHERE l.module=?`).iterate(module)) {
    n++;
    if (row.resolution === "resolved") l2++;
    else if (row.resolution === "library" && storedLibraryIdentity({ file: row.file, resolution: "library", library: row }).level === 2) l2++;
  }
  db.close();
  if (!n) continue;
  links += n; level2 += l2;
  console.log(`${repo.id}\t${l2}/${n}\t${(100 * l2 / n).toFixed(2)}%`);
}
console.log(`TOTAL\t${level2}/${links}\t${(100 * level2 / links).toFixed(2)}%`);
