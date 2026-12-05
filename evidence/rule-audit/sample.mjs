// Sample definite links per language from finished sweep stores.
// usage: node sample.mjs WORKDIR LANG PER_LANG SEED > out.jsonl
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const [work, lang, perLang = "40", seedText = "7"] = process.argv.slice(2);
const exts = { go: [".go"], rust: [".rs"], typescript: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] };
const moduleOf = { go: "go", rust: "rust", typescript: "typescript" };
let seed = Number(seedText);
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const stores = [];
for (const owner of readdirSync(work))
  for (const name of readdirSync(join(work, owner))) {
    const base = join(work, owner, name);
    for (const commit of readdirSync(base))
      for (const run of readdirSync(join(base, commit))) {
        const root = join(base, commit, run, "checkout");
        const db = join(root, ".pymtheg/rebuildable/graph.sqlite");
        if (existsSync(db)) stores.push({ pin: `${owner}/${name}`, root, db });
      }
  }

const texts = new Map();
const text = (root, file) => {
  const key = root + "\0" + file;
  if (!texts.has(key)) {
    try { texts.set(key, readFileSync(join(root, file), "utf8")); } catch { texts.set(key, null); }
  }
  return texts.get(key);
};
const lineOf = (t, at) => {
  if (t == null) return { line: 0, text: "" };
  const before = t.slice(0, at);
  const line = before.split("\n").length;
  const start = before.lastIndexOf("\n") + 1;
  const end = t.indexOf("\n", at);
  return { line, text: t.slice(start, end < 0 ? undefined : end).trim().slice(0, 200) };
};
const shape = (data) => {
  if (!data || typeof data !== "object") return "-";
  if (data.expr && typeof data.expr === "object") return "expr:" + data.expr.k + (data.expr.x?.k ? "/" + data.expr.x.k : "");
  return Object.keys(data).filter((k) => !["range", "conditions"].includes(k)).sort().slice(0, 4).join(",") || "-";
};

const all = [];
for (const store of stores) {
  let db, rows;
  try {
    db = new DatabaseSync(store.db, { readOnly: true });
    rows = db.prepare(
      "select id,file,target,kind,body,resolution from graph_links where module=? and kind!='contains' and resolution in ('resolved','library')",
    ).all(moduleOf[lang]);
  } catch (e) { console.error("skip", store.pin, e.message); continue; }
  if (!rows.length) { db.close(); continue; }
  const symbol = db.prepare("select file,name,kind,body from graph_symbols where id=?");
  const cands = db.prepare("select symbol from graph_candidates where link=?");
  const libs = db.prepare("select role,ecosystem,unit,symbol,evidence from graph_library_targets where link=?");
  // reservoir per stratum
  const strata = new Map();
  for (const row of rows) {
    if (!exts[lang].some((e) => row.file.endsWith(e))) continue;
    const body = JSON.parse(row.body);
    const lib = row.resolution === "library";
    const cand = !lib && !row.target;
    const key = `${row.kind}|${lib ? "lib" : cand ? "set" : "one"}|${shape(body.data)}`;
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(key + " " + (body.targetName ?? ""))) continue;
    let s = strata.get(key);
    if (!s) strata.set(key, (s = { n: 0, pick: null }));
    s.n++;
    if (rand() < 1 / s.n) s.pick = { row, body };
  }
  for (const [key, { n, pick }] of strata) {
    const { row, body } = pick;
    const at = lineOf(text(store.root, row.file), body.range?.start ?? 0);
    const item = { pin: store.pin, stratum: key, stratumSize: n, file: row.file, line: at.line, site: at.text, name: body.targetName, kind: row.kind, data: JSON.stringify(body.data ?? {}).slice(0, 300) };
    const describe = (id) => {
      const s = symbol.get(id);
      if (!s) return { id };
      const b = JSON.parse(s.body);
      const where = lineOf(text(store.root, s.file), b.range?.start ?? 0);
      return { file: s.file, line: where.line, kind: s.kind, name: s.name, decl: where.text };
    };
    if (row.target) item.target = describe(row.target);
    else if (row.resolution === "library") item.library = libs.all(row.id);
    else item.candidates = cands.all(row.id).map((c) => describe(c.symbol)).slice(0, 6);
    const extra = libs.all(row.id);
    if (row.target && extra.length) item.library = extra;
    all.push(item);
  }
  db.close();
}
// choose PER_LANG: round robin over strata (by stratum key), spreading pins
const byKey = new Map();
for (const item of all) {
  const list = byKey.get(item.stratum) ?? [];
  list.push(item);
  byKey.set(item.stratum, list);
}
const keys = [...byKey.keys()].sort((a, b) => {
  const na = byKey.get(a).reduce((x, i) => x + i.stratumSize, 0), nb = byKey.get(b).reduce((x, i) => x + i.stratumSize, 0);
  return nb - na;
});
for (const k of keys) byKey.get(k).sort(() => rand() - 0.5);
const chosen = [];
const pinCount = new Map();
for (let round = 0; chosen.length < Number(perLang) && round < 50; round++)
  for (const k of keys) {
    if (chosen.length >= Number(perLang)) break;
    const list = byKey.get(k);
    list.sort((a, b) => (pinCount.get(a.pin) ?? 0) - (pinCount.get(b.pin) ?? 0));
    const item = list.shift();
    if (!item) continue;
    pinCount.set(item.pin, (pinCount.get(item.pin) ?? 0) + 1);
    chosen.push(item);
  }
for (const item of chosen) console.log(JSON.stringify(item));
console.error(`${lang}: ${stores.length} stores, ${all.length} strata picks, ${keys.length} strata, chose ${chosen.length}`);
