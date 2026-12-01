// SPDX-License-Identifier: MIT
// C-99: pairs a candidate TypeScript cohort run with a reference run of the
// same pins. For each pin and mode where both attempts finished, every
// stored link is matched by file, kind, range, written name and order;
// gained, lost (withdrawn) and changed (retargeted) definite targets are
// counted, and every withdrawal and retarget is listed. Level 2 comes from
// each run's standard export. The paired score uses the installed result
// when that attempt finished, otherwise the source-only result when that
// finished (an explicit fallback), otherwise nothing.
// Usage: node compare-40.mjs REF_DIR REF_WORK CAND_DIR CAND_WORK OUT
//   *_DIR holds <mode>/results.json and <mode>/export.json for the modes
//   source-only and installed; *_WORK is the scratch root of each mode's
//   attempts (attempt paths in results.json are relative to <WORK>/<mode>).
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [refDir, refWork, candDir, candWork, out] = process.argv.slice(2);
const modes = ["source-only", "installed"];
const load = (dir, mode, name) => JSON.parse(readFileSync(join(dir, mode, name), "utf8"));

function read(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const links = new Map();
  for (const row of db.prepare(`SELECT l.file,l.kind,l.resolution,l.body,s.file AS tfile,json_extract(s.body,'$.identity') AS tid,
      t.ecosystem,t.unit,t.symbol FROM graph_links l LEFT JOIN graph_symbols s ON s.id=l.target
      LEFT JOIN graph_library_targets t ON t.link=l.id AND t.role='target' ORDER BY l.file,l.id`).iterate()) {
    const body = JSON.parse(row.body);
    const site = [row.file, row.kind, body.range?.start, body.range?.end, body.targetName].join("\0");
    let key = site;
    for (let n = 1; links.has(key); n++) key = `${site}\0${n}`;
    const target = row.resolution === "resolved" && row.tfile ? `${row.tfile}#${row.tid}`
      : row.resolution === "library" && row.unit ? `${row.ecosystem}:${row.unit}#${row.symbol ?? ""}` : null;
    links.set(key, { file: row.file, kind: row.kind, start: body.range?.start, outcome: row.resolution, reason: body.data?.reason ?? "", target });
  }
  db.close();
  return links;
}

function compare(basePath, candidatePath) {
  const base = read(basePath), candidate = read(candidatePath);
  const result = { links: [base.size, candidate.size], missing: 0, added: 0, gained: 0, lost: 0, changed: 0, outcome: 0, withdrawals: [], retargets: [] };
  for (const [key, before] of base) {
    const after = candidate.get(key);
    if (!after) { result.missing++; continue; }
    if (before.outcome === after.outcome && before.target === after.target && before.reason === after.reason) continue;
    if (before.target && !after.target) { result.lost++; result.withdrawals.push({ file: before.file, start: before.start, kind: before.kind, before: before.target, after: `${after.outcome}:${after.reason}` }); }
    else if (before.target && after.target) { result.changed++; result.retargets.push({ file: before.file, start: before.start, kind: before.kind, before: before.target, after: after.target }); }
    else if (after.target) result.gained++;
    else result.outcome++;
  }
  for (const key of candidate.keys()) if (!base.has(key)) result.added++;
  return result;
}

const pins = [];
const exported = (dir, mode) => {
  const path = join(dir, mode, "export.json");
  return existsSync(path) ? new Map(JSON.parse(readFileSync(path, "utf8")).repos.map((r) => [r.id, r])) : new Map();
};
const ref = Object.fromEntries(modes.map((m) => [m, { results: load(refDir, m, "results.json"), export: exported(refDir, m) }]));
const cand = Object.fromEntries(modes.map((m) => [m, { results: load(candDir, m, "results.json"), export: exported(candDir, m) }]));
const builds = Object.fromEntries(modes.map((m) => [m, { reference: ref[m].results.release.sha256, candidate: cand[m].results.release.sha256 }]));
const ids = [...new Set(modes.flatMap((m) => [...ref[m].results.repos, ...cand[m].results.repos].map((r) => r.id)))].sort();
const totals = { reference: { links: 0, level2: 0 }, candidate: { links: 0, level2: 0 } };
for (const id of ids) {
  const pin = { id, modes: {} };
  for (const mode of modes) {
    const a = ref[mode].results.repos.find((r) => r.id === id);
    const b = cand[mode].results.repos.find((r) => r.id === id);
    const entry = {
      reference: a ? { outcome: a.outcome, ...(a.failure && { stage: a.failure.stage, message: (a.failure.message ?? "").slice(0, 100) }) } : null,
      candidate: b ? { outcome: b.outcome, ...(b.failure && { stage: b.failure.stage, message: (b.failure.message ?? "").slice(0, 100) }),
        ...(b.cold && { cold: { wallSeconds: b.cold.wallSeconds, peakRssKiB: b.cold.peakRssKiB, status: b.cold.status } }),
        ...(b.warm && { warm: { status: b.warm.status, unchanged: b.warm.unchanged } }) } : null,
      level2: {
        reference: ref[mode].export.get(id)?.counts?.typescript ?? null,
        candidate: cand[mode].export.get(id)?.counts?.typescript ?? null,
      },
    };
    if (a?.outcome === "finished" && b?.outcome === "finished") {
      const basePath = join(refWork, mode, a.attempt, "checkout/.pymtheg/rebuildable/graph.sqlite");
      const candPath = join(candWork, mode, b.attempt, "checkout/.pymtheg/rebuildable/graph.sqlite");
      entry.links = existsSync(basePath) && existsSync(candPath) ? compare(basePath, candPath) : { unavailable: "graph missing" };
    }
    pin.modes[mode] = entry;
  }
  // Paired score: installed if finished, else source-only fallback if finished.
  for (const side of ["reference", "candidate"]) {
    const pick = ["installed", "source-only"].find((m) => pin.modes[m][side]?.outcome === "finished" && pin.modes[m].level2[side]);
    pin[`paired_${side}`] = pick ? { mode: pick, ...pin.modes[pick].level2[side] } : null;
    if (pick) { totals[side].links += pin.modes[pick].level2[side].links; totals[side].level2 += pin.modes[pick].level2[side].level2; }
  }
  pins.push(pin);
}
const result = { builds, totals, pins };
writeFileSync(out, JSON.stringify(result, null, 1) + "\n");
const summary = pins.map((p) => [p.id,
  ...modes.map((m) => {
    const e = p.modes[m];
    const l = e.links;
    return `${m}: ${e.reference?.outcome ?? "-"}/${e.candidate?.outcome ?? "-"} L2 ${e.level2.reference?.level2 ?? "-"}->${e.level2.candidate?.level2 ?? "-"}` +
      (l && !l.unavailable ? ` +${l.gained} -${l.lost} ~${l.changed} o${l.outcome}${l.missing || l.added ? ` miss${l.missing}/add${l.added}` : ""}` : "");
  })].join(" | "));
console.log(JSON.stringify({ builds, totals }));
console.log(summary.join("\n"));
