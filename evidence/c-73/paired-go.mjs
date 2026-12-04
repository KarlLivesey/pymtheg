// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const pins = read("../../sweep/repos-120.json").filter(({ language }) => language === "go");
const baseline = read("../coverage-120/results.json").attempts;
const seaweedfs = read("../c-70/seaweedfs.json");
const distribution = read("./integrated-distribution.json");
assert.equal(pins.length, 40);
assert.equal(new Set(pins.map(({ id }) => id)).size, pins.length);
assert.equal(pins.find(({ id }) => id === distribution.id)?.commit, distribution.commit);
assert.equal(pins.find(({ id }) => id === "seaweedfs/seaweedfs")?.commit,
  "bf14326c3cba7d3bbd87e7cb55da38da10122955");

for (const [mode, seaweedfsMode] of [["bare", "sourceOnly"], ["go-toolchain", "offlineGo"]]) {
  const prior = new Map(baseline[mode].map((row) => [row.id, row]));
  const distributionNow = distribution.modes[mode];
  assert.equal(distributionNow.outcome, "finished");
  assert.equal(distributionNow.failedFiles, 0);
  assert.equal(distributionNow.cold.exitCode, 0);
  assert.equal(distributionNow.warm.exitCode, 0);
  if (mode === "go-toolchain") assert.equal(distributionNow.toolchain.warm, "used");
  const total = { links: 0, level2: 0, moduleLinks: 0 };
  for (const { id, commit } of pins) {
    const row = prior.get(id);
    assert.equal(row?.commit, commit, id);
    let counts;
    if (id === distribution.id) {
      assert.equal(row.outcome, "killed-for-memory");
      counts = distributionNow;
    } else if (id === "seaweedfs/seaweedfs") {
      const { links, checkout, librarySymbols, libraryModules } = seaweedfs[seaweedfsMode].after;
      counts = { links, level2: checkout + librarySymbols, moduleLinks: libraryModules };
    } else {
      assert.equal(row.outcome, "finished", id);
      if (mode === "go-toolchain") assert.equal(row.warmToolchainState, "used", id);
      counts = { ...row.counts.go, moduleLinks: row.moduleLinks.go };
    }
    for (const field of Object.keys(total)) total[field] += counts[field];
  }
  const includingModules = total.level2 + total.moduleLinks;
  console.log(JSON.stringify({ mode, pins: pins.length, ...total, includingModules,
    percentage: 100 * includingModules / total.links }));
}
