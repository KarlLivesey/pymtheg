// Compare every Rust link of two sweep scratch folders: gained, lost, changed.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, statSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [baseDir, candDir, outDir] = process.argv.slice(2);
const repos = JSON.parse(readFileSync(join(candDir, "rust.json"), "utf8"));
function store(scratch, repo) {
  const dir = join(scratch, "work", repo.id, repo.commit);
  if (!existsSync(dir)) return null;
  const attempts = readdirSync(dir).map((a) => join(dir, a, "checkout/.pymtheg/rebuildable/graph.sqlite")).filter(existsSync);
  attempts.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return attempts[0] ?? null;
}
function read(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const lib = db.prepare("SELECT ecosystem,unit,symbol FROM graph_library_targets WHERE link=? AND role='target'");
  const sym = new Map(db.prepare("SELECT id,file,json_extract(body,'$.identity') AS identity FROM graph_symbols").all().map((s) => [s.id, `${s.file}#${s.identity}`]));
  const out = new Map();
  for (const r of db.prepare("SELECT id,file,kind,body,target,resolution FROM graph_links WHERE module='rust'").iterate()) {
    const b = JSON.parse(r.body);
    let key = `${r.file}|${r.kind}|${b.range.start}|${b.range.end}|${b.targetName}`;
    while (out.has(key)) key += "+";
    let value = null;
    if (r.resolution === "resolved") value = `sym:${sym.get(r.target) ?? r.target}`;
    else { const l = lib.get(r.id); if (l?.symbol) value = `lib:${l.ecosystem}:${l.unit}:${l.symbol}`; }
    out.set(key, { value, resolution: r.resolution, reason: b.data?.uncertainty ?? null, assumes: b.data?.assumes ?? null, line: b.range.start });
  }
  db.close();
  return out;
}
const summary = [];
const gained = [], lost = [], changed = [];
const only = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
for (const repo of repos) {
  if (only && !only.has(repo.id)) continue;
  const a = store(baseDir, repo), b = store(candDir, repo);
  if (!a || !b) { summary.push({ repo: repo.id, missing: !a ? "base" : "cand" }); continue; }
  const A = read(a), B = read(b);
  let total = 0, baseDef = 0, candDef = 0, g = 0, lo = 0, ch = 0, onlyA = 0, onlyB = 0;
  for (const [k, x] of A) {
    const y = B.get(k);
    if (!y) { onlyA++; continue; }
    total++;
    if (x.value) baseDef++;
    if (y.value) candDef++;
    if (!x.value && y.value) { g++; gained.push({ repo: repo.id, key: k, value: y.value, was: x.reason, assumes: y.assumes }); }
    else if (x.value && !y.value) { lo++; lost.push({ repo: repo.id, key: k, value: x.value, now: y.reason }); }
    else if (x.value && y.value && x.value !== y.value) { ch++; changed.push({ repo: repo.id, key: k, from: x.value, to: y.value }); }
  }
  for (const k of B.keys()) if (!A.has(k)) onlyB++;
  summary.push({ repo: repo.id, total, baseDef, candDef, gained: g, lost: lo, changed: ch, onlyBase: onlyA, onlyCand: onlyB });
  console.error(repo.id, g, lo, ch);
}
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
writeFileSync(join(outDir, "gained.jsonl"), gained.map((x) => JSON.stringify(x)).join("\n"));
writeFileSync(join(outDir, "lost.jsonl"), lost.map((x) => JSON.stringify(x)).join("\n"));
writeFileSync(join(outDir, "changed.jsonl"), changed.map((x) => JSON.stringify(x)).join("\n"));
