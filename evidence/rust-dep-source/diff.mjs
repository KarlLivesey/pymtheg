// SPDX-License-Identifier: MIT
// Link-level diff of two sweep runs' Rust graphs.
// node diff.mjs <baseScratch> <branchScratch> <out.jsonl>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const [base, branch, out] = process.argv.slice(2);
const attempts = (scratch) => {
  const run = JSON.parse(readFileSync(join(scratch, "run.json"), "utf8"));
  const list = Array.isArray(run) ? run : run.results ?? run.repos ?? [];
  return new Map(list.filter((r) => r.attempt && r.outcome !== "crashed").map((r) => [r.id, join(scratch, r.attempt)]));
};
const read = (attempt) => {
  const db = new DatabaseSync(join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
  const lib = new Map(db.prepare("SELECT link,unit,symbol,version FROM graph_library_targets WHERE role='target'").all().map((r) => [r.link, `${r.unit}@${r.version ?? ""}:${r.symbol}`]));
  const symbols = new Map();
  for (const row of db.prepare("SELECT id,file,name,body FROM graph_symbols").iterate()) {
    const b = JSON.parse(row.body);
    symbols.set(row.id, `${row.file}|${row.name}|${b.kind}|${b.range?.start ?? b.key ?? ""}`);
  }
  const links = new Map();
  for (const row of db.prepare("SELECT id,file,kind,body,resolution,target FROM graph_links WHERE module='rust'").iterate()) {
    const b = JSON.parse(row.body);
    const key = `${row.file}|${row.kind}|${b.targetName}|${b.range?.start}|${b.range?.end}`;
    const target = row.resolution === "resolved" ? `sym:${symbols.get(row.target) ?? row.target}` : row.resolution === "library" ? `lib:${lib.get(row.id) ?? "?"}` : null;
    const level2 = row.resolution === "resolved" || (row.resolution === "library" && !!lib.get(row.id) && !/:$/.test(lib.get(row.id)));
    links.set(key, { level2, target, resolution: row.resolution, reason: b.data?.uncertainty ?? null, assumes: b.data?.assumes ?? null, line: b.range?.start });
  }
  db.close();
  return links;
};
const a = attempts(base), b = attempts(branch);
const lines = [];
const totals = { links: 0, baseL2: 0, branchL2: 0, lost: 0, gained: 0, retargeted: 0 };
for (const [id, attempt] of [...a].sort()) {
  if (!b.has(id)) continue;
  const x = read(attempt), y = read(b.get(id));
  const row = { id, links: y.size, baseL2: 0, branchL2: 0, lost: 0, gained: 0, retargeted: 0, added: 0, removed: 0 };
  for (const [key, l] of x) {
    if (l.level2) row.baseL2++;
    const m = y.get(key);
    if (!m) { row.removed++; continue; }
    if (l.level2 && !m.level2) { row.lost++; lines.push({ id, change: "lost", key, base: l, branch: m }); }
    else if (!l.level2 && m.level2) { row.gained++; lines.push({ id, change: "gained", key, base: l, branch: m }); }
    else if (l.level2 && m.level2 && l.target !== m.target) { row.retargeted++; lines.push({ id, change: "retargeted", key, base: l, branch: m }); }
  }
  for (const [key, l] of y) {
    if (l.level2) row.branchL2++;
    if (!x.has(key)) row.added++;
  }
  for (const k of Object.keys(totals)) totals[k] += row[k];
  console.log(JSON.stringify(row));
}
console.log(JSON.stringify({ totals, base: (100 * totals.baseL2 / totals.links).toFixed(2), branch: (100 * totals.branchL2 / totals.links).toFixed(2) }));
writeFileSync(out, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
