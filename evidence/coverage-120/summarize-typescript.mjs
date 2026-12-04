// SPDX-License-Identifier: MIT
// Usage: node summarize-typescript.mjs BARE_EXPORT INSTALLED_EXPORT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  missColumns,
  pairedRepos,
  score,
} from "../../scripts/sweep/coverage-refresh-data.mjs";
import { libraryModuleLinks } from "../../scripts/sweep/coverage-rules.mjs";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const language = "typescript";
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url))
  .filter((pin) => pin.language === language);
const [bare, installed] = process.argv.slice(2).map(read);
assert.deepEqual(bare.release, installed.release);
assert.match(bare.release.sha256, /^[0-9a-f]{64}$/);

function orderedAttempts(input, mode) {
  assert.equal(input.mode, mode);
  assert.deepEqual(input.missColumns, missColumns);
  assert.equal(input.repos.length, pins.length);
  const byId = new Map(input.repos.map((repo) => [repo.id, repo]));
  assert.equal(byId.size, pins.length);
  return pins.map(({ id, commit }) => {
    const repo = byId.get(id);
    assert.equal(repo?.commit, commit, id);
    assert.equal(repo.language, language, id);
    return repo;
  });
}

function totals(repos) {
  const coverage = score(repos, language, true);
  const moduleLinks = libraryModuleLinks(repos, language, true);
  const totalLevel2 = coverage.level2 + moduleLinks;
  return {
    ...coverage,
    moduleLinks,
    totalLevel2,
    pinsWithLinks: repos.filter((repo) => repo.counts?.[language].links > 0).length,
    percent: coverage.links ? 100 * totalLevel2 / coverage.links : null,
    gapTo90: Math.max(0, Math.ceil(9 * coverage.links / 10) - totalLevel2),
  };
}

function attempt(repo) {
  return {
    outcome: repo.outcome,
    failedFiles: repo.failedFiles,
    stage: repo.failure?.stage,
    failedExit: repo.failure?.exit,
    coldExit: repo.cold?.exitCode,
    warmExit: repo.warm?.exitCode,
    install: repo.install?.status,
    installReason: repo.install?.reason,
    score: repo.counts ? totals([repo]) : null,
  };
}

const sourceOnly = orderedAttempts(bare, "source-only (default)");
const withDeclarations = orderedAttempts(installed, "installed");
const paired = pairedRepos(sourceOnly, withDeclarations, "installed");
console.log(JSON.stringify({
  release: bare.release,
  sourceOnly: totals(sourceOnly),
  paired: totals(paired),
  attempts: pins.map(({ id, commit }, i) => ({
    id,
    commit,
    sourceOnly: attempt(sourceOnly[i]),
    installed: attempt(withDeclarations[i]),
    scoredFrom: paired[i].counts
      ? paired[i] === withDeclarations[i] ? "installed" : "source-only"
      : null,
  })),
}, null, 2));
