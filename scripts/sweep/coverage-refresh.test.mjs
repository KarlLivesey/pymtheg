// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { auditRange, combineLabels, firstBlocker, itemRange, missColumns, overlayInstalled, pairedRepos, proportionalQuotas, score, storedReasons, verifyModes } from "./coverage-refresh-data.mjs";
import { runTables, scoreTable } from "./coverage-refresh-plan.mjs";
import { selectAttempt } from "./coverage-refresh-export.mjs";

test("multiple stored reasons count the first blocker and preserve secondary reasons", () => {
  const fixture = JSON.parse(readFileSync(new URL("fixtures/protobuf-open-call.json", import.meta.url), "utf8"));
  const goReasons = storedReasons(fixture.data);
  assert.deepEqual(goReasons, ["external-implementers-possible", "structural-match-unverified"]);
  assert.equal(firstBlocker(goReasons, fixture.outcome), "external-implementers-possible");
  const reasons = storedReasons({ reason: "incomplete-config", uncertainty: "missing-type; missing-binding",
    reasonWithoutConfig: "missing-binding", open: { reason: "open", reasons: ["open", "other"] } });
  assert.deepEqual(reasons, ["incomplete-config", "open", "other", "missing-type", "missing-binding"]);
  assert.equal(firstBlocker(reasons, "unresolved"), "incomplete-config");
  assert.equal(firstBlocker([], "library"), "(unit only)");
  assert.equal(firstBlocker([], "unresolved"), "(no reason)");
});

test("a proportional sample uses exact quotas and stable ties", () => {
  assert.deepEqual([...proportionalQuotas([{ reason: "z", count: 3 }, { reason: "a", count: 3 },
    { reason: "b", count: 14 }], 10)], [["a", 2], ["z", 1], ["b", 7]]);
  assert.deepEqual([...proportionalQuotas([], 150)], []);
});

test("installed mode uses scored installs and retains bare observations across languages", () => {
  const bare = [{ id: "ts/one", language: "typescript", counts: { go: { links: 2, level2: 1, assumed: 0 } } },
    { id: "go/one", language: "go", counts: { go: { links: 4, level2: 3, assumed: 1 } } },
    { id: "ts/two", language: "typescript", counts: { go: { links: 5, level2: 4, assumed: 1 } } }];
  const installed = [{ id: "ts/one", language: "typescript", install: { status: "installed" },
    counts: { go: { links: 2, level2: 2, assumed: 0 } } }, { id: "ts/two", install: { status: "failed" } }];
  const paired = pairedRepos(bare, installed, "installed");
  assert.deepEqual(score(paired, "go"), { links: 11, level2: 9, assumed: 2 });
  assert.deepEqual(score(paired, "go", true), { links: 4, level2: 3, assumed: 1 });
  assert.equal(paired[2], bare[2]);
});

test("an installed replay replaces only its pinned receipt and keeps both build identities", () => {
  const commit = "a".repeat(40);
  const old = { id: "ts/one", language: "typescript", commit, outcome: "install-unavailable" };
  const other = { ...old, id: "ts/two", outcome: "finished" };
  const original = { sha256: "b".repeat(64), node: "v24.10.0" };
  const release = { sha256: "c".repeat(64), node: "v24.21.0" };
  const modes = { bare: { release: original }, installed: { release: original, repos: [old, other] } };
  const rerun = { ...old, outcome: "finished", install: { status: "installed" } };
  const replay = { mode: "installed", missColumns, release, repos: [rerun] };
  const measuredCommit = "d".repeat(40);
  assert.deepEqual(overlayInstalled(modes, replay, measuredCommit), {
    ...modes, installed: { release: original, repos: [{ ...rerun, measuredCommit, build: release }, other] },
  });
  assert.throws(() => overlayInstalled(modes, { ...replay, repos: [{ ...rerun, commit: measuredCommit }] }, measuredCommit),
    /Unexpected installed replay attempt/);
});

