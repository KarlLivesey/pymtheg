// SPDX-License-Identifier: MIT
// Usage: node evidence/c-68/summarize-rust-replay.mjs RUST-EXPORT.json [BARE-EXPORT.json]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { missColumns, missGroups, pairedRepos, usedToolchain } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { libraryModuleLinks, libraryModuleRow, modules } from "../../scripts/sweep/coverage-rules.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url)).filter(({ language }) => language === "rust");
const replay = read(process.argv[2]);
const barePath = process.argv[3];
const byId = verifyExport(replay, "rust-toolchain");
const baseline = barePath ? read(barePath) : read(new URL("../coverage-120/results.json", import.meta.url));
const source = barePath ? verifyExport(baseline, "source-only (default)") :
  new Map(baseline.attempts.bare.map((row) => [row.id, row]));
if (barePath) {
  assert.deepEqual(baseline.release, replay.release, "Expected identical build provenance");
  assert.ok(replay.release.node, "Missing pinned Node version");
}

function verifyExport(input, mode) {
  assert.equal(input.mode, mode);
  assert.match(input.release?.sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(input.missColumns, missColumns);
  const byId = new Map(input.repos.map((repo) => [repo.id, repo]));
  assert.equal(input.repos.length, pins.length, mode);
  assert.equal(byId.size, pins.length, mode);
  for (const { id, commit } of pins) {
    const repo = byId.get(id);
    const label = `${mode}: ${id}`;
    assert.equal(repo?.commit, commit, label);
    assert.equal(repo.language, "rust", label);
    assert.ok(typeof repo.outcome === "string" && repo.outcome.length, label);
    if (repo.outcome !== "finished") {
      assert.equal(repo.counts, undefined, label);
      assert.equal(repo.inventory, undefined, label);
      continue;
    }
    if (barePath && mode === "rust-toolchain") {
      assert.ok(typeof repo.warmToolchainState === "string" && repo.warmToolchainState, `${label}: missing warm route state`);
    }
    assert.ok(Array.isArray(repo.inventory), label);
    for (const [module, kind, outcome, reasons, count] of repo.inventory) {
      assert.ok(modules.includes(module) && kind && ["ambiguous", "library", "unresolved"].includes(outcome) &&
        Array.isArray(reasons) && reasons.every((reason) => typeof reason === "string" && reason) &&
        Number.isSafeInteger(count) && count > 0, label);
    }
    for (const module of modules) {
      const { links, level2, assumed, seen = 0 } = repo.counts[module];
      const misses = repo.inventory.reduce((sum, row) => sum + (row[0] === module ? row[4] : 0), 0);
      assert.ok([links, level2, assumed, seen, misses].every(Number.isSafeInteger) &&
        assumed >= 0 && assumed <= level2 && seen >= 0 && seen <= level2 && links === level2 + misses,
      `${label}/${module}: invalid counts`);
    }
  }
  return byId;
}

function counts(repo, moduleLinks) {
  if (!repo?.counts) return null;
  const { links, level2, assumed, seen = 0 } = repo.counts.rust;
  return { links, level2, assumed, seen, moduleLinks };
}

const attempts = pins.map(({ id, commit }) => {
  const prior = source.get(id);
  const repo = byId.get(id);
  assert.equal(prior?.commit, commit, id);
  const used = usedToolchain(repo);
  const bare = counts(prior, barePath ? libraryModuleLinks([prior], "rust") : prior.moduleLinks?.rust ?? 0);
  const toolchain = counts(repo, libraryModuleLinks([repo], "rust"));
  return {
    id, commit, outcome: repo.outcome, wallSeconds: repo.wallSeconds,
    ...(repo.failure?.stage && { stage: repo.failure.stage }),
    cold: repo.toolchain?.state,
    warm: repo.warmToolchainState,
    used, bare, toolchain,
    ...(barePath && {
      bareOutcome: prior.outcome,
      ...(prior.failure?.stage && { bareStage: prior.failure.stage }),
      failedFiles: repo.failedFiles,
      bareFailedFiles: prior.failedFiles,
      scoredFrom: used ? "rust-toolchain" : bare ? "bare" : null,
    }),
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
const blockers = (repos) => missGroups(repos.map(({ id, inventory }) => ({
  id, inventory: inventory?.filter((row) => !libraryModuleRow(row)),
})), "rust").map(({ reason, count, pins: affected }) => ({ reason, links: count, pins: affected.size }));

console.log(JSON.stringify({
  build: replay.release,
  bareBuild: barePath ? baseline.release : baseline.build,
  bare: total(attempts.map((row) => row.bare)),
  paired: total(attempts.map((row) => row.used ? row.toolchain : row.bare)),
  used: total(used.map((row) => row.toolchain)),
  matched: { bare: total(matched.map((row) => row.bare)), toolchain: total(matched.map((row) => row.toolchain)) },
  warmBlockers: blockers(replay.repos.filter(usedToolchain)),
  ...(barePath && { pairedBlockers: blockers(pairedRepos([...source.values()], replay.repos, "rust-toolchain")) }),
  attempts,
}, null, 2));
