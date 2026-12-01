// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { auditRange, combineLabels, firstBlocker, itemRange, missColumns, overlayInstalled, pairedRepos, proportionalQuotas, score, storedReasons, verifyModes } from "./coverage-refresh-data.mjs";
import { runTables, scoreTable } from "./coverage-refresh-plan.mjs";
import { exportRefresh, selectAttempt } from "./coverage-refresh-export.mjs";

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

test("C-71 review 4: a receipt exports only its own repository and commit's real Git checkout", () => {
  const scratch = mkdtempSync(join(tmpdir(), "sweep-attempts-"));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env, encoding: "utf8" }).trim();
  // A run.mjs-style attempt: a detached checkout of one commit.
  const checkout = (path, text) => {
    const root = join(path, "checkout");
    mkdirSync(root, { recursive: true });
    git(root, "init", "--quiet", "--template=");
    writeFileSync(join(root, "file.txt"), text);
    git(root, "add", "file.txt");
    git(root, "commit", "--quiet", "-m", text);
    const sha = git(root, "rev-parse", "HEAD");
    git(root, "checkout", "--quiet", "--detach", sha);
    writeFileSync(join(path, "warm.out"), "{}");
    writeFileSync(join(path, "query-status.out"), "{}");
    return sha;
  };
  const place = (id, sha, name, from) => {
    const path = join(scratch, "work", ...id.split("/"), sha, name);
    mkdirSync(dirname(path), { recursive: true });
    renameSync(from, path);
    return path;
  };
  try {
    const staging = join(scratch, "staging");
    const commit = checkout(join(staging, "a"), "app");
    const otherCommit = checkout(join(staging, "b"), "other");
    const own = place("owner/app", commit, "11111111-1111-4111-8111-111111111111", join(staging, "a"));
    const record = (fields) => ({ id: "owner/app", commit, ...fields });
    const rel = (path) => relative(scratch, path);

    // Valid: the run's own attempt path, and the legacy single-attempt search.
    assert.equal(selectAttempt(scratch, record({ attempt: rel(own) })), own);
    assert.equal(selectAttempt(scratch, record({})), own);

    // Another repository's attempt at the same commit, nested and escaping paths.
    const foreignDirectory = join(scratch, "work", "owner", "other", commit);
    mkdirSync(foreignDirectory, { recursive: true });
    cpSync(own, join(foreignDirectory, "22222222-2222-4222-8222-222222222222"), { recursive: true });
    for (const path of [rel(join(foreignDirectory, "22222222-2222-4222-8222-222222222222")), `${rel(own)}/checkout`,
      `${rel(own)}/../../${otherCommit}/x`, "work/owner/app"])
      assert.throws(() => selectAttempt(scratch, record({ attempt: path })), /is not an attempt of owner\/app@/, path);

    // Redirecting links: the attempt itself, or a directory above it.
    const alias = join(scratch, "work", "owner", "app", commit, "44444444-4444-4444-8444-444444444444");
    symlinkSync(join(foreignDirectory, "22222222-2222-4222-8222-222222222222"), alias);
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(alias) })), /is not an attempt of/);
    rmSync(alias);
    const moved = join(scratch, "elsewhere");
    renameSync(join(scratch, "work", "owner", "app"), moved);
    symlinkSync(moved, join(scratch, "work", "owner", "app"));
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(own) })), /is not an attempt of/);
    rmSync(join(scratch, "work", "owner", "app"));
    renameSync(moved, join(scratch, "work", "owner", "app"));
    assert.equal(selectAttempt(scratch, record({ attempt: rel(own) })), own);

    // HEAD must be the record's commit in the checkout's own objects.
    const wrong = place("owner/app", commit, "55555555-5555-4555-8555-555555555555", join(staging, "b"));
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(wrong) })), /is not at/);
    // A .git holding only the expected HEAD text has no such commit.
    const fake = join(scratch, "work", "owner", "app", commit, "66666666-6666-4666-8666-666666666666");
    mkdirSync(join(fake, "checkout", ".git", "objects"), { recursive: true });
    mkdirSync(join(fake, "checkout", ".git", "refs"), { recursive: true });
    writeFileSync(join(fake, "checkout", ".git", "HEAD"), `${commit}\n`);
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(fake) })), /is not at/);
    // Borrowed objects are refused even when HEAD would resolve.
    writeFileSync(join(fake, "checkout", ".git", "HEAD"), `${commit}\n`);
    mkdirSync(join(fake, "checkout", ".git", "objects", "info"), { recursive: true });
    writeFileSync(join(fake, "checkout", ".git", "objects", "info", "alternates"), `${join(own, "checkout", ".git", "objects")}\n`);
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(fake) })), /reads objects from elsewhere/);
    // A linked .git is refused.
    rmSync(join(fake, "checkout", ".git"), { recursive: true });
    symlinkSync(join(own, "checkout", ".git"), join(fake, "checkout", ".git"));
    assert.throws(() => selectAttempt(scratch, record({ attempt: rel(fake) })), /has no Git checkout/);

    // Records must name a repository and a full commit.
    assert.throws(() => selectAttempt(scratch, { id: "owner/app", commit: "abc", attempt: rel(own) }), /Invalid repository or commit/);
    assert.throws(() => selectAttempt(scratch, { id: "../app", commit, attempt: rel(own) }), /Invalid repository or commit/);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});

