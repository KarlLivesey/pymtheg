// SPDX-License-Identifier: MIT
// C-57: how two cold stores of one tree (same project id, two builds: main
// and this branch) differ, link by link. A Level 2 link is resolved, or a
// library target with a symbol. Counts Level 2 links lost and gained,
// targets changed, resolutions changed otherwise, and links whose data
// alone changed, with a few examples of each, and every lost Level 2 link
// by what it became. `changes` lists every link that gained or lost Level 2,
// changed target or changed resolution otherwise, or that only one store
// has, with its range and each side's target or candidates as file, name
// and range (for audits).
//   node evidence/c-57/link-diff.mjs <before.sqlite> <after.sqlite> <out.json>
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";

const [before, after, out] = process.argv.slice(2);
if (!out)
  throw Error("usage: link-diff.mjs <before.sqlite> <after.sqlite> <out.json>");

// Each store stays open until the process exits: `changes` looks targets up.
function links(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  {
    const targets = new Map();
    for (const row of db
      .prepare(
        "SELECT link, ecosystem, unit, symbol FROM graph_library_targets WHERE role='target'",
      )
      .iterate())
      targets.set(row.link, {
        key: `${row.ecosystem} ${row.unit} ${row.symbol ?? ""}`,
        symbol: row.symbol !== null,
      });
    const candidates = new Map();
    for (const row of db
      .prepare("SELECT link, symbol FROM graph_candidates")
      .iterate())
      candidates.set(row.link, [
        ...(candidates.get(row.link) ?? []),
        row.symbol,
      ]);
    const symbol = db.prepare(
      "SELECT file, name, body FROM graph_symbols WHERE id=?",
    );
    const where = (id) => {
      const s = id ? symbol.get(id) : undefined;
      return s
        ? {
            file: s.file,
            name: s.name,
            range: JSON.parse(s.body).range ?? null,
          }
        : id;
    };
    const map = new Map();
    for (const row of db
      .prepare(
        "SELECT id, file, kind, resolution, target, body FROM graph_links WHERE module='rust'",
      )
      .iterate()) {
      const library = targets.get(row.id);
      map.set(row.id, {
        file: row.file,
        kind: row.kind,
        name: JSON.parse(row.body).targetName,
        resolution: row.resolution,
        target:
          row.resolution === "library" ? (library?.key ?? null) : row.target,
        level2:
          row.resolution === "resolved" ||
          (row.resolution === "library" && !!library?.symbol),
        body: row.body,
        candidates: candidates.get(row.id) ?? [],
        where,
      });
    }
    return map;
  }
}

const a = links(before),
  b = links(after);
const counts = {
  linksBefore: a.size,
  linksAfter: b.size,
  onlyBefore: 0,
  onlyAfter: 0,
  lostLevel2: 0,
  gainedLevel2: 0,
  targetChanged: 0,
  resolutionChanged: 0,
  dataOnly: 0,
};
const examples = {};
const changes = [];
const side = (z) => ({
  resolution: z.resolution,
  target: z.resolution === "resolved" ? z.where(z.target) : z.target,
  candidates: z.candidates.map((c) => z.where(c)),
  uncertainty: JSON.parse(z.body).data?.uncertainty ?? null,
});
const note = (kind, x, y) => {
  counts[kind]++;
  const z = y ?? x;
  // A row only one store has is tallied by its resolution and level.
  if (!x || !y) {
    const as = `${z.resolution}${z.level2 ? " (Level 2)" : ""}`;
    const tally = (counts[`${kind}As`] ??= {});
    tally[as] = (tally[as] ?? 0) + 1;
  }
  if (kind !== "dataOnly")
    changes.push({
      change: kind,
      file: z.file,
      kind: z.kind,
      name: z.name,
      range: JSON.parse(z.body).range ?? null,
      before: x ? side(x) : null,
      after: y ? side(y) : null,
    });
  const list = (examples[kind] ??= []);
  if (list.length < 10)
    list.push({
      file: (x ?? y).file,
      kind: (x ?? y).kind,
      name: (x ?? y).name,
      before: x ? `${x.resolution} ${x.target ?? ""}` : null,
      after: y ? `${y.resolution} ${y.target ?? ""}` : null,
    });
};
for (const [id, x] of a) {
  const y = b.get(id);
  if (!y) {
    note("onlyBefore", x, null);
    continue;
  }
  if (x.level2 && !y.level2) {
    note("lostLevel2", x, y);
    // Each lost link by what it became, and whether main's one target is
    // still among this branch's candidates.
    const kept = !!x.target && y.candidates.includes(x.target);
    const why = JSON.parse(y.body).data?.uncertainty;
    const as = `${y.resolution}${kept ? " keeping main's target" : ""}${why ? ` (${why})` : ""}`;
    (counts.lostAs ??= {})[as] = (counts.lostAs[as] ?? 0) + 1;
    const list = ((examples.lostAs ??= {})[as] ??= []);
    if (list.length < 10)
      list.push({
        file: y.file,
        kind: y.kind,
        name: y.name,
        before: `${x.resolution} ${x.target ?? ""}`,
        after: y.resolution,
        uncertainty: JSON.parse(y.body).data?.uncertainty ?? null,
        targets: JSON.parse(y.body).data?.targets ?? null,
      });
  } else if (!x.level2 && y.level2) note("gainedLevel2", x, y);
  else if (x.level2 && y.level2 && x.target !== y.target)
    note("targetChanged", x, y);
  else if (x.resolution !== y.resolution || x.target !== y.target)
    note("resolutionChanged", x, y);
  else if (x.body !== y.body) note("dataOnly", x, y);
}
for (const [id, y] of b) if (!a.has(id)) note("onlyAfter", null, y);
writeFileSync(out, JSON.stringify({ counts, examples, changes }, null, 1));
console.log(JSON.stringify(counts));
