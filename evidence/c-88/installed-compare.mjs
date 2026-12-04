// Compare every stored link of two graphs of the same pinned checkout, keyed
// by file, kind and written range (project IDs differ between runs). Every
// changed row must be a detached `(0, ns.member)` call whose receiver is
// bound once to `require(<specifier>)` and whose new target is that member.
// Usage: node installed-compare.mjs BASE.sqlite CANDIDATE.sqlite CHECKOUT OUT
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [basePath, candidatePath, checkout, output] = process.argv.slice(2);
const definite = new Set(["resolved", "library"]);
function rows(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  const targets = new Map();
  for (const row of db
    .prepare(
      "SELECT link,unit,symbol FROM graph_library_targets WHERE role='target' ORDER BY link,unit,symbol",
    )
    .all()) {
    const list = targets.get(row.link) ?? [];
    list.push(`${row.unit}:${row.symbol}`);
    targets.set(row.link, list);
  }
  const byKey = new Map();
  const counts = {};
  for (const row of db
    .prepare(
      "SELECT l.id,l.file,l.kind,l.body,l.resolution,s.file tfile,json_extract(s.body,'$.identity') tid FROM graph_links l LEFT JOIN graph_symbols s ON s.id=l.target",
    )
    .iterate()) {
    const body = JSON.parse(row.body);
    const key = `${row.file}\0${row.kind}\0${body.range.start}\0${body.range.end}\0${body.targetName ?? body.name ?? ""}`;
    assert.ok(!byKey.has(key), "duplicate key " + key);
    counts[row.resolution] = (counts[row.resolution] ?? 0) + 1;
    byKey.set(key, {
      file: row.file,
      kind: row.kind,
      range: body.range,
      resolution: row.resolution,
      reason: body.data?.reason ?? null,
      target: row.tfile ? `${row.tfile}:${row.tid}` : null,
      libraries: targets.get(row.id) ?? [],
    });
  }
  db.close();
  return { byKey, counts };
}
const base = rows(basePath);
const candidate = rows(candidatePath);
const onlyBase = [...base.byKey.keys()].filter((k) => !candidate.byKey.has(k));
const onlyCandidate = [...candidate.byKey.keys()].filter(
  (k) => !base.byKey.has(k),
);
const transitions = {};
const lostDefinite = [];
const gained = [];
const sources = new Map();
const text = (file) => {
  if (!sources.has(file))
    sources.set(file, readFileSync(join(checkout, file), "utf8"));
  return sources.get(file);
};
for (const [key, before] of base.byKey) {
  const after = candidate.byKey.get(key);
  if (!after) continue;
  const same =
    before.resolution === after.resolution &&
    before.target === after.target &&
    before.reason === after.reason &&
    JSON.stringify(before.libraries) === JSON.stringify(after.libraries);
  if (same) continue;
  const label = `${before.resolution}/${before.reason} -> ${after.resolution}/${after.reason} ${after.libraries.join(",")}`;
  transitions[label] = (transitions[label] ?? 0) + 1;
  if (definite.has(before.resolution)) lostDefinite.push({ before, after });
  if (definite.has(after.resolution)) gained.push(after);
}
// Each gained site: the exact written form, one require binding of its
// receiver in the file, and the stored member as the library symbol.
const verified = { checked: 0, specifiers: {} };
for (const site of gained) {
  const source = text(site.file);
  const written = source.slice(site.range.start, site.range.end);
  const match = /^\(0, ([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\)$/.exec(written);
  assert.ok(match, `${site.file}:${site.range.start} ${written}`);
  const [, receiver, member] = match;
  const bindings = [
    ...source.matchAll(
      new RegExp(
        `(?:var|let|const) ${receiver.replace("$", "\\$")} = require\\("([^"]+)"\\);`,
        "g",
      ),
    ),
  ];
  assert.equal(bindings.length, 1, `${site.file} binding of ${receiver}`);
  const occurrences = source.split(`${receiver} =`).length - 1;
  assert.equal(occurrences, 1, `${site.file} ${receiver} written once`);
  assert.equal(site.libraries.length, 1, `${site.file} one library target`);
  assert.equal(site.libraries[0].split(":")[1], member, `${site.file} member`);
  const specifier = bindings[0][1];
  verified.specifiers[`${specifier} ${site.libraries[0]}`] =
    (verified.specifiers[`${specifier} ${site.libraries[0]}`] ?? 0) + 1;
  verified.checked++;
}
// Twenty gained sites at a fixed seed, with file, line and target, for the
// hand check recorded in the README.
const ordered = gained
  .map((site) => ({ ...site, order: `${site.file}\0${site.range.start}` }))
  .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
let seed = 88;
const sample = [];
const picked = new Set();
while (sample.length < Math.min(20, ordered.length)) {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  const index = seed % ordered.length;
  if (picked.has(index)) continue;
  picked.add(index);
  const site = ordered[index];
  const source = text(site.file);
  sample.push({
    file: site.file,
    line: source.slice(0, site.range.start).split("\n").length,
    written: source.slice(site.range.start, site.range.end),
    target: site.libraries[0],
  });
}
const report = {
  links: { base: base.byKey.size, candidate: candidate.byKey.size },
  resolutions: { base: base.counts, candidate: candidate.counts },
  onlyBase: onlyBase.length,
  onlyCandidate: onlyCandidate.length,
  transitions,
  lostDefinite: lostDefinite.length,
  gainedDefinite: gained.length,
  gainedFiles: new Set(gained.map((site) => site.file)).size,
  verified,
  sample,
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
assert.equal(onlyBase.length + onlyCandidate.length, 0, "same link sites");
assert.equal(lostDefinite.length, 0, "no definite link changed");
