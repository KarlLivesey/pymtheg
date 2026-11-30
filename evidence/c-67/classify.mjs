// Classes of changed links (main → head).
import { readFileSync } from "node:fs";
const L = readFileSync(process.argv[2], "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const t = {};
for (const l of L) {
  if (l.change) { l.cat = l.change; t[l.cat] = (t[l.cat] || 0) + 1; continue; }
  const [ms, mt, mc, ml] = l.main, [hs, ht, hc, hl] = l.head;
  const named = (libs) => libs.some((x) => !x.endsWith(":"));
  let c;
  if (mt && ht && mt !== ht) c = "definite changed";
  else if (mt && !ht) c = hc.length ? (hc.includes(mt) ? "definite → candidates holding it" : "definite → candidates without it") : hl.length ? "definite → library" : "definite lost";
  else if (!mt && ht) c = mc.length ? (mc.includes(ht) ? "candidates → definite (in set)" : "candidates → definite (not in set)") : ml.length ? "library → definite" : "unresolved → definite";
  else if (!mt && !ht) {
    if (!named(ml) && named(hl)) c = mc.length ? "candidates → named library" : "→ named library";
    else if (named(ml) && !named(hl)) c = "named library lost";
    else if (JSON.stringify(ml) !== JSON.stringify(hl)) c = "library changed";
    else if (!mc.length && hc.length) c = "gained candidates";
    else if (mc.length && !hc.length) c = "lost candidates";
    else if (JSON.stringify(mc) !== JSON.stringify(hc)) c = hc.every((x) => mc.includes(x)) ? "candidates narrowed" : mc.every((x) => hc.includes(x)) ? "candidates widened" : "candidates other";
    else if (ms !== hs) c = "status";
    else c = "data only";
  } else c = "data only";
  l.cat = c; t[c] = (t[c] || 0) + 1;
}
console.log(t);
for (const l of L) if (process.argv[3] && new RegExp(process.argv[3]).test(l.cat)) console.log(l.cat, "|", l.pin, l.file, l.name, JSON.stringify(l.main), "->", JSON.stringify(l.head), l.dataChanged ? "data" : "");
