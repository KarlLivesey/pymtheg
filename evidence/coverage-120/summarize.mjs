// SPDX-License-Identifier: MIT
// Usage: node evidence/coverage-120/summarize.mjs DIRECTORY > summary.json
// DIRECTORY contains the four exports from coverage-export.mjs --refresh.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  missGroups, pairedRepos, score, verifyModes,
} from "../../scripts/sweep/coverage-refresh-data.mjs";
import {
  libraryModuleLinks, libraryModuleRow,
} from "../../scripts/sweep/coverage-rules.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url));
const original = read(new URL("../../sweep/repos.json", import.meta.url));
const oldIds = new Set(original.map(({ id }) => id));
const previous = JSON.parse(gunzipSync(readFileSync(
  new URL("../sw-6/coverage-plan-input.json.gz", import.meta.url),
))).modes;
const alternateModes = { go: "go-toolchain", rust: "rust-toolchain", typescript: "installed" };
const directory = process.argv[2];
const modes = Object.fromEntries(["bare", ...Object.values(alternateModes)].map((mode) =>
  [mode, read(join(directory, `${mode}-export.json`))]));
verifyModes(modes, pins);

function measure(repos, module, own = false) {
  const { links, level2, assumed, seen } = score(repos, module, own);
  const moduleLinks = libraryModuleLinks(repos, module, own);
  return {
    finished: repos.filter((repo) => repo.counts && (!own || repo.language === module)).length,
    links, level2, assumed, ...(seen !== undefined && { seen }), moduleLinks,
    gapTo90: Math.max(0, Math.ceil(9 * links / 10) - level2 - moduleLinks),
  };
}

function common(current, historical, module) {
  const comparable = new Set(current.filter((repo) => repo.language === module && repo.counts)
    .map(({ id, commit }) => `${id}@${commit}`));
  const then = historical.filter((repo) => repo.counts && comparable.has(`${repo.id}@${repo.commit}`));
  const matched = new Set(then.map(({ id }) => id));
  const now = current.filter(({ id }) => matched.has(id));
  return { earlier: measure(then, module, true), current: measure(now, module, true) };
}

const bare = modes.bare.repos;
const languages = {};
for (const [module, alternate] of Object.entries(alternateModes)) {
  const alternateRepos = modes[alternate].repos;
  const paired = pairedRepos(bare, alternateRepos, alternate);
  const alternateById = new Map(alternateRepos.map((repo) => [repo.id, repo]));
  const ready = paired.filter((repo) => alternateById.get(repo.id) === repo);
  const readyIds = new Set(ready.map(({ id }) => id));
  const previousBare = previous.bare.repos;
  const previousPaired = previous[alternate]
    ? pairedRepos(previousBare, previous[alternate].repos, alternate)
    : null;
  const cohort = (repos) => ({
    all: measure(repos, module, true),
    original: measure(repos.filter(({ id }) => oldIds.has(id)), module, true),
    added: measure(repos.filter(({ id }) => !oldIds.has(id)), module, true),
    bySourceLanguage: measure(repos, module),
  });
  const pendingGroups = paired.filter((repo) => repo.language === module).map((repo) => ({
    id: repo.id, inventory: repo.inventory?.filter((row) => !libraryModuleRow(row)),
  }));
  const blockers = missGroups(pendingGroups, module)
    .map(({ reason, count, pins: affected, kinds }) => ({
      reason, links: count, repositories: affected.size, kinds: Object.fromEntries(kinds),
    }));
  languages[module] = {
    bare: cohort(bare), alternate: cohort(paired), alternateOnly: measure(ready, module, true),
    bareOnAlternatePins: measure(bare.filter(({ id }) => readyIds.has(id)), module, true),
    matchedHistoricalBare: common(bare, previousBare, module),
    ...(previousPaired && { matchedHistoricalAlternate: common(paired, previousPaired, module) }),
    blockers,
  };
}

const attempts = Object.fromEntries(Object.entries(modes).map(([mode, { repos }]) =>
  [mode, repos.map((repo) => ({
    id: repo.id, commit: repo.commit, outcome: repo.outcome,
    wallSeconds: repo.wallSeconds, peakRssKiB: repo.peakRssKiB,
    ...(repo.failure?.stage && { stage: repo.failure.stage }),
    ...(repo.cold?.exitCode !== undefined && { coldExit: repo.cold.exitCode }),
    ...(repo.warm?.exitCode !== undefined && { warmExit: repo.warm.exitCode }),
    ...(repo.failedFiles !== undefined && { failedFiles: repo.failedFiles }),
    ...(repo.indexErrors && { indexErrors: repo.indexErrors }),
    ...(repo.documentationPreview && { documentationPreview: repo.documentationPreview }),
    ...(repo.install && { install: repo.install.status }),
    ...(repo.install?.reason && { installReason: repo.install.reason }),
    ...(repo.toolchain && { toolchain: repo.toolchain.state }),
    ...(repo.warmToolchainState && { warmToolchainState: repo.warmToolchainState }),
    ...(repo.counts && { counts: repo.counts, moduleLinks: Object.fromEntries(
      Object.keys(alternateModes).map((module) => [module, libraryModuleLinks([repo], module)]),
    ) }),
  }))]));
console.log(JSON.stringify({ build: modes.bare.release, languages, attempts }, null, 2));