test("C-71 review 5: the receipt's object store is confined and its commit object hashes to the pin", () => {
  const scratch = mkdtempSync(join(tmpdir(), "sweep-objects-"));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=always", ...args],
    { cwd, env, encoding: "utf8" }).trim();
  try {
    // An upstream with two commits; the pin is the second.
    const upstream = join(scratch, "upstream");
    mkdirSync(upstream);
    git(upstream, "init", "--quiet", "--template=");
    for (const text of ["one", "two"]) {
      writeFileSync(join(upstream, "file.txt"), text);
      git(upstream, "add", "file.txt");
      git(upstream, "commit", "--quiet", "-m", text);
    }
    const commit = git(upstream, "rev-parse", "HEAD");
    const parent = git(upstream, "rev-parse", "HEAD~1");
    const directory = join(scratch, "work", "owner", "app", commit);
    // As run.mjs fetches: shallow, packed, detached.
    const fetched = (name) => {
      const path = join(directory, name);
      const checkout = join(path, "checkout");
      mkdirSync(checkout, { recursive: true });
      git(checkout, "init", "--quiet", "--template=");
      git(checkout, "fetch", "--quiet", "--depth", "1", "--no-tags", `file://${upstream}`, commit);
      git(checkout, "checkout", "--quiet", "--detach", "FETCH_HEAD");
      return path;
    };
    const record = (path) => ({ id: "owner/app", commit, attempt: relative(scratch, path) });
    const shallow = fetched("11111111-1111-4111-8111-111111111111");
    assert.ok(existsSync(join(shallow, "checkout/.git/shallow")));
    assert.equal(selectAttempt(scratch, record(shallow)), shallow);

    // A loose-object checkout, then its commit object redirected by a link
    // to an identical copy elsewhere.
    const loose = join(directory, "22222222-2222-4222-8222-222222222222");
    cpSync(join(upstream, ".git"), join(loose, "checkout/.git"), { recursive: true });
    git(join(loose, "checkout"), "checkout", "--quiet", "--detach", commit);
    assert.equal(selectAttempt(scratch, record(loose)), loose);
    const object = join(loose, "checkout/.git/objects", commit.slice(0, 2), commit.slice(2));
    const copy = join(scratch, "copied-object");
    cpSync(object, copy);
    rmSync(object);
    symlinkSync(copy, object);
    assert.throws(() => selectAttempt(scratch, record(loose)), /reads objects from elsewhere/);
    // A linked pack directory is refused the same way.
    rmSync(object);
    cpSync(copy, object);
    const packs = join(loose, "checkout/.git/objects/pack");
    renameSync(packs, join(scratch, "packs"));
    symlinkSync(join(scratch, "packs"), packs);
    assert.throws(() => selectAttempt(scratch, record(loose)), /reads objects from elsewhere/);
    rmSync(packs);
    renameSync(join(scratch, "packs"), packs);
    assert.equal(selectAttempt(scratch, record(loose)), loose);

    // A forged object: another commit's content stored under the pin's name.
    const forged = join(directory, "33333333-3333-4333-8333-333333333333");
    mkdirSync(join(forged, "checkout"), { recursive: true });
    git(join(forged, "checkout"), "init", "--quiet", "--template=");
    const name = join(forged, "checkout/.git/objects", commit.slice(0, 2), commit.slice(2));
    mkdirSync(dirname(name), { recursive: true });
    cpSync(join(upstream, ".git/objects", parent.slice(0, 2), parent.slice(2)), name);
    writeFileSync(join(forged, "checkout/.git/HEAD"), `${commit}\n`);
    assert.throws(() => selectAttempt(scratch, record(forged)), /is not at/);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});

