// Scores checked links against go/types; field identities compared by file and name.
import { readFileSync } from "node:fs";
const L = readFileSync(process.argv[2], "utf8").trim().split("\n").filter((l) => l.startsWith('{"gotypes"') || l.startsWith('{"query"') || l.startsWith('{"error"')).map(JSON.parse);
const v = {};
const same = (graph, gt) => {
  if (graph === gt) return true;
  const [gf, gi] = graph.split("#"), [tf, ti] = gt.split("#");
  return ti?.startsWith("field.") && gf === tf && gi.split(".").pop() === ti.slice(6);
};
const libOf = (l) => l.map((x) => { const i = x.lastIndexOf(":"); return `lib:${x.slice(0, i)}#${x.slice(i + 1)}`; });
const libSame = (graph, gt) => graph === gt || (gt.includes("#field.") && graph.split("#")[0] === gt.split("#")[0] && graph.split(".").pop() === gt.split(".").pop());
for (const r of L) {
  const q = r.query, g = r.gotypes || [];
  const [, ht, hc, hl] = q.head, [, mt, mc, ml] = q.main;
  const held = (set) => g.some((x) => set.some((y) => same(y, x)));
  let verdict;
  if (!g.length) verdict = "go/types bound nothing";
  else if (ht) verdict = g.some((x) => same(ht, x)) ? "definite = go/types" : "DEFINITE DIFFERS";
  else if (hl.length) verdict = g.some((x) => libOf(hl).some((y) => libSame(y, x))) ? "library = go/types" : "LIBRARY DIFFERS";
  else if (hc.length) verdict = held(hc) ? "candidates hold go/types" : g.every((x) => x.startsWith("lib:")) ? "candidates; go/types: a library" : "CANDIDATES MISS";
  else verdict = g.every((x) => x.startsWith("lib:")) ? "unresolved; go/types: a library" : "unresolved; go/types: project";
  const mainHeld = mt ? g.some((x) => same(mt, x)) : mc.length ? held(mc) : ml.length ? g.some((x) => libOf(ml).includes(x)) : "nothing";
  v[verdict] = (v[verdict] || 0) + 1;
  if (process.argv[3]) console.log(verdict, "| main held:", mainHeld, "|", q.pin, q.file, q.name.slice(0, 50), "| gt", JSON.stringify(g));
}
console.log(JSON.stringify(v));
