// SPDX-License-Identifier: MIT
// Usage: node evidence/c-73/score-cohort.mjs BARE-EXPORT.json GO-EXPORT.json [PREPARED-EXPORT.json]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pairedRepos, score, usedToolchain } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { libraryModuleLinks } from "../../scripts/sweep/coverage-rules.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url))
  .filter(({ language }) => language === "go");
const [bare, offline, prepared] = process.argv.slice(2).map(read);
assert.equal(bare.mode, "source-only (default)");
assert.equal(offline.mode, "go-toolchain");
assert.deepEqual(offline.release, bare.release);
assert.match(bare.release.sha256, /^[a-f0-9]{64}$/);
assert.equal(pins.length, 40);

function attempts(mode, expected = pins) {
  const byId = new Map(mode.repos.map((repo) => [repo.id, repo]));
  assert.equal(mode.repos.length, expected.length);
  assert.equal(byId.size, expected.length);
  return expected.map(({ id, commit }) => {
    const row = byId.get(id);
    assert.equal(row?.commit, commit, id);
    assert.equal(row.language, "go", id);
    if (row.outcome === "finished") {
      assert.ok(row.counts && Array.isArray(row.inventory), id);
      const open = row.inventory.reduce((sum, item) => sum + (item[0] === "go" ? item[4] : 0), 0);
      assert.equal(row.counts.go.level2 + open, row.counts.go.links, id);
    } else {
      assert.equal(row.counts, undefined, id);
    }
    return {
      id, commit, outcome: row.outcome,
      ...(row.failure?.stage && { stage: row.failure.stage }),
      ...(row.cold && { coldExit: row.cold.exitCode }),
      ...(row.warm && { warmExit: row.warm.exitCode }),
      ...(row.toolchain?.state && { coldToolchain: row.toolchain.state }),
      ...(row.warmToolchainState && { warmToolchain: row.warmToolchainState }),
      ...(row.counts && { ...row.counts.go, failedGoFiles: row.failedModules.go,
        moduleLinks: libraryModuleLinks([row], "go") }),
    };
  });
}

function measure(repos) {
  const { links, level2 } = score(repos, "go", true);
  const moduleLinks = libraryModuleLinks(repos, "go", true);
  const includingModules = level2 + moduleLinks;
  return { pins: repos.filter((repo) => repo.counts).length, links, level2, moduleLinks,
    includingModules, percentage: links ? 100 * includingModules / links : null };
}

let retry;
if (prepared) {
  assert.equal(prepared.mode, offline.mode);
  assert.deepEqual(prepared.release, offline.release);
  const byId = new Map(prepared.repos.map((repo) => [repo.id, repo]));
  const unavailable = new Set(offline.repos.filter((repo) => !usedToolchain(repo)).map((repo) => repo.id));
  for (const id of byId.keys()) assert.ok(unavailable.has(id), id);
  const selected = offline.repos.map((repo) => usedToolchain(byId.get(repo.id)) ? byId.get(repo.id) : repo);
  retry = {
    preparedAttempts: attempts(prepared, pins.filter(({ id }) => byId.has(id))),
    preparedOfflineWithBareFallbacks: measure(pairedRepos(bare.repos, selected, offline.mode)),
    preparedUsedOffline: measure(selected.filter(usedToolchain)),
  };
}

console.log(JSON.stringify({
  build: bare.release,
  attempts: { bare: attempts(bare), offline: attempts(offline) },
  bare: measure(bare.repos),
  offlineWithBareFallbacks: measure(pairedRepos(bare.repos, offline.repos, offline.mode)),
  usedOffline: measure(offline.repos.filter(usedToolchain)),
  ...retry,
}, null, 2));
