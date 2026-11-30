// SPDX-License-Identifier: MIT
// Usage: node evidence/c-71/delta.mjs INSTALLED-EXPORT... > delta.json
//
// Recomputes the coverage-120 TypeScript paired score (installed graph where
// usable, bare fallback otherwise) and then substitutes each C-71 attempt in
// the INSTALLED-EXPORT files (coverage-export.mjs --refresh output for the
// rerun pins). The baseline is checked against the stored coverage-120 totals
// first. Every export must be an installed-mode export of the coverage-120
// build, and every attempt in it must match its pin in sweep/repos-120.json
// (repository, commit and language). A pin may appear in one export only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryModuleLinks } from "../../scripts/sweep/coverage-rules.mjs";

const module = "typescript";

export function delta({ baseline, pins, original, exports }) {
  const pinById = new Map(pins.map((pin) => [pin.id, pin]));
  const originalIds = new Set(original.map(({ id }) => id));
  const bareById = new Map(baseline.attempts.bare.map((attempt) => [attempt.id, attempt]));
  const installedById = new Map(baseline.attempts.installed.map((attempt) => [attempt.id, attempt]));
  for (const attempt of [...baseline.attempts.bare, ...baseline.attempts.installed])
    if (pinById.get(attempt.id)?.commit !== attempt.commit) throw Error(`Baseline attempt ${attempt.id} does not match its pin`);

  const seen = new Set();
  const rerun = [];
  for (const input of exports) {
    if (input.mode !== "installed") throw Error("Expected an installed-mode export");
    if (input.release?.sha256 !== baseline.build.sha256) throw Error("Export build differs from the coverage-120 build");
    for (const attempt of input.repos) {
      const pin = pinById.get(attempt.id);
      if (!pin) throw Error(`Export attempt ${attempt.id} is not a pinned repository`);
      if (attempt.commit !== pin.commit) throw Error(`Export attempt ${attempt.id} is at ${attempt.commit}, not pin ${pin.commit}`);
      if (attempt.language !== pin.language || pin.language !== module)
        throw Error(`Export attempt ${attempt.id} is not a TypeScript pin attempt`);
      if (seen.has(attempt.id)) throw Error(`A pin appears in two exports: ${attempt.id}`);
      seen.add(attempt.id);
      rerun.push(attempt);
    }
  }

  const usable = (attempt) => attempt?.counts && attempt.install === "installed";
  const row = (attempt, source) => ({
    id: attempt.id, commit: attempt.commit, source,
    links: attempt.counts?.[module]?.links ?? 0,
    level2: attempt.counts?.[module]?.level2 ?? 0,
    moduleLinks: attempt.moduleLinks?.[module] ?? 0,
    finished: Boolean(attempt.counts),
  });
  const before = pins.filter(({ language }) => language === module).map(({ id }) => {
    const bare = bareById.get(id);
    if (!bare) throw Error(`Missing baseline bare attempt for ${id}`);
    return usable(installedById.get(id)) ? row(installedById.get(id), "installed") : row(bare, "bare");
  });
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

  const replaced = new Map(rerun.filter((attempt) => attempt.counts && attempt.install?.status === "installed")
    .map((attempt) => [attempt.id, { ...attempt, moduleLinks: { [module]: libraryModuleLinks([attempt], module) } }]));
  const after = before.map((entry) => replaced.has(entry.id) ? row(replaced.get(entry.id), "installed (C-71)") : entry);
  const cohorts = (rows) => ({ all: total(rows), original: total(rows.filter(({ id }) => originalIds.has(id))),
    added: total(rows.filter(({ id }) => !originalIds.has(id))) });
  return {
    build: exports[0]?.release, baselineBuild: baseline.build,
    pins: rerun.map((attempt) => ({
      id: attempt.id, commit: attempt.commit, outcome: attempt.outcome, install: attempt.install?.status,
      installReason: attempt.install?.reason, missingCount: attempt.install?.missingCount,
      manager: attempt.install?.manager, version: attempt.install?.version,
      usable: replaced.has(attempt.id),
      ...(attempt.counts && { counts: attempt.counts[module], moduleLinks: libraryModuleLinks([attempt], module) }),
      bare: bareById.get(attempt.id)?.counts?.[module],
      bareModuleLinks: bareById.get(attempt.id)?.moduleLinks?.[module],
    })),
    before: cohorts(before), after: cohorts(after),
    deltaPercentagePoints: Number((total(after).percent - total(before).percent).toFixed(4)),
    installedPins: { before: before.filter(({ source }) => source !== "bare").length,
      after: after.filter(({ source }) => source !== "bare").length },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  console.log(JSON.stringify(delta({
    baseline: read(new URL("../coverage-120/results.json", import.meta.url)),
    pins: read(new URL("../../sweep/repos-120.json", import.meta.url)),
    original: read(new URL("../../sweep/repos.json", import.meta.url)),
    exports: process.argv.slice(2).map(read),
  }), null, 2));
}
