// Usage: node diff.mjs MAIN_SWEEP CAND_SWEEP OUT.json [SAMPLE_N]
// Compares every link and symbol of each pin's main and candidate graphs (read-only).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [mainDir, candDir, out, sampleArg] = process.argv.slice(2);
const SAMPLE = Number(sampleArg ?? 30);

function graphs(dir) {
  const found = new Map();
  const walk = (d, depth) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (e.name.endsWith(".json")) {
        const r = JSON.parse(readFileSync(p, "utf8"));
        const db = join(dir, r.attempt ?? "", "checkout/.pymtheg/rebuildable/graph.sqlite");
        if (r.attempt && existsSync(db) && r.index?.complete !== undefined) found.set(r.id, db);
      }
    }
  };
  walk(join(dir, "installed-records"), 0);
  return found;
}

function read(db) {
  const d = new DatabaseSync(db, { readOnly: true });
  const symbols = new Map();
  for (const s of d.prepare("SELECT id, file, kind, body FROM graph_symbols").iterate()) {
    const b = JSON.parse(s.body);
    symbols.set(s.id, { file: s.file, key: b.key, identity: b.identity, kind: s.kind, range: b.range, local: !!b.data?.scoped });
  }
  const candidates = new Map();
  for (const c of d.prepare("SELECT link, symbol FROM graph_candidates").iterate()) {
    const list = candidates.get(c.link) ?? [];
    list.push(c.symbol);
    candidates.set(c.link, list);
  }
  const libraries = new Map();
  for (const l of d.prepare("SELECT link, unit, symbol FROM graph_library_targets").iterate()) {
    const list = libraries.get(l.link) ?? [];
    list.push(`${l.unit}:${l.symbol ?? ""}`);
    libraries.set(l.link, list);
  }
  const links = new Map();
  const texts = new Map();
  for (const l of d.prepare("SELECT id, file, kind, body, resolution, target FROM graph_links WHERE module='typescript'").iterate()) {
    if (l.kind === "contains") continue;
    const b = JSON.parse(l.body);
    const site = `${l.file}\0${l.kind}\0${b.range.start}\0${b.range.end}\0${b.targetName}`;
    const sym = (id) => { const s = symbols.get(id); return s ? `${s.file}#${s.key}` : `?${id}`; };
    let outcome;
    if (l.resolution === "resolved") outcome = `R ${sym(l.target)}`;
    else if (l.resolution === "ambiguous") outcome = `A ${(candidates.get(l.id) ?? []).map(sym).sort().join("|")}`;
    else if (l.resolution === "library") outcome = `L ${(libraries.get(l.id) ?? []).sort().join("|")}`;
    else outcome = `U ${b.data?.reason ?? ""}`;
    const level2 = l.resolution === "resolved" || (l.resolution === "library" && (libraries.get(l.id) ?? []).every((x) => !x.endsWith(":")));
    links.set(site, { outcome, level2, file: l.file, kind: l.kind, range: b.range, name: b.targetName, target: l.target && symbols.get(l.target) });
  }
  const fileText = (path) => {
    if (!texts.has(path)) texts.set(path, JSON.parse(d.prepare("SELECT body FROM graph_files WHERE path=?").get(path)?.body ?? "{}").text ?? "");
    return texts.get(path);
  };
  return { symbols, links, fileText, close: () => d.close() };
}

const line = (text, at) => {
  const s = text.lastIndexOf("\n", at - 1) + 1;
  const e = text.indexOf("\n", at);
  return { line: text.slice(0, at).split("\n").length, code: text.slice(s, e < 0 ? undefined : e).trim().slice(0, 160) };
};

