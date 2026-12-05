// SPDX-License-Identifier: MIT
// Link changes between two stores of the same tree and project id (main,
// then this build): for the files no config includes on main, links only in
// one store, and links whose target or resolution changed; for all other
// files, the same counts (expected zero).
//   node evidence/ts-split-inferred/compare.mjs <main.sqlite> <build.sqlite>
import { DatabaseSync } from "node:sqlite";

const [left, right] = process.argv.slice(2);
const read = (path) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const inferred = new Set();
    for (const { path: file, body } of db
      .prepare("SELECT path, body FROM graph_files")
      .iterate())
      if (JSON.parse(body).result?.data?.project === null) inferred.add(file);
    const links = new Map();
    for (const link of db
      .prepare(
        `SELECT l.id, l.file, l.target, l.resolution,
           (SELECT group_concat(symbol) FROM (SELECT symbol FROM graph_candidates WHERE link=l.id ORDER BY symbol)) AS candidates,
           (SELECT group_concat(id || ':' || ifnull(symbol,'')) FROM (SELECT id, symbol FROM graph_library_targets WHERE link=l.id ORDER BY id)) AS library
         FROM graph_links l`,
      )
      .iterate())
      links.set(link.id, link);
    return { inferred, links };
  } finally {
    db.close();
  }
};
const a = read(left);
const b = read(right);
const tally = () => ({
  onlyMain: 0,
  onlyBuild: 0,
  resolutionChanged: 0,
  targetChanged: 0,
  lostDefinite: 0,
  gainedDefinite: 0,
});
const result = { inferred: tally(), other: tally(), examples: [] };
for (const [id, link] of a.links) {
  const t = a.inferred.has(link.file) ? result.inferred : result.other;
  const other = b.links.get(id);
  if (!other) {
    t.onlyMain++;
    continue;
  }
  const same = (key) => link[key] === other[key];
  if (!same("resolution")) t.resolutionChanged++;
  if (!same("target") || !same("candidates") || !same("library")) {
    t.targetChanged++;
    if (link.target !== null && other.target === null) t.lostDefinite++;
    if (link.target === null && other.target !== null) t.gainedDefinite++;
    if (result.examples.length < 20)
      result.examples.push({ main: link, build: other });
  }
}
for (const [id, link] of b.links)
  if (!a.links.has(id))
    (a.inferred.has(link.file) ? result.inferred : result.other).onlyBuild++;
console.log(JSON.stringify(result, null, 1));