test("C-71 review 6: a promised commit is never fetched and its receipt is not exported", () => {
  const scratch = mkdtempSync(join(tmpdir(), "sweep-promisor-"));
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env, encoding: "utf8" }).trim();
  const files = (path) => readdirSync(path, { recursive: true }).sort();
  try {
    const upstream = join(scratch, "upstream");
    mkdirSync(upstream);
    git(upstream, "init", "--quiet", "--template=");
    writeFileSync(join(upstream, "file.txt"), "one");
    git(upstream, "add", "file.txt");
    git(upstream, "commit", "--quiet", "-m", "one");
    const commit = git(upstream, "rev-parse", "HEAD");
    // A partial clone whose HEAD commit is only promised by a reachable
    // local remote.
    const attempt = join(scratch, "work", "owner", "app", commit, "11111111-1111-4111-8111-111111111111");
    const checkout = join(attempt, "checkout");
    mkdirSync(checkout, { recursive: true });
    git(checkout, "init", "--quiet", "--template=");
    git(checkout, "config", "core.repositoryformatversion", "1");
    git(checkout, "config", "extensions.partialClone", "origin");
    git(checkout, "config", "remote.origin.url", `file://${upstream}`);
    git(checkout, "config", "remote.origin.promisor", "true");
    git(checkout, "config", "remote.origin.partialclonefilter", "blob:none");
    writeFileSync(join(checkout, ".git/HEAD"), `${commit}\n`);
    writeFileSync(join(attempt, "warm.out"), "{}");
    writeFileSync(join(attempt, "query-status.out"), "{}");
    const objects = join(checkout, ".git/objects");
    const before = files(objects);

    // Control: ordinary Git would fetch the promised commit from the remote.
    const control = join(scratch, "control");
    cpSync(checkout, control, { recursive: true });
    assert.equal(git(control, "-c", "protocol.file.allow=always", "rev-parse", "--verify", "HEAD^{commit}"), commit);
    assert.ok(files(join(control, ".git/objects")).some((name) => name.endsWith(".pack")));

    const record = { id: "owner/app", commit, attempt: relative(scratch, attempt), language: "typescript", outcome: "finished" };
    assert.throws(() => selectAttempt(scratch, record), /is not at/);
    assert.deepEqual(files(objects), before);

    // The export stops at the receipt check, before its cache is read.
    const output = join(scratch, "export.json");
    const exporter = hash("sha256", Buffer.concat([readFileSync(new URL("./coverage-refresh-export.mjs", import.meta.url)),
      readFileSync(new URL("./coverage-refresh-data.mjs", import.meta.url))]));
    const cached = join(`${output}.cache`, `${hash("sha256", `${exporter}\0${attempt}\0${"f".repeat(64)}\0installed`)}.json`);
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, JSON.stringify({ counts: { typescript: { links: 1, level2: 1 } } }));
    assert.throws(() => exportRefresh({ mode: "installed", release: { sha256: "f".repeat(64) }, repos: [record] }, output,
      (repo) => selectAttempt(scratch, repo)), /is not at/);
    assert.equal(existsSync(output), false);
    assert.deepEqual(files(objects), before);
  } finally {
    rmSync(scratch, { recursive: true });
  }
});
