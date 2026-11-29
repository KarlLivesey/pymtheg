// Every Go link whose stored row differs between two cold stores of a pin.
import { DatabaseSync } from "node:sqlite";
const [a, b, pin] = process.argv.slice(2);
const load = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  const symbols = new Map(db.prepare("SELECT id, body FROM graph_symbols").all().map((r) => [r.id, JSON.parse(r.body)]));
  const cands = new Map();
  for (const r of db.prepare("SELECT link, symbol FROM graph_candidates").all()) {
    if (!cands.has(r.link)) cands.set(r.link, []);
    cands.get(r.link).push(r.symbol);
  }
  const libs = new Map();
  const named = new Set();
  for (const r of db.prepare("SELECT link, unit, symbol FROM graph_library_targets").all()) {
    if (!libs.has(r.link)) libs.set(r.link, []);
    libs.get(r.link).push(`${r.unit}:${r.symbol ?? ""}`);
    if (r.symbol) named.add(r.link);
  }
  const links = new Map();
  for (const r of db.prepare("SELECT id, file, target, body FROM graph_links").all()) {
    const body = JSON.parse(r.body);
    if (body.module !== "go") continue;
    links.set(r.id, { level2: !!r.target || named.has(r.id) || (body.kind === "imports" && libs.has(r.id)), file: r.file, range: body.range, name: body.targetName, kind: body.kind, resolution: body.resolution, target: r.target, cands: (cands.get(r.id) ?? []).sort(), libs: (libs.get(r.id) ?? []).sort(), data: JSON.stringify(body.data ?? {}) });
  }
  db.close();
  return { symbols, links };
};
const A = load(a), B = load(b);
const name = (S, id) => { if (!id) return null; const sym = S.symbols.get(id); return sym ? `${sym.file}#${sym.identity}` : id; };
const changed = [];
for (const [id, la] of A.links) {
  const lb = B.links.get(id);
  if (!lb) { changed.push({ id, file: la.file, name: la.name, change: "removed" }); continue; }
  if (la.resolution !== lb.resolution || la.target !== lb.target || la.cands.join() !== lb.cands.join() || la.libs.join() !== lb.libs.join() || la.data !== lb.data)
    changed.push({ file: la.file, range: la.range, name: la.name, kind: la.kind, main: [la.resolution, name(A, la.target), la.cands.map((c) => name(A, c)), la.libs], head: [lb.resolution, name(B, lb.target), lb.cands.map((c) => name(B, c)), lb.libs], dataChanged: la.data !== lb.data });
}
for (const id of B.links.keys()) if (!A.links.has(id)) changed.push({ id, file: B.links.get(id).file, change: "added" });
const level2 = (S) => [...S.links.values()].filter((l) => l.level2).length;
console.log(JSON.stringify({ pin, links: A.links.size, changed: changed.length, level2Main: level2(A), level2Head: level2(B), linksHead: B.links.size }));
for (const c of changed) console.error(JSON.stringify({ pin, ...c }));
