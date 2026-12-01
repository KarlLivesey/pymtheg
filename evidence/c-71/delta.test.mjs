// SPDX-License-Identifier: MIT
// node --test evidence/c-71/delta.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { delta } from "./delta.mjs";

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const baseline = read("../coverage-120/results.json");
const pins = read("../../sweep/repos-120.json");
const original = read("../../sweep/repos.json");
const pin = pins.find(({ id }) => id === "mui/material-ui");
const bare = baseline.attempts.bare.find(({ id }) => id === pin.id).counts.typescript;

const attempt = (changes = {}) => ({
  id: pin.id, commit: pin.commit, language: pin.language, outcome: "finished",
  install: { status: "installed", manager: "pnpm" },
  counts: { typescript: { links: bare.links, level2: bare.level2 + 1000, assumed: 0, seen: 0 } },
  inventory: [], ...changes,
});
const exported = (repos, changes = {}) => ({ mode: "installed", release: baseline.build, repos, ...changes });

test("C-71 review: a matching export replaces the pin's bare graph and records its commit", () => {
  const result = delta({ baseline, pins, original, exports: [exported([attempt()])] });
  assert.equal(result.before.all.percent, 77.8872);
  assert.equal(result.after.all.level2, result.before.all.level2 + 1000);
  assert.deepEqual(result.installedPins, { before: 33, after: 34 });
  assert.equal(result.pins[0].commit, pin.commit);
});

test("C-71 review: exports that do not match the fixed manifest or build are refused", () => {
  const refused = (exports, pattern) => assert.throws(() => delta({ baseline, pins, original, exports }), pattern);
  refused([exported([attempt({ commit: "0".repeat(40) })])], /not pin/);
  refused([exported([attempt({ language: "go" })])], /not a TypeScript pin attempt/);
  refused([exported([attempt({ id: "someone/else" })])], /not a pinned repository/);
  const goPin = pins.find(({ language }) => language === "go");
  refused([exported([attempt({ id: goPin.id, commit: goPin.commit, language: "go" })])], /not a TypeScript pin attempt/);
  refused([exported([attempt()]), exported([attempt()])], /two exports/);
  refused([exported([attempt()], { release: { ...baseline.build, sha256: "f".repeat(64) } })], /build differs/);
  refused([exported([attempt()], { mode: "source-only (default)" })], /installed-mode/);
});
