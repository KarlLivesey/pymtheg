// SPDX-License-Identifier: MIT
// C-69 audit: compares the stored links of two graphs of the same checkout.
// Usage: node compare.mjs <base graph.sqlite> <candidate graph.sqlite>
// Prints JSON with outcome transitions, gained, lost and changed definite
// targets, and samples. Paths are checkout-relative.
import { DatabaseSync } from "node:sqlite";

const [basePath, candidatePath] = process.argv.slice(2);
if (!basePath || !candidatePath) throw Error("Use: compare.mjs <base> <candidate>");

function read(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const links = new Map();
  const rows = db
    .prepare(
      `SELECT l.file,l.kind,l.module,l.resolution,l.body,
        s.file AS tfile,json_extract(s.body,'$.identity') AS tidentity,
        t.ecosystem,t.unit,t.symbol
      FROM graph_links l
      LEFT JOIN graph_symbols s ON s.id=l.target
      LEFT JOIN graph_library_targets t ON t.link=l.id AND t.role='target'
      ORDER BY l.file,l.id`,
    )
    .iterate();
  for (const row of rows) {
    const { range, targetName, data = {} } = JSON.parse(row.body);
    const site = [row.file, row.kind, range?.start, range?.end, targetName].join("\0");
    // Links at one site are told apart by their order of appearance.
    let key = site;
    for (let n = 1; links.has(key); n++) key = `${site}\0${n}`;
    const target =
      row.resolution === "resolved" && row.tfile
        ? `${row.tfile}#${row.tidentity}`
        : row.resolution === "library" && row.unit
          ? `${row.ecosystem}:${row.unit}#${row.symbol ?? ""}`
          : null;
    const reason = typeof data.reason === "string" ? data.reason : "";
    links.set(key, {
      file: row.file,
      start: range?.start,
      module: row.module,
      kind: row.kind,
      outcome: row.resolution,
      reason,
      target,
    });
  }
  db.close();
  return links;
}

const base = read(basePath);
const candidate = read(candidatePath);
const transitions = new Map();
const lost = [];
const changed = [];
const gained = [];
const count = (key) => transitions.set(key, (transitions.get(key) ?? 0) + 1);
for (const [key, before] of base) {
  const after = candidate.get(key);
  if (!after) {
    count(`${before.outcome}:${before.reason} -> (missing)`);
    if (before.target) lost.push({ ...before, after: null });
    continue;
  }
  if (before.outcome === after.outcome && before.reason === after.reason && before.target === after.target)
    continue;
  count(`${before.outcome}:${before.reason} -> ${after.outcome}:${after.reason}`);
  if (before.target && !after.target) lost.push({ ...before, after });
  else if (before.target && after.target !== before.target) changed.push({ ...before, after: after.target });
  else if (!before.target && after.target) gained.push({ ...after, before: `${before.outcome}:${before.reason}` });
}
let added = 0;
for (const key of candidate.keys()) if (!base.has(key)) added++;
const byFile = (items) => {
  const files = new Map();
  for (const item of items) {
    const top = item.file.split("/").slice(0, 3).join("/");
    files.set(top, (files.get(top) ?? 0) + 1);
  }
  return Object.fromEntries([...files].sort((a, b) => b[1] - a[1]));
};
const step = Math.max(1, Math.floor(gained.length / 25));
console.log(
  JSON.stringify(
    {
      baseLinks: base.size,
      candidateLinks: candidate.size,
      addedLinks: added,
      transitions: Object.fromEntries([...transitions].sort((a, b) => b[1] - a[1])),
      gainedDefinite: gained.length,
      gainedByDirectory: byFile(gained),
      lostDefinite: lost.length,
      changedDefinite: changed.length,
      lost: lost.slice(0, 50),
      changed: changed.slice(0, 50),
      gainedSample: gained.filter((_, i) => i % step === 0).slice(0, 25),
    },
    null,
    1,
  ),
);
