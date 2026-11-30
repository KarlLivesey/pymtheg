// SPDX-License-Identifier: MIT
// Usage: node evidence/c-70/compare.mjs BASE.sqlite FIX.sqlite
import { posix } from "node:path";
import { DatabaseSync } from "node:sqlite";

function read(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const failed = db
      .prepare(
        "SELECT path FROM graph_files WHERE status = 'failed' ORDER BY path",
      )
      .all()
      .map((row) => row.path);
    const links = new Map();
    for (const row of db
      .prepare(
        `
      SELECT l.file, l.kind, l.origin, l.resolution, l.target,
             json_extract(l.body, '$.range') AS range,
             json_extract(l.body, '$.sourceKey') AS owner,
             json_extract(l.body, '$.targetName') AS name,
             json_extract(l.body, '$.data.reason') AS reason,
             s.file AS targetFile, s.kind AS targetKind,
             json_extract(s.body, '$.identity') AS identity,
             json_extract(s.body, '$.ordinal') AS ordinal,
             t.ecosystem, t.unit, t.symbol, t.version
      FROM graph_links l
      LEFT JOIN graph_symbols s ON s.id = l.target
      LEFT JOIN graph_library_targets t ON t.link = l.id AND t.role = 'target'
      WHERE l.module = 'go'
      ORDER BY l.file, l.id
    `,
      )
      .iterate()) {
      const key = site(row);
      const group = links.get(key) ?? [];
      group.push(row);
      links.set(key, group);
    }
    return { failed, links };
  } finally {
    db.close();
  }
}

const packageMembership = ({ kind, origin, owner }) =>
  kind === "contains" && origin === "analysis" && owner === "package";
function site(row) {
  const { file, kind, origin, range, name, owner } = row;
  // Membership originates at the package symbol's host and range. The member
  // filename within the package directory identifies the same relationship.
  return JSON.stringify(
    packageMembership(row)
      ? [posix.dirname(file), kind, origin, null, name, owner]
      : [file, kind, origin, range, name, owner],
  );
}
function identity(row) {
  if (row.targetKind === "package") {
    return [posix.dirname(row.targetFile), row.targetKind, row.identity];
  }
  if (row.target)
    return [row.targetFile, row.targetKind, row.identity, row.ordinal];
  return row.unit ? [row.ecosystem, row.unit, row.symbol, row.version] : null;
}
const outcome = (row) => row.reason ?? row.resolution;
function counts({ failed, links }) {
  const summary = {
    failed,
    links: 0,
    checkout: 0,
    librarySymbols: 0,
    libraryModules: 0,
    invalidCode: 0,
  };
  for (const row of Array.from(links.values()).flat()) {
    summary.links++;
    summary.checkout += Number(
      row.resolution === "resolved" && row.target !== null,
    );
    summary.librarySymbols += Number(
      row.resolution === "library" && Boolean(row.symbol),
    );
    summary.libraryModules += Number(
      row.resolution === "library" &&
        row.kind === "imports" &&
        row.reason === null &&
        row.symbol === null,
    );
    summary.invalidCode += Number(row.reason === "invalid-code");
  }
  return summary;
}

const [beforePath, afterPath] = process.argv.slice(2);
const before = read(beforePath);
const after = read(afterPath);
const addedByFile = {};
const invalidCodeTransitions = {};
const removed = [];
const alteredTargets = [];
const packageHostMoves = {};
const membershipHostMoves = {};
function recordMove(counts, before, after) {
  const move = `${before} → ${after}`;
  counts[move] = (counts[move] ?? 0) + 1;
}
for (const [key, oldGroup] of before.links) {
  const newGroup = after.links.get(key) ?? [];
  if (oldGroup.length > newGroup.length) {
    removed.push({ site: key, count: oldGroup.length - newGroup.length });
  }
  const available = [...newGroup];
  // Match existing definite targets first, including when a site has several
  // rows. Link and symbol IDs are scoped to their own databases.
  for (const old of oldGroup) {
    const target = identity(old);
    if (!target) continue;
    const index = available.findIndex(
      (row) => JSON.stringify(identity(row)) === JSON.stringify(target),
    );
    if (index < 0) {
      alteredTargets.push({
        site: key,
        before: target,
        after: available.map(identity),
      });
      continue;
    }
    const [matched] = available.splice(index, 1);
    if (old.targetKind === "package" && old.targetFile !== matched.targetFile) {
      recordMove(packageHostMoves, old.targetFile, matched.targetFile);
    }
    if (packageMembership(old) && old.file !== matched.file) {
      recordMove(membershipHostMoves, old.file, matched.file);
    }
  }
  const oldInvalid = oldGroup.filter((row) => row.reason === "invalid-code");
  if (oldInvalid.length === available.length) {
    for (const next of available) {
      const result = outcome(next);
      invalidCodeTransitions[result] =
        (invalidCodeTransitions[result] ?? 0) + 1;
    }
  } else if (oldInvalid.length) {
    invalidCodeTransitions.unpaired =
      (invalidCodeTransitions.unpaired ?? 0) + oldInvalid.length;
  }
}
for (const [key, rows] of after.links) {
  const added = rows.length - (before.links.get(key)?.length ?? 0);
  const file = rows[0].file;
  if (added > 0) addedByFile[file] = (addedByFile[file] ?? 0) + added;
}
console.log(
  JSON.stringify(
    {
      before: counts(before),
      after: counts(after),
      addedByFile,
      invalidCodeTransitions,
      removed,
      alteredTargets,
      packageHostMoves,
      membershipHostMoves,
    },
    null,
    2,
  ),
);