test("missing review labels cannot be treated as reviewed samples", () => {
  const samples = [{ rank: "one" }, { rank: "two" }];
  assert.throws(() => combineLabels(samples, new Map([["one", { itemAnswer: "yes" }]])), /label every drawn link/);
  const full = combineLabels(samples, new Map([["one", { itemAnswer: "yes" }], ["two", { itemAnswer: "unknown" }]]));
  assert.deepEqual(itemRange(2, full), [1, 2]);
  assert.deepEqual(itemRange(2, []), [0, 2]);
});

test("ceiling bounds retain unread or unrepresented observations", () => {
  const samples = [{ reasons: ["one"], outcome: "unresolved", staticAnswer: "none" },
    { reasons: ["one"], outcome: "unresolved", staticAnswer: "unknown" }];
  const result = auditRange([{ reason: "one", count: 2 }, { reason: "two", count: 2 }], samples, ["none"]);
  assert.deepEqual(result.interval, [0.25, 1]);
  assert.deepEqual(result.observed, [0.25, 1]);
});

test("C-43: an opted-in Rust sweep adds its row beside source only; partial and unavailable pins use the source-only graph", () => {
  const archive = JSON.parse(gunzipSync(readFileSync(new URL("../../evidence/sw-4/coverage-plan-input.json.gz", import.meta.url))));
  const base = JSON.parse(gunzipSync(readFileSync(new URL("../../evidence/sw-3/breakdown.json.gz", import.meta.url))));
  const pins = JSON.parse(readFileSync(new URL("../../sweep/repos.json", import.meta.url), "utf8"));
  const before = scoreTable(archive.modes, base);
  assert.equal(before.includes("| Rust | Opt-in offline toolchain |"), false, "sweeps without the mode keep their table");
  // Each finished Rust pin: the first upgrades 100 misses to Level 2, the second is partial, the rest unavailable.
  const rustPins = archive.modes.bare.repos.filter((repo) => repo.language === "rust");
  const finishedRust = rustPins.filter((repo) => repo.counts);
  const [first, second, third] = finishedRust;
  // D17 clarified: 30 of every 100 upgrades are labelled seen; the export
  // counts them among the Level 2 links (`seen`).
  const upgraded = (repo, n) => ({ ...repo, toolchain: { state: "used", upgradedLinks: n, upgradedSeen: (3 * n) / 10, upgradedNoneSeen: (7 * n) / 10 },
    counts: { ...repo.counts, rust: { ...repo.counts.rust, level2: repo.counts.rust.level2 + n, seen: (3 * n) / 10 } },
    inventory: shrink(repo.inventory, n) });
  const shrink = (inventory, n) => inventory.map((row) => {
    if (row[0] !== "rust" || n === 0) return row;
    const take = Math.min(n, row[4] - 1); n -= take;
    return [row[0], row[1], row[2], row[3], row[4] - take];
  });
  const rust = rustPins.map((repo) => repo === first ? upgraded(repo, 100)
    : repo === second ? { ...upgraded(repo, 50), toolchain: { state: "partial", reason: "offline toolchain index partial" } }
    : repo === third ? { ...upgraded(repo, 50), warmToolchainState: "stale" }
    : { ...repo, toolchain: { state: "unavailable", reason: "offline toolchain unavailable" } });
  const modes = { ...archive.modes, "rust-toolchain": { ...archive.modes["go-toolchain"], mode: "rust-toolchain", repos: rust } };
  verifyModes(modes, pins);
  const paired = pairedRepos(archive.modes.bare.repos, rust, "rust-toolchain");
  assert.equal(paired.find((repo) => repo.id === second.id), second);
  assert.equal(paired.find((repo) => repo.id === third.id), third);
  assert.equal(score(paired, "rust").level2, score(archive.modes.bare.repos, "rust").level2 + 100);
  assert.equal(score(paired, "rust").seen, 30);
  const table = scoreTable(modes, base).split("\n");
  const source = table.findIndex((line) => line.startsWith("| Rust | Source only |"));
  assert.match(table[source + 1], /^\| Rust \| Opt-in offline toolchain \| /);
  assert.ok(table[source + 1].includes((score(archive.modes.bare.repos, "rust").level2 + 100).toLocaleString("en-US")));
  // The third figure: the used record has 30 route answers labelled seen
  // (the partial one is paired with its source-only record).
  assert.ok(
    table[source + 1].includes(`${(score(paired, "rust").level2 - 30).toLocaleString("en-US")} (`) &&
      table[source + 1].includes("counting only none-seen route answers"),
    table[source + 1],
  );
  // Sol review of 3d7fe37e, item 8: only the Rust toolchain row has labels.
  assert.deepEqual(
    table.filter((line, i) => i !== source + 1 && line.includes("counting only none-seen")),
    [],
  );
  assert.match(runTables(modes), /## rust-toolchain/);
  const unavailable = rustPins.map((repo) => ({ ...repo, toolchain: { state: "unavailable" } }));
  assert.match(scoreTable({ ...modes, "rust-toolchain": { ...modes["rust-toolchain"], repos: unavailable } }, base),
    /\| Rust \| Opt-in offline toolchain \| — \| no usable warm route/);
  assert.throws(() => verifyModes({ ...modes, "rust-toolchain": { ...modes["rust-toolchain"], repos: rust.slice(1) } }, pins),
    /Expected \d+ unique rust-toolchain attempts/);
});

test("C-71 review 2: a receipt exports only its own repository and commit's checkout", () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "sweep-attempts-")));
  const commit = "a".repeat(40);
  const other = "b".repeat(40);
  const attempt = (id, at, name, head = `${at}\n`) => {
    const path = join(scratch, "work", ...id.split("/"), at, name);
    mkdirSync(join(path, "checkout", ".git"), { recursive: true });
    writeFileSync(join(path, "checkout", ".git", "HEAD"), head);
    writeFileSync(join(path, "warm.out"), "{}");
    writeFileSync(join(path, "query-status.out"), "{}");
    return path;
  };
  try {
    const own = attempt("owner/app", commit, "11111111-1111-4111-8111-111111111111");
    const foreign = attempt("owner/other", commit, "22222222-2222-4222-8222-222222222222");
    const older = attempt("owner/app", other, "33333333-3333-4333-8333-333333333333");
    const record = (fields) => ({ id: "owner/app", commit, ...fields });
    const relative = (path) => path.slice(scratch.length + 1);

    // Valid: the run's own attempt path, and the legacy single-attempt search.
    assert.equal(selectAttempt(scratch, record({ attempt: relative(own) })), own);
    assert.equal(selectAttempt(scratch, record({})), own);

    // Another repository's or commit's attempt, a nested or escaping path.
    for (const path of [relative(foreign), relative(older), `${relative(own)}/checkout`,
      `${relative(own)}/../../${other}/33333333-3333-4333-8333-333333333333`, "work/owner/app"])
      assert.throws(() => selectAttempt(scratch, record({ attempt: path })), /is not an attempt of owner\/app@/, path);
    // A link in the right directory to another checkout.
    const alias = join(scratch, "work", "owner", "app", commit, "44444444-4444-4444-8444-444444444444");
    symlinkSync(foreign, alias);
    assert.throws(() => selectAttempt(scratch, record({ attempt: relative(alias) })), /is not an attempt of/);
    rmSync(alias);

    // The checkout's HEAD must be the record's commit, detached.
    writeFileSync(join(own, "checkout/.git/HEAD"), `${other}\n`);
    assert.throws(() => selectAttempt(scratch, record({ attempt: relative(own) })), /is not at a{40}/);
    writeFileSync(join(own, "checkout/.git/HEAD"), "ref: refs/heads/main\n");
    assert.throws(() => selectAttempt(scratch, record({ attempt: relative(own) })), /is not at/);
    rmSync(join(own, "checkout/.git"), { recursive: true });
    assert.throws(() => selectAttempt(scratch, record({ attempt: relative(own) })), /has no Git checkout/);

    // Records must name a repository and a full commit.
    assert.throws(() => selectAttempt(scratch, { id: "owner/app", commit: "abc", attempt: relative(own) }), /Invalid repository or commit/);
    assert.throws(() => selectAttempt(scratch, { id: "../app", commit, attempt: relative(own) }), /Invalid repository or commit/);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});
