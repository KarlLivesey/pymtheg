// SPDX-License-Identifier: MIT
// Usage: node evidence/c-71/delta.mjs INSTALLED-EXPORT... > delta.json
//
// Recomputes the coverage-120 TypeScript paired score (installed graph where
// usable, bare fallback otherwise) and then substitutes each C-71 attempt in
// the INSTALLED-EXPORT files (coverage-export.mjs --refresh output for the
// rerun pins). A pin may appear in one export only. Every export must use the
// coverage-120 build.
// The baseline is checked against the stored coverage-120 totals first.
import { readFileSync } from "node:fs";
import { libraryModuleLinks } from "../../scripts/sweep/coverage-rules.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const baseline = read(new URL("../coverage-120/results.json", import.meta.url));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url));
const original = new Set(read(new URL("../../sweep/repos.json", import.meta.url)).map(({ id }) => id));
const exports = process.argv.slice(2).map(read);
const rerun = { release: exports[0]?.release, repos: exports.flatMap(({ repos }) => repos) };
if (new Set(rerun.repos.map(({ id }) => id)).size !== rerun.repos.length) throw Error("A pin appears in two exports");
for (const { release } of exports)
  if (release?.sha256 !== baseline.build.sha256) throw Error("Export build differs from the coverage-120 build");
const module = "typescript";
const language = new Map(pins.map(({ id, language: own }) => [id, own]));

const usable = (attempt) => attempt?.counts && attempt.install === "installed";
const bareById = new Map(baseline.attempts.bare.map((attempt) => [attempt.id, attempt]));
const installedById = new Map(baseline.attempts.installed.map((attempt) => [attempt.id, attempt]));
const row = (attempt, source) => ({
  id: attempt.id, source,
  links: attempt.counts?.[module]?.links ?? 0,
  level2: attempt.counts?.[module]?.level2 ?? 0,
  moduleLinks: attempt.moduleLinks?.[module] ?? 0,
  finished: Boolean(attempt.counts),
});
const before = [...bareById.values()].filter(({ id }) => language.get(id) === module).map((bare) =>
  usable(installedById.get(bare.id)) ? row(installedById.get(bare.id), "installed") : row(bare, "bare"));

const total = (rows) => {
  const sum = (key) => rows.reduce((value, entry) => value + entry[key], 0);
  const links = sum("links");
  const level2 = sum("level2");
  const moduleLinks = sum("moduleLinks");
  return { finished: rows.filter(({ finished }) => finished).length, links, level2, moduleLinks,
    percent: Number((100 * (level2 + moduleLinks) / links).toFixed(4)),
    gapTo90: Math.max(0, Math.ceil(9 * links / 10) - level2 - moduleLinks) };
};
const stored = baseline.languages[module].alternate.all;
const check = total(before);
for (const key of ["finished", "links", "level2", "moduleLinks", "gapTo90"])
  if (check[key] !== stored[key]) throw Error(`Baseline ${key} ${check[key]} does not match stored ${stored[key]}`);

const pins71 = rerun.repos.map((attempt) => ({
  id: attempt.id, outcome: attempt.outcome, install: attempt.install?.status,
  installReason: attempt.install?.reason, missingCount: attempt.install?.missingCount,
  manager: attempt.install?.manager, version: attempt.install?.version,
  usable: Boolean(attempt.counts && attempt.install?.status === "installed"),
  ...(attempt.counts && { counts: attempt.counts[module],
    moduleLinks: libraryModuleLinks([attempt], module) }),
  bare: bareById.get(attempt.id)?.counts?.[module],
  bareModuleLinks: bareById.get(attempt.id)?.moduleLinks?.[module],
}));
const replaced = new Map(rerun.repos.filter((attempt) => attempt.counts && attempt.install?.status === "installed")
  .map((attempt) => [attempt.id, { ...attempt, moduleLinks: { [module]: libraryModuleLinks([attempt], module) },
    install: "installed" }]));
const after = before.map((entry) => replaced.has(entry.id) ? row(replaced.get(entry.id), "installed (C-71)") : entry);
const cohorts = (rows) => ({ all: total(rows), original: total(rows.filter(({ id }) => original.has(id))),
  added: total(rows.filter(({ id }) => !original.has(id))) });
console.log(JSON.stringify({
  build: rerun.release, baselineBuild: baseline.build, pins: pins71,
  before: cohorts(before), after: cohorts(after),
  deltaPercentagePoints: Number((total(after).percent - total(before).percent).toFixed(4)),
  installedPins: { before: before.filter(({ source }) => source !== "bare").length,
    after: after.filter(({ source }) => source !== "bare").length },
}, null, 2));