const mains = graphs(mainDir);
const cands = graphs(candDir);
const report = { pins: [], sample: [] };
const pool = [];
for (const [id, mdb] of [...mains].sort()) {
  const cdb = cands.get(id);
  if (!cdb) continue;
  const m = read(mdb), c = read(cdb);
  const mainKeys = new Set([...m.symbols.values()].map((s) => `${s.file}#${s.kind}#${s.key}`));
  const candKeys = new Set([...c.symbols.values()].map((s) => `${s.file}#${s.kind}#${s.key}`));
  const lostKeys = [...mainKeys].filter((k) => !candKeys.has(k));
  const newSymbols = {};
  for (const s of c.symbols.values()) if (!mainKeys.has(`${s.file}#${s.kind}#${s.key}`)) newSymbols[s.kind] = (newSymbols[s.kind] ?? 0) + 1;
  const pin = { id, symbols: [m.symbols.size, c.symbols.size], newSymbols, lostKeys: lostKeys.length, lostKeySample: lostKeys.slice(0, 5),
    links: [m.links.size, c.links.size], level2: [0, 0], likeForLike: [0, 0], shared: 0, newSites: {}, goneSites: 0,
    definiteChanged: [], changed: {} };
  for (const [site, ml] of m.links) {
    if (ml.level2) pin.level2[0]++;
    const cl = c.links.get(site);
    if (!cl) { pin.goneSites++; if (ml.outcome[0] === "R" || ml.outcome[0] === "L") pin.definiteChanged.push({ site: site.split("\0").join(" "), main: ml.outcome, cand: "(gone)" }); continue; }
    pin.shared++;
    if (ml.level2) pin.likeForLike[0]++;
    if (cl.level2) pin.likeForLike[1]++;
    if (ml.outcome !== cl.outcome) {
      const k = `${ml.outcome.split(" ")[0]}${ml.outcome[0] === "U" ? ":" + ml.outcome.slice(2) : ""} -> ${cl.outcome[0]}`;
      pin.changed[k] = (pin.changed[k] ?? 0) + 1;
      if (ml.outcome[0] === "R" || ml.outcome[0] === "L") pin.definiteChanged.push({ site: site.split("\0").join(" "), main: ml.outcome, cand: cl.outcome });
      else if (cl.outcome[0] === "R") pool.push({ id, site, cl, c, fresh: false });
    }
  }
  for (const [site, cl] of c.links) {
    if (cl.level2) pin.level2[1]++;
    if (m.links.has(site)) continue;
    const k = `${cl.kind} ${cl.outcome[0]}${cl.outcome[0] === "U" ? ":" + cl.outcome.slice(2) : ""}`;
    pin.newSites[k] = (pin.newSites[k] ?? 0) + 1;
    if (cl.outcome[0] === "R") pool.push({ id, site, cl, c, fresh: true });
  }
  if (process.env.RETARGET) {
    for (const d of pin.definiteChanged) {
      const [file, kind, start, end, name] = d.site.split(" ");
      const at = line(c.fileText(file), Number(start));
      const cl = c.links.get([file, kind, start, end, name].join("\0"));
      const t = cl?.target;
      d.view = { repo: id, site: `${file}:${at.line}`, code: at.code, main: d.main.slice(0, 120), cand: d.cand.slice(0, 200),
        targetLine: t ? `${t.file}:${line(c.fileText(t.file), t.range.start).line} ${line(c.fileText(t.file), t.range.start).code}` : null,
        rank: createHash("sha256").update(`tls3:${id}:${d.site}`).digest("hex") };
    }
    pin.definiteChanged.sort((a, b) => (a.view.rank < b.view.rank ? -1 : 1));
  }
  pin.definiteChanged = pin.definiteChanged.slice(0, 40);
  report.pins.push(pin);
  // Sample now, while the graph is open.
  const mine = pool.filter((p) => p.id === id);
  for (const p of mine) p.rank = createHash("sha256").update(`tls:${id}:${p.site}`).digest("hex");
  for (const p of mine) {
    const t = p.cl.target;
    const at = line(p.c.fileText(p.cl.file), p.cl.range.start);
    p.view = { repo: id, site: `${p.cl.file}:${at.line}`, kind: p.cl.kind, name: p.cl.name, code: at.code, newSite: p.fresh,
      target: t ? `${t.file}:${line(p.c.fileText(t.file), t.range.start).line} ${t.identity} (${t.kind})` : null,
      targetCode: t ? line(p.c.fileText(t.file), t.range.start).code : null };
    delete p.c; delete p.cl;
  }
  m.close(); c.close();
}
pool.sort((a, b) => (a.rank < b.rank ? -1 : 1));
// Spread the sample over pins: round-robin by lowest hash.
const byPin = new Map();
for (const p of pool) { const l = byPin.get(p.id) ?? []; l.push(p.view); byPin.set(p.id, l); }
for (let i = 0; report.sample.length < SAMPLE && [...byPin.values()].some((l) => l.length > i); i++)
  for (const l of byPin.values()) if (l[i] && report.sample.length < SAMPLE) report.sample.push(l[i]);
const total = (f) => report.pins.reduce((a, p) => [a[0] + f(p)[0], a[1] + f(p)[1]], [0, 0]);
report.total = { links: total((p) => p.links), level2: total((p) => p.level2), likeForLike: total((p) => p.likeForLike), symbols: total((p) => p.symbols) };
writeFileSync(out, JSON.stringify(report, null, 1));
for (const p of report.pins)
  console.log(`${p.id}: L2 ${(100 * p.level2[0] / p.links[0]).toFixed(2)}% -> ${(100 * p.level2[1] / p.links[1]).toFixed(2)}% (+${p.level2[1] - p.level2[0]} links); like-for-like ${(100 * p.likeForLike[0] / p.shared).toFixed(2)}% -> ${(100 * p.likeForLike[1] / p.shared).toFixed(2)}%; links ${p.links[0]} -> ${p.links[1]}; symbols ${p.symbols[0]} -> ${p.symbols[1]}; lost keys ${p.lostKeys}; definite changed ${p.definiteChanged.length}`);
const t = report.total;
console.log(`TOTAL: L2 ${(100 * t.level2[0] / t.links[0]).toFixed(2)}% -> ${(100 * t.level2[1] / t.links[1]).toFixed(2)}%; like-for-like ${t.likeForLike.join(" -> ")}; links ${t.links.join(" -> ")}; symbols ${t.symbols.join(" -> ")}`);
