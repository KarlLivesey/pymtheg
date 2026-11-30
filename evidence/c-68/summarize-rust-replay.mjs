// SPDX-License-Identifier: MIT
// Usage: node evidence/c-68/summarize-rust-replay.mjs RUST-EXPORT.json
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { missGroups, usedToolchain } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { libraryModuleLinks, libraryModuleRow } from "../../scripts/sweep/coverage-rules.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url)).filter(({ language }) => language === "rust");
const baseline = read(new URL("../coverage-120/results.json", import.meta.url));
const source = new Map(baseline.attempts.bare.map((row) => [row.id, row]));
const replay = read(process.argv[2]);
assert.equal(replay.mode, "rust-toolchain");
assert.match(replay.release?.sha256, /^[a-f0-9]{64}$/);
const byId = new Map(replay.repos.map((repo) => [repo.id, repo]));
assert.equal(replay.repos.length, pins.length);
assert.equal(byId.size, pins.length);

function counts(repo, moduleLinks) {
  if (!repo?.counts) return null;
  const { links, level2, assumed, seen = 0 } = repo.counts.rust;
  return { links, level2, assumed, seen, moduleLinks };
}

const attempts = pins.map(({ id, commit }) => {
  const prior = source.get(id);
  const repo = byId.get(id);
  assert.equal(prior?.commit, commit, id);
  assert.equal(repo?.commit, commit, id);
  assert.equal(repo.language, "rust", id);
  const used = usedToolchain(repo);
  const bare = counts(prior, prior.moduleLinks?.rust ?? 0);
  const toolchain = counts(repo, libraryModuleLinks([repo], "rust"));
  if (repo.outcome === "finished") {
    assert.ok(toolchain && Array.isArray(repo.inventory), id);
    const misses = repo.inventory.reduce((sum, row) => sum + (row[0] === "rust" ? row[4] : 0), 0);
    assert.equal(toolchain.links, toolchain.level2 + misses, id);
  } else {
    assert.equal(toolchain, null, id);
  }
  return {
    id, commit, outcome: repo.outcome, wallSeconds: repo.wallSeconds,
    ...(repo.failure?.stage && { stage: repo.failure.stage }),
    cold: repo.toolchain?.state,
    warm: repo.warmToolchainState,
    used, bare, toolchain,
  };
});

function total(values) {
  const sum = { pins: 0, links: 0, level2: 0, assumed: 0, seen: 0, moduleLinks: 0 };
  for (const value of values.filter(Boolean)) {
    sum.pins++;
    for (const field of ["links", "level2", "assumed", "seen", "moduleLinks"]) sum[field] += value[field];
  }
  return { ...sum, gapTo90: Math.max(0, Math.ceil(9 * sum.links / 10) - sum.level2 - sum.moduleLinks) };
}

const used = attempts.filter((row) => row.used);
const matched = used.filter((row) => row.bare);
const warmBlockers = missGroups(replay.repos.filter(usedToolchain).map(({ id, inventory }) => ({
  id, inventory: inventory.filter((row) => !libraryModuleRow(row)),
})), "rust").map(({ reason, count, pins: affected }) => ({ reason, links: count, pins: affected.size }));

console.log(JSON.stringify({
  build: replay.release,
  bareBuild: baseline.build,
  bare: total(attempts.map((row) => row.bare)),
  paired: total(attempts.map((row) => row.used ? row.toolchain : row.bare)),
  used: total(used.map((row) => row.toolchain)),
  matched: { bare: total(matched.map((row) => row.bare)), toolchain: total(matched.map((row) => row.toolchain)) },
  warmBlockers,
  attempts,
}, null, 2));
