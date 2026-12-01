// SPDX-License-Identifier: MIT
// C-74 audit: compare every stored link of two finished sweep attempts of the
// same pin (root-only preparation and configured independent roots), site by
// site, under the coverage export's Level 2 rule.
//
//   node evidence/c-74/audit.mjs BEFORE_ATTEMPT AFTER_ATTEMPT > audit.json
//
// Each attempt is a sweep work directory holding checkout/.pymtheg. Output
// names checkout paths, library units and the manifests versions came from.
import { hash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mergedGlobalLevel2, storedLibraryIdentity } from "../../scripts/sweep/coverage-rules.mjs";

const [before, after] = process.argv.slice(2);
if (!before || !after) throw Error("Use: audit.mjs BEFORE_ATTEMPT AFTER_ATTEMPT");
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function load(attempt) {
  const db = new DatabaseSync(join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
  try {
    if (db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()?.value !== "4") throw Error("Expected a schema 4 store");
    const symbol = db.prepare(`SELECT file,name,json_extract(body,'$.kind') AS kind FROM graph_symbols WHERE id=?`);
    const libraryCandidates = db.prepare("SELECT ecosystem,unit,symbol FROM graph_library_targets WHERE link=? AND role='candidate'");
    const checkoutCount = db.prepare("SELECT count(*) AS n FROM graph_candidates WHERE link=?");
    const rows = db.prepare(`SELECT l.file,l.id,l.kind,l.module,l.resolution,l.body,l.target,
        t.unit,t.symbol,t.evidence,t.version,t.version_source
      FROM graph_links l LEFT JOIN graph_library_targets t ON l.resolution='library' AND t.link=l.id AND t.role='target'`).iterate();
    const sites = new Map();
    let duplicates = 0;
    for (const row of rows) {
      const { file, id, module, kind, resolution } = row;
      const { data = {}, range, targetName } = JSON.parse(row.body);
      const key = JSON.stringify([file, module, kind, range?.start ?? null, range?.end ?? null, targetName ?? null]);
      let level2 = false, identity = null, library = null;
      if (resolution === "resolved") {
        level2 = true;
        // The stored target is a checkout symbol or a module (a file key).
        const target = row.target && symbol.get(row.target);
        identity = `checkout ${target ? `${target.file}#${target.name}#${target.kind}` : row.target ?? JSON.stringify(data.targets ?? null)}`;
      } else if (resolution === "library") {
        level2 = storedLibraryIdentity({ file, resolution, library: row }).level === 2;
        library = { unit: row.unit, symbol: row.symbol ?? null, version: row.version ?? null, source: row.version_source ?? null };
        identity = `library ${row.unit} ${row.symbol ?? "(module)"} @${row.version ?? "?"} from ${row.version_source ?? "?"}`;
      } else if (resolution === "ambiguous" && data.mergedGlobal === true) {
        const merged = libraryCandidates.all(id);
        level2 = mergedGlobalLevel2(data, merged, checkoutCount.get(id).n);
        if (level2) identity = `merged ${merged.map((c) => `${c.unit} ${c.symbol}`).sort(compare).join(" | ")}`;
      }
      if (sites.has(key)) duplicates++;
      sites.set(key, { file, module, kind, resolution, level2, identity, library,
        reason: data.reason ?? data.uncertainty ?? null, start: range?.start ?? null, targetName });
    }
    return { sites, duplicates };
  } finally {
    db.close();
  }
}

// Which parts of a library identity changed: the package (unit), the named
// symbol, the recorded version, or only the manifest the version was read from.
const libraryChange = (p, q) => {
  const parts = [];
  if (p.unit !== q.unit) parts.push(`package ${p.unit} -> ${q.unit}`);
  if (p.symbol !== q.symbol) parts.push(p.unit === q.unit ? `symbol in ${q.unit}` : "symbol");
  if (p.version !== q.version) parts.push(`version ${q.unit} ${p.version} -> ${q.version}`);
  else if (p.source !== q.source) parts.push(`version source ${q.unit}`);
  return parts.join("; ");
};

const a = load(before);
const b = load(after);
const rank = (key) => hash("sha256", `c-74\0${key}`);
const groups = new Map();
const transitions = new Map();
const directories = new Map();
const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const add = (category, detail, key, x, y) => {
  const group = groups.get(category) ?? { count: 0, details: new Map(), samples: [] };
  group.count++;
  bump(group.details, detail);
  const site = y ?? x;
  const top = site.file.split("/")[0];
  bump(directories, JSON.stringify([category, top]));
  const entry = { rank: rank(key), file: site.file, module: site.module, kind: site.kind, offset: site.start, target: site.targetName,
    before: x && { resolution: x.resolution, identity: x.identity, reason: x.reason },
    after: y && { resolution: y.resolution, identity: y.identity, reason: y.reason } };
  group.samples.push(entry);
  group.samples.sort((p, q) => compare(p.rank, q.rank));
  if (group.samples.length > 12) group.samples.pop();
  groups.set(category, group);
};
for (const [key, x] of a.sites) {
  const y = b.sites.get(key);
  bump(transitions, `${x.resolution} -> ${y?.resolution ?? "absent"}`);
  if (!y) { add("site-only-before", x.module, key, x, null); continue; }
  if (!x.level2 && y.level2) add("gained", `${x.resolution} -> ${y.resolution}`, key, x, y);
  else if (x.level2 && !y.level2) add("withheld", `${x.resolution} -> ${y.resolution}`, key, x, y);
  else if (x.level2 && y.level2 && x.identity !== y.identity) {
    const detail = x.resolution !== y.resolution ? `${x.resolution} -> ${y.resolution}`
      : x.library && y.library ? libraryChange(x.library, y.library) : `${x.resolution} target`;
    add("changed", detail, key, x, y);
  }
}
for (const [key, y] of b.sites) if (!a.sites.has(key)) add("site-only-after", y.module, key, null, y);

// Level 2 as the refresh export counts it (merged environment globals
// included, library module credit not added); merged globals also apart.
const summary = (sites) => {
  const all = [...sites.values()];
  const level2 = all.filter((site) => site.level2);
  return { links: all.length, level2: level2.length,
    mergedGlobals: level2.filter((site) => site.resolution === "ambiguous").length,
    byModule: Object.fromEntries([...new Set(all.map((site) => site.module))].sort(compare).map((module) =>
      [module, { links: all.filter((site) => site.module === module).length,
        level2: level2.filter((site) => site.module === module).length }])),
    byTopDirectory: Object.fromEntries([...new Set(all.map((site) => site.file.split("/")[0]))].sort(compare).map((top) => {
      const inside = (site) => site.file.split("/")[0] === top;
      return [top, { links: all.filter(inside).length, level2: level2.filter(inside).length,
        mergedGlobals: level2.filter((site) => inside(site) && site.resolution === "ambiguous").length }];
    })) };
};
console.log(JSON.stringify({
  duplicateSites: { before: a.duplicates, after: b.duplicates },
  before: summary(a.sites),
  after: summary(b.sites),
  transitions: Object.fromEntries([...transitions].sort(([p], [q]) => compare(p, q))),
  byTopDirectory: [...directories].map(([key, n]) => [...JSON.parse(key), n]).sort((p, q) => compare(p[0], q[0]) || q[2] - p[2]),
  groups: Object.fromEntries([...groups].map(([category, { count, details, samples }]) => [category, {
    count,
    details: [...details].sort((p, q) => q[1] - p[1] || compare(p[0], q[0])).slice(0, 40),
    samples: samples.map(({ rank, ...sample }) => sample),
  }])),
}, null, 1));
