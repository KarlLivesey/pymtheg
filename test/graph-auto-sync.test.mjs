// SPDX-License-Identifier: MIT
// Auto-sync: a live inventory fed change notices captures the tree exactly
// as a full walk does, and a running MCP server keeps the graph equal to a
// cold index as files change, with each answer naming its revision. Every
// wait is on an answer, never on a time.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { queryObjects } from "node:v8";
import { until } from "./until.ts";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";
import { captureInventory } from "../dist/graph/command-snapshot.js";
import {
  caughtUp,
  closeWatch,
  watchProject,
  watchHolds,
  watchWalkHooks,
} from "../dist/graph/watch.js";
import { graphWork } from "../dist/graph/work.js";
import { projectSourceFilter } from "../dist/graph/commands-settings.js";
import {
  captureLive,
  liveInventory,
  noticeChange,
  pendingPathsKept,
  writeNotices,
  readNotices,
  walkedSource,
} from "../dist/graph/live-inventory.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphJobs from "../dist/mcp/graph-jobs.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import {
  environment,
  fakeToolchain,
  GATES,
  gateScip,
  metadata,
  runs,
  writeProject,
} from "./rust-toolchain-harness.ts";
import { knownDerivedLocks } from "../dist/graph/languages/rust/cargo-derived-lock.js";
import {
  keptDerived,
  keptOfflineLock,
} from "../dist/graph/languages/rust/cargo-lock-cache.js";
import { hostCargo } from "../dist/graph/languages/rust/cargo-run.js";
import { registrySource } from "./graph-rust-macro-lock.ts";
import { startProjectSync, stopProjectSync } from "../dist/mcp/graph-sync.js";
import { ownerIdentity } from "../dist/mcp/sync-owned-files.js";
import {
  autoSyncStatus,
  holdAutoSync,
  startAutoSync,
  stopAutoSync,
} from "../dist/graph/auto-sync.js";

const signal = new AbortController().signal;
const write = (root, path, text) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};

/**
 * A sync that keeps failing waits twice as long each time, up to a minute;
 * a change noticed, also during the sync, an explicit index and a success
 * start at the short wait again. The timer is the test's: no wait is real.
 */
async function syncRetries(t, root, sync, failWith) {
  const rested = async (ready) => {
    while (sync.syncing || !ready()) await new Promise(setImmediate);
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** The sync that waits starts after `ms`, not before, and ends. */
  const startsAfter = async (ms, ended = () => sync.timer) => {
    const { timer } = sync;
    if (ms) t.mock.timers.tick(ms - 1);
    assert.equal(sync.timer, timer, `before ${ms} ms`);
    assert.equal(sync.syncing, undefined);
    t.mock.timers.tick(1);
    assert.ok(sync.syncing, `after ${ms} ms`);
    await rested(ended);
  };
  let edits = 0;
  /** Edits a file that is there, and waits for its notice. */
  const change = async () => {
    const { timer } = sync;
    write(root, "src/after.ts", `export const after = "${++edits}";\n`);
    while (!sync.timer || sync.timer === timer) await new Promise(setImmediate);
  };
  const lasting = () => {
    throw Error("disk full");
  };
  try {
    failWith(lasting);
    await change();
    await startsAfter(0);
    for (let ms = 100; ms < 60_000; ms *= 2) await startsAfter(ms);
    await startsAfter(60_000);
    await startsAfter(60_000);
    await change();
    await startsAfter(0);
    await startsAfter(100);
    await startsAfter(200);
    (await holdAutoSync(sync))();
    await startsAfter(0);
    await startsAfter(100);
    // Refused for a change during each run (C-62): no wait after it.
    failWith(async () => {
      await change();
      throw Error("changed during the run");
    });
    await startsAfter(200);
    await startsAfter(0);
    await startsAfter(0);
    // A success: the next failure is the first again.
    failWith(undefined);
    await startsAfter(0, () => !sync.pending);
    failWith(lasting);
    await change();
    await startsAfter(0);
    await startsAfter(100);
  } finally {
    t.mock.timers.reset();
  }
}

test("a live inventory fed change notices captures what a full walk does", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pym-live-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    write(root, "a.ts", "export const a = 1;\n");
    write(root, "lib/b.ts", "export const b = 2;\n");
    write(root, "lib/deep/c.ts", "export const c = 3;\n");
    write(root, "notes.txt", "not source\n");
    write(root, ".gitignore", "out/\n");
    write(root, "out/d.ts", "export const d = 4;\n");
    const registry = await discoverLanguages();
    const live = liveInventory(root, registry, () => projectSourceFilter(root));
    const same = async (step) => {
      const listing = { discovered: 0, unclaimed: [], ignoredSymlinks: [] };
      const walked = await captureInventory(
        root,
        registry,
        signal,
        listing,
        await projectSourceFilter(root),
      );
      const captured = await captureLive(live, signal);
      assert.deepEqual(captured.files, walked, step);
      assert.deepEqual(captured.unclaimed, [...listing.unclaimed].sort(), step);
      assert.deepEqual(
        captured.ignoredSymlinks,
        [...listing.ignoredSymlinks].sort(),
        step,
      );
    };
    await same("first capture");
    write(root, "a.ts", "export const a = 10;\n");
    noticeChange(live, "a.ts");
    write(root, "lib/deep/e.ts", "export const e = 5;\n");
    noticeChange(live, "lib/deep/e.ts");
    await same("edit and add");
    renameSync(join(root, "lib"), join(root, "src"));
    noticeChange(live, "lib");
    noticeChange(live, "src");
    await same("folder renamed");
    rmSync(join(root, "a.ts"));
    noticeChange(live, "a.ts");
    symlinkSync("src", join(root, "link"));
    noticeChange(live, "link");
    await same("delete and link");
    write(root, ".gitignore", "");
    noticeChange(live, ".gitignore");
    await same("ignore rules changed");
    // A notice of the root itself (events lost) reads the whole tree again:
    // a file made and one removed with no notice of their own are found.
    write(root, "src/f.ts", "export const f = 6;\n");
    rmSync(join(root, "src/b.ts"));
    noticeChange(live, "");
    await same("root noticed");
    // Paths noticed past what an inventory keeps (a process that never
    // captures, noticing a temporary file's new name each time) are not
    // kept one by one: the next capture reads the whole tree.
    for (let i = 0; i <= pendingPathsKept; i++)
      noticeChange(live, `tmp-${i}.part`);
    assert.ok(live.pending.size <= pendingPathsKept);
    assert.equal(live.rewalk, true);
    await same("past the paths kept");
    // A capture cancelled before it ends leaves what it was to read (the
    // whole tree, and each path noticed) for the next capture.
    write(root, "src/g.ts", "export const g = 7;\n");
    noticeChange(live, "src/g.ts");
    noticeChange(live, "");
    await assert.rejects(captureLive(live, AbortSignal.abort()));
    assert.equal(live.rewalk, true);
    assert.equal(live.pending.has("src/g.ts"), true);
    await same("after a cancelled capture");
    // An overflow of the kernel's inotify queue is reported by no event
    // (libuv drops it): a read of the queue delivering half its limit or more
    // sets the watch again and notices its root. This thread is held
    // (spawnSync) while a child fills a watched folder past the limit and
    // then makes a new folder, whose creation is so lost: the new folder is
    // watched afterwards, and a write in it is noticed.
    // macOS: the watches of a thread share one stream, made anew when one is
    // opened or closed, and events of a burst can be dropped; nothing says
    // so. The whole tree is noticed after either, once a reader has caught up.
    if (process.platform === "darwin") {
      const [tree, beside] = ["tree", "beside"].map((name) => {
        const path = mkdtempSync(join(tmpdir(), `pym-stream-${name}-`));
        mkdirSync(join(path, ".pymtheg"));
        return path;
      });
      const ignore = () => {};
      let looks = 0;
      const watch = await watchProject(
        tree,
        undefined,
        (path) => {
          if (path === "") looks++;
        },
        ignore,
      );
      const looksAfter = async (what) => {
        looks = 0;
        await what();
        await caughtUp(watch);
        assert.ok(looks > 0, what.name);
      };
      let other;
      try {
        await looksAfter(async function opened() {
          other = await watchProject(beside, undefined, ignore, ignore);
        });
        await looksAfter(function closed() {
          closeWatch(other);
        });
        await looksAfter(function burst() {
          for (let i = 0; i < 200; i++) writeFileSync(join(tree, `${i}`), "");
        });
        // With nobody waiting the next look keeps its gap; a reader ends it.
        for (let i = 0; i < 200; i++) writeFileSync(join(tree, `${i}`), "a");
        while (!watch.endGap) await new Promise((done) => setImmediate(done));
        assert.equal(watchHolds(watch), false);
        await looksAfter(function reader() {});
      } finally {
        closeWatch(watch);
        if (other) closeWatch(other);
        for (const path of [tree, beside])
          rmSync(path, { recursive: true, force: true });
      }
    }
    if (process.platform === "linux") {
      const limit = Number(
        readFileSync("/proc/sys/fs/inotify/max_queued_events", "utf8"),
      );
      const flood = mkdtempSync(join(tmpdir(), "pym-flood-"));
      mkdirSync(join(flood, "bulk"));
      // A settings folder, whose watch the walk does not set (see below).
      mkdirSync(join(flood, ".pymtheg"));
      const seen = new Set();
      const watch = await watchProject(
        flood,
        undefined,
        (path) => seen.add(path),
        () => {},
      );
      // Files written past the limit (their names from `prefix`), then a
      // folder made: the child's own failure (no space, say) fails the test
      // at once, never a wait.
      const overflow = (prefix, made) => {
        const run = spawnSync(
          process.execPath,
          [
            "-e",
            `const fs = require("fs"), p = require("path");
for (let i = 0; i < ${limit}; i++) fs.writeFileSync(p.join(process.argv[1], "bulk", process.argv[3] + i), "x");
if (process.argv[2]) fs.mkdirSync(p.join(process.argv[1], process.argv[2]));`,
            flood,
            made,
            prefix,
          ],
          { encoding: "utf8" },
        );
        assert.equal(run.status, 0, run.stderr);
        assert.equal(
          readdirSync(join(flood, "bulk")).filter((n) => n.startsWith(prefix))
            .length,
          limit,
        );
      };
      try {
        // While it watches again (every watch closed until its root is
        // noticed), the watch does not hold the tree, though it is set and
        // not closed: an answer kept while a watch holds
        // (studio/code-attention.ts) is not kept then.
        const during = [];
        watchWalkHooks.set(flood, async (path) => {
          if (path === "bulk") during.push([!watch.closed, watchHolds(watch)]);
        });
        overflow("f", "fresh");
        // Without the overflow noticed, these never hold: a hang the test
        // runner reports.
        await until(() => seen.has(""));
        await until(() => !watch.relooking);
        watchWalkHooks.delete(flood);
        assert.ok(during.length > 0);
        assert.deepEqual(
          [...new Set(during.map((d) => JSON.stringify(d)))],
          ["[true,false]"],
        );
        assert.equal(watchHolds(watch), true);
        write(flood, "fresh/late.txt", "late\n");
        await until(() => seen.has("fresh/late.txt"));
        // Closed while it watches again: it stops there and leaves nothing
        // open, its settings folder's watch among it.
        let closedAt;
        watchWalkHooks.set(flood, async (path) => {
          if (path === "bulk" && !closedAt) {
            closedAt = path;
            closeWatch(watch);
          }
        });
        try {
          overflow("g", "");
          await until(() => closedAt && !watch.relooking);
          assert.equal(watch.closed, true);
          assert.equal(watch.watchers.size, 0);
        } finally {
          watchWalkHooks.delete(flood);
        }
      } finally {
        closeWatch(watch);
        rmSync(flood, { recursive: true, force: true });
      }
    }
    // A warm start and the next command take a file read before unread while
    // its stat key is the same; one that differs in any of it is read. The
    // clock is ahead, so that no key is of the tick its file changed in.
    const knownPath = join(mkdtempSync(join(tmpdir(), "pym-known-")), "k.json");
    const filter = () => projectSourceFilter(root);
    const past = new Date("2001-01-01T00:00:00Z");
    const files = (await captureLive(live, signal)).files.map((f) => f.path);
    const [changed] = files.map((path) => join(root, path));
    const put = (path, text) => {
      writeFileSync(path, text);
      utimesSync(path, past, past);
    };
    const capture = async (warm) => {
      const rules = await filter();
      const record = { path: knownPath, fresh, keep: true };
      return await (warm
        ? captureLive(liveInventory(root, registry, filter, knownPath), signal)
        : walkedSource(root, registry, rules, record).capture(signal));
    };
    const { lstatSync } = fs;
    const changeTimeFollows = (follows) => {
      fs.lstatSync = (path, options) => {
        const info = lstatSync(path, options);
        if (options?.bigint) info.ctimeNs = info.mtimeNs;
        return info;
      };
      if (!follows) fs.lstatSync = lstatSync;
      syncBuiltinESMExports();
    };
    let fresh = false;
    let turn = 0;
    const later = new Date("2002-01-01T00:00:00Z");
    let time = Date.parse("2003-01-01T00:00:00Z");
    const read = () => graphWork.counts["inventory.filesHashed"] ?? 0;
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2100-01-01") });
    try {
      for (const [change, expected, started = expected] of [
        [() => rmSync(knownPath, { force: true }), files.length],
        [() => {}, 0],
        // The same size and time, changed in place or by another file.
        [() => put(changed, `export const n${turn++} = 1;\n`), 1],
        [
          () => {
            put(`${changed}.new`, `export const m${turn++} = 6;\n`);
            renameSync(`${changed}.new`, changed);
          },
          1,
        ],
        [() => utimesSync(changed, later, new Date(++time)), 1],
        // A command that is to read all does.
        [() => (fresh = true), files.length, 0],
        [() => (fresh = false), 0],
        // The change time is a copy of the modification time, as on FAT.
        [
          () => {
            rmSync(knownPath, { force: true });
            changeTimeFollows(true);
          },
          files.length,
        ],
        [() => changeTimeFollows(false), files.length, 0],
        [() => writeFileSync(knownPath, "{"), files.length],
      ])
        for (const warm of [false, true]) {
          await change();
          const before = read();
          const { files: captured } = await capture(warm);
          assert.equal(read() - before, warm ? started : expected);
          assert.deepEqual(
            captured,
            await captureInventory(
              root,
              registry,
              signal,
              undefined,
              await filter(),
            ),
          );
        }
      // Changed again in the tick that it was read in: it is read again.
      t.mock.timers.reset();
      put(changed, "export const old = 1;\n");
      await capture(false);
      put(changed, "export const new = 2;\n");
      const { files: last } = await capture(false);
      assert.deepEqual(
        last,
        await captureInventory(
          root,
          registry,
          signal,
          undefined,
          await filter(),
        ),
      );
    } finally {
      changeTimeFollows(false);
      t.mock.timers.reset();
    }
    rmSync(join(knownPath, ".."), { recursive: true, force: true });
    // Another process reading this auto-sync sees its first sync pending
    // until it has run (here it is held, so it has not): "watching" is
    // never published before the pending sync.
    const options = {
      registry,
      loadFilter: () => projectSourceFilter(root),
      leasePath: join(root, ".pymtheg/rebuildable/sync.lease"),
      runSync: async () => {},
      retryMs: 60_000,
    };
    const holder = startAutoSync(root, options);
    const release = await holdAutoSync(holder);
    let reader;
    try {
      await until(() => holder.mode !== "off");
      if (holder.mode !== "watching") t.skip(holder.reason);
      else {
        reader = startAutoSync(root, options);
        await until(() => reader.mode !== "off");
        assert.equal(reader.mode, "reading");
        assert.equal(autoSyncStatus(reader).pending, true);
      }
    } finally {
      if (reader) stopAutoSync(reader);
      release();
      stopAutoSync(holder);
    }
    // An ignore-rule change replaces the watcher; nothing watches while the
    // new filter loads (held here). A sync that captured in that gap is
    // followed, once the new watcher is ready, by one that reads the tree.
    let gate,
      runs = 0,
      failing,
      synced;
    let watchable = false;
    const rewatched = startAutoSync(root, {
      ...options,
      settleMs: 100,
      maxWaitMs: 0,
      loadFilter: async () => {
        const held = gate;
        gate = undefined;
        await held?.promise;
        return projectSourceFilter(root);
      },
      runSync: async (snapshot) => {
        runs++;
        await failing?.();
        synced = snapshot;
      },
    });
    try {
      await until(
        () =>
          rewatched.mode !== "off" &&
          (rewatched.mode !== "watching" || (runs === 1 && !rewatched.syncing)),
      );
      watchable = rewatched.mode === "watching";
      if (watchable) {
        gate = Promise.withResolvers();
        const filterHeld = gate;
        write(root, ".gitignore", "out/\n");
        await until(() => runs === 2 && !rewatched.syncing);
        assert.equal(autoSyncStatus(rewatched).pending, true, "rewatch gap");
        write(root, "src/gap.ts", "export const gap = 1;\n");
        filterHeld.resolve();
        await until(() => runs >= 3 && !autoSyncStatus(rewatched).pending);
        assert.ok(synced.files.some((file) => file.path === "src/gap.ts"));
        // Git now tracks a file under the ignored folder. A capture that
        // walks the whole tree (past the paths kept) takes it, and the watch,
        // armed under the old rules, watches again: its edit is noticed.
        write(root, "out/forced.ts", "export const forced = 1;\n");
        execFileSync("git", ["-C", root, "add", "-f", "out/forced.ts"]);
        for (let i = 0; i <= pendingPathsKept; i++)
          noticeChange(rewatched.inventory, `tmp-${i}.part`);
        const walkRuns = runs;
        write(root, "src/walk.ts", "export const walk = 1;\n");
        const settled = () =>
          rewatched.watch &&
          !rewatched.syncing &&
          !autoSyncStatus(rewatched).pending;
        await until(() => runs > walkRuns && settled());
        const forced = () =>
          synced.files.find((file) => file.path === "out/forced.ts")?.hash;
        const added = forced();
        assert.ok(added);
        write(root, "out/forced.ts", "export const forced = 22;\n");
        write(root, "src/after.ts", "export const after = 1;\n");
        await until(
          () =>
            synced.files.some((file) => file.path === "src/after.ts") &&
            settled(),
        );
        assert.notEqual(forced(), added, "forced file's edit noticed");
        await syncRetries(t, root, rewatched, (fail) => {
          failing = fail;
        });
      }
    } finally {
      stopAutoSync(rewatched);
    }
    // Storage it cannot write: auto-sync says why rather than waiting, as a
    // reader, for a holder that does not exist.
    const locked = join(root, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    const unwritable = startAutoSync(root, {
      ...options,
      leasePath: join(locked, "rebuildable/sync.lease"),
    });
    try {
      await until(() => unwritable.mode !== "off");
      // Root writes anywhere; a tree that cannot be watched says so instead.
      if (process.getuid?.() !== 0 && watchable) {
        assert.equal(unwritable.mode, "on-demand");
        assert.match(unwritable.reason, /cannot be stored.*cannot be written/);
      }
    } finally {
      stopAutoSync(unwritable);
      chmodSync(locked, 0o700);
    }
    // A sync run in a separate process reads the notice count from its file
    // where a thread reads the shared counter: a file added and noticed
    // while the sync waits for the store's write lock leaves the run
    // incomplete, never a completion without that file.
    const project = join(root, "synced");
    write(project, ".pymtheg/rebuildable/.keep", "");
    write(project, "a.ts", "export const a = 1;\n");
    write(project, "broken.ts", Buffer.from([0xff]));
    const notices = join(project, ".pymtheg/rebuildable/notices");
    const tree = liveInventory(project, registry, () =>
      projectSourceFilter(project),
    );
    tree.noticesFile = notices;
    writeNotices(notices, 0);
    const jobs = graphJobs.createGraphJobs(project, { separateProcess: true });
    const sync = async (between) => {
      const snapshot = await captureLive(tree, signal);
      const job = graphJobs.start(
        jobs,
        { command: "sync" },
        { snapshot, counter: tree.counter, noticesFile: notices },
      );
      between();
      await job.done;
      // A sync can finish with failed files. Its private result keeps the
      // failure count without retaining the report and per-file details.
      assert.equal(job.state, "complete");
      assert.equal(job.view.summary.status, "incomplete");
      assert.equal(job.view.summary.failedFileCount, 1);
      assert.equal(job.view.details.size, 0);
      return job.view.summary.sync.complete;
    };
    try {
      assert.equal(await sync(() => {}), true);
      write(project, "a.ts", "export const a = 2;\n");
      noticeChange(tree, "a.ts");
      const lock = new DatabaseSync(
        join(project, ".pymtheg/rebuildable/code-graph.sqlite-turnstile"),
      );
      lock.exec("BEGIN IMMEDIATE");
      assert.equal(
        await sync(() => {
          write(project, "late.ts", "export const late = 1;\n");
          noticeChange(tree, "late.ts");
          lock.exec("ROLLBACK");
          lock.close();
        }),
        false,
      );
    } finally {
      await graphJobs.close(jobs);
    }
    // A Go edit in a Go and Rust project skips the unchanged Rust analysis
    // while what it rests on holds (derivedInputsCurrent): the Cargo
    // resolution it derived, the settings it read it under, and every file
    // it read from Cargo's cache. Each change below breaks one: the sync
    // after a Go edit runs Rust, and every sync equals a cold index.
    const { pin } = await registrySource(t, [
      [
        "ext",
        "1.0.0",
        {
          "Cargo.toml":
            '[package]\nname = "ext"\nversion = "1.0.0"\nedition = "2021"\n',
          "src/lib.rs": "pub fn thing() -> u32 {\n    1\n}\n",
        },
      ],
    ]);
    const home = process.env.CARGO_HOME;
    // The same name and version in another registry, not the locked archive.
    write(home, "registry/cache/other/ext-1.0.0.crate", "another archive");
    const mixed = join(root, "mixed");
    write(mixed, ".pymtheg/rebuildable/.keep", "");
    // Fetching off, as the user answered; the lock names a package the
    // cache does not hold.
    write(
      mixed,
      ".pymtheg/settings.json",
      JSON.stringify({
        version: 1,
        scenarios: {},
        graph: { dependencies: { rust: "no" } },
      }),
    );
    write(mixed, "go.mod", "module example.com/m\n\ngo 1.22\n");
    write(mixed, "p/p.go", "package p\n\nfunc P() int { return 1 }\n");
    // A type and the interface it implements, in a package the edits to p
    // do not reach: their decision is one the saved record holds.
    const shapes = (result) =>
      `package q\n\ntype Shape interface{ Area() int }\n\ntype Square struct{}\n\nfunc (Square) Area() ${result} { return 1 }\n`;
    write(mixed, "q/q.go", shapes("int"));
    write(
      mixed,
      "Cargo.toml",
      '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\next = "1.0.0"\ngone = "1.0.0"\n',
    );
    write(
      mixed,
      "Cargo.lock",
      pin(
        'version = 4\n\n[[package]]\nname="fixture"\nversion="0.1.0"\ndependencies = ["ext", "gone"]\n\n[[package]]\nname="ext"\nversion="1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n[[package]]\nname="gone"\nversion="1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum="' +
          "0".repeat(64) +
          '"\n',
      ),
    );
    write(mixed, "src/lib.rs", "pub fn a() -> u32 {\n    ext::thing()\n}\n");
    write(mixed, "w/a.ts", "export const a = 1;\n");
    const mixedTree = liveInventory(mixed, registry, () =>
      projectSourceFilter(mixed),
    );
    mixedTree.noticesFile = join(mixed, ".pymtheg/rebuildable/notices");
    writeNotices(mixedTree.noticesFile, 0);
    let mixedJobs = graphJobs.createGraphJobs(mixed, {
      separateProcess: true,
    });
    const mixedGraph = join(mixed, ".pymtheg/rebuildable/code-graph.sqlite");
    const equalsCold = async (step) => {
      const stored = openSqliteGraphStore(mixedGraph, undefined, {
        readOnly: true,
      });
      const coldPath = join(root, `mixed-cold-${step}.sqlite`);
      const cold = openSqliteGraphStore(coldPath, stored.projectId);
      graphStore.close(stored);
      try {
        await indexProject(mixed, registry, graphStore.graphStorage(cold), {
          excludeDirectories: [".pymtheg"],
          fetchDependencies: fetching,
        });
      } finally {
        graphStore.close(cold);
      }
      assert.deepEqual(
        compareRows(storeRows(mixedGraph), storeRows(coldPath)),
        [],
        step,
      );
    };
    // As the project's remembered answer says (settings.json).
    let fetching = false;
    let edits = 1;
    let lastCounts = {};
    /** An edit's sync (of a Go file unless given): whether it skipped Rust. */
    const goEdit = async (
      step,
      path = "p/p.go",
      text = `package p\n\nfunc P() int { return ${++edits} }\n`,
    ) => {
      write(mixed, path, text);
      noticeChange(mixedTree, path);
      const job = graphJobs.start(
        mixedJobs,
        { command: "sync" },
        {
          snapshot: await captureLive(mixedTree, signal),
          counter: mixedTree.counter,
          noticesFile: mixedTree.noticesFile,
        },
      );
      await job.done;
      assert.equal(job.view?.summary?.sync?.complete, true, step);
      if (!step.startsWith("restore")) await equalsCold(step);
      const counts = job.work?.counts ?? {};
      lastCounts = counts;
      return (
        counts["analyze.rust.derivedInputsHold"] === 1 &&
        counts["analyze.rust.unchanged"] === 1
      );
    };
    const extracted = join(home, "registry/src/index/ext-1.0.0/src/lib.rs");
    const archive = join(home, "registry/cache/index/ext-1.0.0.crate");
    try {
      await goEdit("restore: first sync");
      assert.equal(await goEdit("nothing else changed"), true);
      // A new session (the sync process started again) takes what the last
      // saved for the completion it left, so its first Go edit skips Rust.
      await graphJobs.close(mixedJobs);
      mixedJobs = graphJobs.createGraphJobs(mixed, { separateProcess: true });
      assert.equal(await goEdit("a restarted session"), true);
      assert.equal(lastCounts["session.savedLoaded"], 1);
      // Go's implements decisions are made again only where the edit
      // reaches, from the saved record (checked against the whole pass).
      assert.equal(lastCounts["go.implementsMade"], undefined);
      // Another restart, then an edit that changes the method of a pair the
      // saved decisions hold (its signature, so the type no longer
      // implements the interface): that decision is made again (equal to
      // cold).
      await graphJobs.close(mixedJobs);
      mixedJobs = graphJobs.createGraphJobs(mixed, { separateProcess: true });
      assert.equal(
        await goEdit(
          "a saved pair's method changed",
          "q/q.go",
          shapes("int64"),
        ),
        true,
      );
      assert.equal(lastCounts["session.savedLoaded"], 1);
      assert.equal(lastCounts["go.implementsMade"], undefined);
      // The next session under another trust answer that turns no route
      // on: what was saved is checked as before, and Rust is skipped.
      await graphJobs.close(mixedJobs);
      write(
        mixed,
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { trust: "source-only", dependencies: { rust: "no" } },
        }),
      );
      mixedJobs = graphJobs.createGraphJobs(mixed, { separateProcess: true });
      assert.equal(await goEdit("a trust change"), true);
      assert.equal(lastCounts["session.savedLoaded"], 1);
      // A Rust edit's scoped run keeps what the stored analysis read from
      // Cargo's cache, with its own reads: a TypeScript edit after it skips
      // Rust. A manifest edit runs it.
      const rustEdit =
        "pub fn a() -> u32 {\n    ext::thing() + ext::thing()\n}\n";
      assert.equal(await goEdit("a Rust edit", "src/lib.rs", rustEdit), false);
      assert.ok(lastCounts["analyze.rust.scopedFiles"]);
      const tsEdit = "export const a = 2;\n";
      assert.equal(await goEdit("then a TS edit", "w/a.ts", tsEdit), true);
      const manifest = readFileSync(join(mixed, "Cargo.toml"), "utf8");
      const described = manifest.replace("\n\n", '\ndescription = "d"\n\n');
      assert.equal(await goEdit("Cargo.toml", "Cargo.toml", described), false);
      // The next session under another Cargo home (the same archive, its
      // source not extracted): what was saved names the first home's files,
      // so Rust runs, and the rows equal a cold index under the new home.
      await graphJobs.close(mixedJobs);
      const otherHome = join(root, "other-cargo-home");
      cpSync(home, otherHome, { recursive: true });
      rmSync(join(otherHome, "registry/src/index/ext-1.0.0/src/lib.rs"));
      process.env.CARGO_HOME = otherHome;
      try {
        mixedJobs = graphJobs.createGraphJobs(mixed, {
          separateProcess: true,
        });
        assert.equal(await goEdit("another Cargo home"), false);
      } finally {
        process.env.CARGO_HOME = home;
      }
      // A graph write between sessions (which removes the completion
      // record) and an index that publishes the same tree's completion
      // again, at a newer sequence: what was saved is not taken, and Rust
      // runs.
      await graphJobs.close(mixedJobs);
      const writer = graphStore.openSqliteGraphStore(mixedGraph);
      graphStore.invalidateGraphCommandState(writer);
      graphStore.close(writer);
      const between = spawnSync(
        process.execPath,
        [resolve("dist/cli/main.js"), "graph", "index", "--root", mixed],
        { encoding: "utf8" },
      );
      assert.equal(between.status, 0, between.stderr);
      mixedJobs = graphJobs.createGraphJobs(mixed, { separateProcess: true });
      assert.equal(await goEdit("an index between sessions"), false);
      assert.equal(lastCounts["session.savedLoaded"], undefined);
      assert.equal(lastCounts["go.implementsMade"], 1);
      rmSync(extracted);
      assert.equal(await goEdit("an extracted source removed"), false);
      write(
        home,
        "registry/src/index/ext-1.0.0/src/lib.rs",
        "pub fn thing() -> u32 {\n    1\n}\n",
      );
      await goEdit("restore: source");
      assert.equal(await goEdit("source restored"), true);
      const kept = readFileSync(archive);
      rmSync(archive);
      assert.equal(await goEdit("the locked archive removed"), false);
      writeFileSync(archive, kept);
      await goEdit("restore: archive");
      assert.equal(await goEdit("archive restored"), true);
      // A source the reader reaches through a link: the link pointed at a
      // file outside the package, then that file changed.
      const target = join(home, "elsewhere/real.rs");
      write(home, "elsewhere/real.rs", "pub fn thing() -> u32 {\n    1\n}\n");
      rmSync(extracted);
      symlinkSync(target, extracted);
      await goEdit("restore: source through a link");
      assert.equal(await goEdit("source through a link"), true);
      writeFileSync(target, "pub fn other() -> u32 {\n    1\n}\n");
      assert.equal(await goEdit("the link's target changed"), false);
      write(
        mixed,
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { dependencies: { rust: "yes" } },
        }),
      );
      fetching = true;
      assert.equal(await goEdit("fetching turned on"), false);
    } finally {
      await graphJobs.close(mixedJobs);
    }
    // The kept path: a resolution a run kept for the same Cargo files,
    // Cargo and registry cache state is what the check reads; a change in
    // the cache for those packages leaves it unknown.
    const cargo = hostCargo({ root: mixed, trusted: false });
    if (cargo) {
      const unlocked = [
        {
          path: "Cargo.toml",
          status: "clean",
          text: '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\next = "1.0.0"\n',
        },
      ];
      const derived = [
        ...unlocked,
        { path: "Cargo.lock", status: "clean", text: "version = 4\n" },
      ];
      assert.equal(
        await knownDerivedLocks(unlocked, home, cargo, true),
        undefined,
      );
      await keptDerived(unlocked, home, cargo).keep(async () => ({
        contexts: derived,
        notices: [],
        asked: true,
      }));
      assert.deepEqual(
        await knownDerivedLocks(unlocked, home, cargo, true),
        derived,
      );
      // With downloads off only Cargo's offline answer can be reused.
      const offline = () => knownDerivedLocks(unlocked, home, cargo, false);
      assert.equal(await offline(), undefined);
      await keptOfflineLock("Cargo.toml", unlocked, home, cargo, async () => ({
        lock: "version = 4\n",
      }));
      assert.equal((await offline())?.[1]?.path, "Cargo.lock");
      write(home, "registry/cache/index/ext-1.0.1.crate", "a newer archive");
      assert.equal(await offline(), undefined);
      assert.equal(
        await knownDerivedLocks(unlocked, home, cargo, true),
        undefined,
      );
    }
    // Each auto-sync owns its notice file: another session on the project
    // starting never writes over the count the first one's sync reads.
    const switched = process.env.PYMTHEG_AUTO_SYNC;
    process.env.PYMTHEG_AUTO_SYNC = "1";
    // A sync that starts removes the files of its own host and pid
    // namespace whose owner has gone (here a process that has exited); it
    // keeps a live owner's, another identity's (whose pids it cannot see:
    // a container sharing the project), one named without an identity, and
    // any name outside the pattern; a file it cannot remove does not stop
    // it starting.
    const identity = ownerIdentity();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const id = "0123abcd-0123-4567-89ab-0123456789ab";
    const rebuildable = join(project, ".pymtheg/rebuildable");
    const names = [
      `graph-sync-notices.${identity}.${gone}.${id}`,
      `graph-sync-notices.${identity}.${process.pid}.${id}`,
      `graph-sync-notices.000000000000.${gone}.${id}`,
      `graph-sync-notices.${gone}.${id}`,
      `graph-sync-notices.${gone}`,
    ];
    if (identity) {
      for (const name of names) write(rebuildable, name, "1");
      chmodSync(rebuildable, 0o500);
      try {
        await stopProjectSync(await startProjectSync(project));
      } finally {
        chmodSync(rebuildable, 0o700);
      }
    }
    const first = await startProjectSync(project);
    if (identity)
      assert.deepEqual(
        names.map((name) => existsSync(join(rebuildable, name))),
        [false, true, true, true, true],
      );
    let second;
    try {
      noticeChange(first.autoSync.inventory, "a.ts");
      second = await startProjectSync(project);
      assert.equal(
        readNotices(first.autoSync.inventory.noticesFile),
        Atomics.load(first.autoSync.inventory.counter, 0),
      );
    } finally {
      process.env.PYMTHEG_AUTO_SYNC = switched;
      if (second) await stopProjectSync(second);
      await stopProjectSync(first);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a running MCP server keeps the graph equal to a cold index as files change", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "pym-auto-sync-"));
  const root = join(base, "project");
  let client;
  try {
    execFileSync("git", ["init", "-q", root]);
    // Nothing a language module reads yet: the code is written once the
    // server runs (below).
    write(root, "README.md", "# A design, for now\n");
    // A server of a release with a graph of its own keeps that one current:
    // it holds its lease, and this server watches all the same.
    write(
      root,
      ".pymtheg/rebuildable/graph-sync.lease",
      JSON.stringify({ pid: process.pid, host: hostname() }) + "\n",
    );
    const session = async (root, env = {}) => {
      const opened = new Client({ name: "auto-sync", version: "1" });
      await opened.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [resolve("dist/cli/main.js"), "mcp", root],
          // Started in the project, as an agent starts it: so is the daemon.
          cwd: root,
          // The shared daemon leaves with its last client.
          env: {
            ...process.env,
            PYMTHEG_AUTO_SYNC: "1",
            PYMTHEG_GRAPH_DAEMON_LINGER_MS: "0",
            ...env,
          },
          stderr: "pipe",
        }),
      );
      return opened;
    };
    client = await session(root);
    const graphCall = async (action, more = {}) => {
      let reply = await client.callTool({
        name: "code_graph",
        arguments: { action, wait: true, ...more },
      });
      reply = reply.structuredContent ?? JSON.parse(reply.content[0].text);
      while (reply.state === "running") {
        const next = await client.callTool({
          name: "graph_result",
          arguments: { jobId: reply.jobId, wait: true },
        });
        reply = next.structuredContent ?? JSON.parse(next.content[0].text);
      }
      assert.ok(reply.summary, JSON.stringify(reply));
      return reply;
    };
    const status = async () => (await graphCall("status")).summary.sync;
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    /** The revision once a newer one than `after` shows with nothing pending. */
    const synced = async (after) => {
      for (;;) {
        const sync = await status();
        // Auto-sync starts alongside the server: until it watches, a reply
        // carries no `autoSync` (or mode "off"), and the test asks again.
        if (!sync.autoSync || sync.autoSync.mode === "off") continue;
        // A machine whose watches are used up cannot run this test.
        if (
          /system's (file )?watch limit|limit on open watches/.test(
            sync.autoSync.reason ?? "",
          )
        ) {
          t.skip(sync.autoSync.reason);
          return null;
        }
        assert.equal(
          sync.autoSync.mode,
          "watching",
          JSON.stringify(sync.autoSync),
        );
        // An answer read in the middle of a sync that has ended since says that
        // nothing is pending; that it is not complete, it says too.
        if (
          sync.complete &&
          !sync.autoSync.pending &&
          (sync.revision ?? 0) > after
        )
          return sync.revision;
      }
    };
    const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
    // With nothing to index, auto-sync waits: it watches, and no daemon,
    // sync process or index is made.
    const daemons = () =>
      process.platform !== "linux"
        ? []
        : readdirSync("/proc")
            .filter((d) => /^\d+$/.test(d))
            .filter((pid) => {
              let args;
              try {
                args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
              } catch {
                return false;
              }
              return (
                args.includes("graph-daemon") &&
                (args.includes(root) || args.includes(realpathSync(root)))
              );
            });
    let waiting = await status();
    while (!waiting.autoSync || waiting.autoSync.mode === "off")
      waiting = await status();
    assert.equal(waiting.autoSync.mode, "watching", JSON.stringify(waiting));
    // A read answers from the empty tree, as a complete empty index, and
    // starts nothing.
    assert.equal(waiting.complete, true, JSON.stringify(waiting));
    assert.deepEqual(daemons(), []);
    assert.equal(existsSync(graph), false);
    // The first files a module reads start auto-sync as for any project,
    // here in a folder moved in whole (one notice, for the folder).
    const staged = join(base, "staged");
    write(
      staged,
      "src/a.ts",
      'import { b } from "./b.js";\nexport const a = () => b();\n',
    );
    write(staged, "src/b.ts", "export function b() {\n  return 1;\n}\n");
    // A file that fails to parse: each sync keeps its stored failure.
    write(staged, "src/broken.ts", "export const = ;\n");
    renameSync(join(staged, "src"), join(root, "src"));
    // A search right after finds them, or says that it is behind them.
    const { summary: early } = await graphCall("search", { query: "b" });
    assert.ok(
      early.resultCounts.symbols + early.resultCounts.matches > 0 ||
        early.sync.autoSync?.pending ||
        early.sync.complete === false ||
        early.staleFileCount > 0,
      JSON.stringify(early),
    );
    let connections;
    const equalToCold = async (step, sourceFilter) => {
      const reader = openSqliteGraphStore(graph, undefined, { readOnly: true });
      const projectId = reader.projectId;
      graphStore.close(reader);
      const coldPath = join(base, "cold.sqlite");
      rmSync(coldPath, { force: true });
      const cold = openSqliteGraphStore(coldPath, projectId);
      try {
        await indexProject(
          root,
          await discoverLanguages(),
          graphStore.graphStorage(cold),
          { excludeDirectories: [".pymtheg"], sourceFilter },
        );
      } finally {
        graphStore.close(cold);
      }
      // A closed store is released (a daemon closes one on every sync):
      // the connections alive stay as many as after the first step.
      const live = queryObjects(DatabaseSync, { format: "count" });
      connections ??= live;
      assert.ok(live <= connections, `${step}: ${live} connections alive`);
      assert.deepEqual(
        compareRows(storeRows(graph), storeRows(coldPath)),
        [],
        step,
      );
    };
    let revision = await synced(0);
    if (revision === null) return;
    await equalToCold("first sync");
    // The daemon syncs in a child process of its own, so the sync's memory
    // goes back to the system when that process ends (Linux: /proc).
    if (process.platform === "linux") {
      const read = (pid, file) => {
        try {
          return readFileSync(`/proc/${pid}/${file}`, "utf8");
        } catch {
          return "";
        }
      };
      const pids = readdirSync("/proc").filter((d) => /^\d+$/.test(d));
      const daemon = pids.find((pid) => {
        const args = read(pid, "cmdline").split("\0");
        return (
          args.includes("graph-daemon") &&
          (args.includes(root) || args.includes(realpathSync(root)))
        );
      });
      const parentOf = (pid) => read(pid, "stat").split(") ")[1]?.split(" ")[1];
      assert.deepEqual(
        pids
          .filter((pid) => parentOf(pid) === daemon)
          .map((pid) =>
            read(pid, "cmdline").includes("graph-sync-process-main.js"),
          ),
        [true],
      );
    }
    write(
      root,
      "src/b.ts",
      "export function b() {\n  return 2;\n}\nexport const c = 3;\n",
    );
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("edit");
    // A link check straight after an edit reads the edit: it waits for
    // auto-sync to sync what it has noticed.
    const link = async (args) => {
      let reply = await client.callTool({
        name: "requirement_links",
        arguments: args,
      });
      assert.equal(reply.isError, undefined, JSON.stringify(reply));
      reply = reply.structuredContent;
      if (reply.state === "running")
        reply = (
          await client.callTool({
            name: "link_result",
            arguments: { jobId: reply.jobId, wait: true },
          })
        ).structuredContent;
      return reply;
    };
    await link({
      action: "requirement",
      id: "R1",
      title: "B",
      trust: "source-only",
    });
    await link({ action: "add", record: "R1", selector: "b" });
    write(
      root,
      "src/b.ts",
      "export function b() {\n  return 4;\n}\nexport const c = 3;\n",
    );
    const checked = await link({ action: "check" });
    assert.equal(checked.summary.counts.changed, 1, JSON.stringify(checked));
    // Synced and nothing pending: read as indexed, no second walk of files.
    assert.equal(checked.summary.graph.syncMode, "stored");
    revision = await synced(revision);
    if (revision === null) return;
    // plan_versions reads the graph as indexed exactly when auto-sync holds
    // it current, and checks files otherwise.
    const plan = async (args) =>
      (await client.callTool({ name: "plan_versions", arguments: args }))
        .structuredContent;
    await plan({ action: "start", id: "v1", items: [{ item: "R1" }] });
    const planned = await plan({});
    assert.equal(
      planned.graph.asIndexed === true,
      planned.graphUpdate.state === "current",
      JSON.stringify(planned),
    );
    write(
      root,
      "src/new.ts",
      'import { c } from "./b.js";\nexport const d = c;\n',
    );
    rmSync(join(root, "src/a.ts"));
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("add and delete");
    // A change to the ignore rules alone, then nothing: the sync it starts
    // completes. Watching again under the new rules counts a notice, which
    // the sync process must see too (its notices file), or it takes the
    // capture as stale and the index stays incomplete until some other
    // notice comes. The rules are replaced
    // as an atomic writer replaces a file (renamed into place), so their
    // file's last event comes before the watch is set again.
    const replace = (path, text) => {
      write(root, `${path}.next`, text);
      renameSync(join(root, `${path}.next`), join(root, path));
    };
    write(root, "hidden/h.ts", "export const h = 1;\n");
    revision = await synced(revision);
    if (revision === null) return;
    replace(".gitignore", "hidden/\n");
    revision = await synced(revision);
    if (revision === null) return;
    const hidden = await status();
    assert.equal(hidden.complete, true, JSON.stringify(hidden));
    replace(".gitignore", "");
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("ignore rules changed and changed back");
    // A base named without its ending: `tsconfig.base` itself is not there and
    // never will be. The server syncs once, and rests.
    write(root, "tsconfig.base.json", '{"compilerOptions":{"strict":true}}');
    write(root, "base/tsconfig.json", '{"extends":"../tsconfig.base"}');
    write(root, "base/x.ts", "export const x = 1;\n");
    revision = await synced(revision);
    if (revision === null) return;
    for (let asked = 0; asked < 5; asked++) {
      const rested = await status();
      assert.equal(rested.autoSync.pending, false, JSON.stringify(rested));
      assert.equal(rested.revision, revision, JSON.stringify(rested));
      assert.equal(rested.complete, true, JSON.stringify(rested));
    }
    await equalToCold("a base named without its ending");
    // A config that Git ignores is read, and watched, where another config
    // names it: when it is made, changed and removed.
    replace(".gitignore", ".gen/\n");
    write(root, "app/tsconfig.json", '{"extends":"./.gen/tsconfig.json"}');
    write(root, "app/lib/f.ts", "export function f() {}\n");
    write(root, "app/use.ts", 'import { f } from "$lib/f";\nf();\n');
    revision = await synced(revision);
    if (revision === null) return;
    const generated = (paths) =>
      JSON.stringify({ compilerOptions: { paths: { "$lib/*": [paths] } } });
    /** Whether a file beside the named one is read, and what the call is. */
    const read = () => {
      const reader = openSqliteGraphStore(graph, undefined, { readOnly: true });
      try {
        return [
          !!graphStore.getFile(reader, "app/.gen/beside.ts"),
          graphStore
            .links(reader)
            .find((l) => l.file === "app/use.ts" && l.kind === "calls")
            ?.resolution,
        ];
      } finally {
        graphStore.close(reader);
      }
    };
    for (const [step, text, resolution] of [
      ["made", generated("../lib/*"), "resolved"],
      ["changed", generated("../gone/*"), "unresolved"],
      ["removed", null, "unresolved"],
      ["made again", generated("../lib/*"), "resolved"],
    ]) {
      if (text === null) rmSync(join(root, "app/.gen"), { recursive: true });
      else {
        write(root, "app/.gen/tsconfig.json", text);
        write(root, "app/.gen/beside.ts", "export const beside = 1;\n");
      }
      revision = await synced(revision);
      if (revision === null) return;
      await equalToCold(
        `a named config that Git ignores ${step}`,
        await projectSourceFilter(root),
      );
      assert.deepEqual(read(), [false, resolution], step);
      const settled = await status();
      assert.equal(
        settled.complete,
        true,
        `${step}: ${JSON.stringify(settled)}`,
      );
    }
    rmSync(join(root, "app"), { recursive: true });
    replace(".gitignore", "");
    revision = await synced(revision);
    if (revision === null) return;
    // A folder deleted and made again at its path is another folder: it is
    // watched again, so an edit in it after its first sync is noticed.
    rmSync(join(root, "src"), { recursive: true });
    write(root, "src/b.ts", "export function b() {\n  return 5;\n}\n");
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("folder made again");
    write(root, "src/b.ts", "export function b() {\n  return 6;\n}\n");
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("edit in a folder made again");
    write(
      root,
      "src/b.ts",
      "export function b() {\n  return 4;\n}\nexport const c = 3;\n",
    );
    write(
      root,
      "src/new.ts",
      'import { c } from "./b.js";\nexport const d = c;\n',
    );
    revision = await synced(revision);
    if (revision === null) return;
    // An explicit index right after an edit, while auto-sync syncs the same
    // edit, ends complete: auto-sync holds while it runs, so neither takes
    // the store from the other. Over MCP and from the CLI.
    for (let round = 0; round < 5; round++) {
      const edit = (n) =>
        write(
          root,
          "src/b.ts",
          `export function b() {\n  return ${n};\n}\nexport const c = 3;\n`,
        );
      edit(10 + round);
      const indexed = await graphCall("index");
      assert.equal(indexed.state, "complete", JSON.stringify(indexed));
      assert.equal(
        indexed.summary.sync.complete,
        true,
        JSON.stringify(indexed),
      );
      edit(20 + round);
      const cli = spawnSync(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          "graph",
          "index",
          "--root",
          root,
          "--json",
        ],
        { encoding: "utf8" },
      );
      assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    }
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("explicit indexes");
    // A holder that dies (killed, crashed) releases its hold with its
    // connection: auto-sync syncs the edit made while it held.
    const holder = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const daemon = await import(${JSON.stringify(
          pathToFileURL(resolve("dist/graph/daemon-client.js")).href,
        )});
        const client = await daemon.connectDaemon(process.env.HOLD_ROOT, { start: false });
        if (!client) process.exit(1);
        await daemon.holdDaemonSync(client);
        console.log("held");
        setInterval(() => {}, 1 << 30);`,
      ],
      {
        env: { ...process.env, HOLD_ROOT: realpathSync(root) },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    const gone = new Promise((done) => holder.once("exit", done));
    let said = "";
    holder.stdout.on("data", (chunk) => (said += chunk));
    await until(() => said.includes("held") || holder.exitCode !== null);
    assert.equal(said.trim(), "held");
    write(root, "src/held.ts", "export const held = 1;\n");
    holder.kill("SIGKILL");
    await gone;
    revision = await synced(revision);
    if (revision === null) return;
    await equalToCold("after a dead holder");
    // The folder deleted and made again at its path while its daemon runs
    // (here moved aside and copied back), with a new file: a session started
    // afterwards serves the new folder. The first session's daemon holds
    // the sync lease at this path.
    const daemon = JSON.parse(
      readFileSync(
        join(root, ".pymtheg/rebuildable/code-graph-sync.lease"),
        "utf8",
      ),
    ).pid;
    const aside = join(base, "aside");
    renameSync(root, aside);
    cpSync(aside, root, { recursive: true });
    rmSync(aside, { recursive: true, force: true });
    write(root, "src/fresh.ts", "export const fresh = 1;\n");
    // Rust's parse reads the working directory, which the old daemon lost.
    write(
      root,
      "Cargo.toml",
      '[package]\nname = "p"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    write(root, "src/lib.rs", "pub fn fresh() -> u32 {\n    1\n}\n");
    // The first session ends, and its daemon with it, before the new one
    // starts: the new daemon finds no live holder and takes the lease as
    // it starts, so it watches from its first status. (A daemon that
    // could still hold the lease would make the new one read until its
    // next heartbeat: a race, not this test's subject.)
    const first = client;
    client = undefined;
    await first.close();
    await until(() => !alive(daemon));
    client = await session(root);
    if ((await synced(revision)) === null) return;
    await equalToCold("after the folder was made again");
    await client.close();
    // The daemon's background Rust run is finished when the last client has
    // left, for the next session.
    const crate = join(base, "crate");
    writeProject(crate, GATES);
    const scip = join(base, "answer.scip");
    writeFileSync(scip, gateScip());
    const go = join(base, "go");
    const tools = fakeToolchain(join(base, "tools"), {
      scip,
      metadata: metadata(),
      until: go,
    });
    await initializeWorkspace(crate, undefined, { trust: "trusted" });
    const env = {
      ...environment(tools),
      PYMTHEG_GRAPH_DAEMON_LINGER_MS: "1",
    };
    const leaseOf = () =>
      JSON.parse(
        readFileSync(
          join(crate, ".pymtheg/rebuildable/code-graph-sync.lease"),
          "utf8",
        ),
      ).pid;
    /** The process of the run that is held now. */
    const held = async () => {
      await until(() => existsSync(tools.ready));
      const pid = Number(readFileSync(tools.ready, "utf8"));
      rmSync(tools.ready);
      return pid;
    };
    const rust = async () => (await graphCall("status")).summary.toolchain.rust;
    const working = async () =>
      (await graphCall("status")).summary.warnings.includes(
        "rust-index-running",
      );
    // The server asks nothing before the daemon's run is held: its own, which
    // follows its first look, waits for its turn.
    client = await session(crate, env);
    const run = await held();
    while ((await status()).autoSync?.mode !== "watching");
    const itsDaemon = leaseOf();
    assert.notEqual(itsDaemon, client.transport.pid);
    assert.equal(await working(), true);
    await client.close();
    assert.ok(alive(run) && alive(itsDaemon));
    writeFileSync(go, "");
    await until(() => !alive(itsDaemon));
    assert.equal(runs(tools), 1);
    client = await session(crate, env);
    while ((await status()).autoSync?.mode !== "watching");
    assert.equal((await rust()).state, "used");
    assert.equal(await working(), false);
    // A run ends with the process that started it, also a killed one: the
    // daemon, and then the server, which goes on without it.
    const edit = (text) => write(crate, "src/b.rs", GATES["src/b.rs"] + text);
    rmSync(go);
    edit("pub fn second() {}\n");
    const second = await held();
    process.kill(leaseOf(), "SIGKILL");
    await until(() => !alive(second));
    edit("pub fn third() {}\n");
    await graphCall("index");
    const third = await held();
    process.kill(client.transport.pid, "SIGKILL");
    await until(() => !alive(third));
    // One that ends with 2, as a file does not parse, has done its work: the
    // next edit gets its answers too, also where no auto-sync starts a run.
    writeFileSync(go, "");
    write(crate, "src/broken.ts", "export const = ;\n");
    client = await session(crate, { ...env, PYMTHEG_AUTO_SYNC: "0" });
    await graphCall("index");
    await until(async () => (await rust()).state === "used");
    const before = runs(tools);
    edit("pub fn fourth() {}\n");
    await graphCall("search", { query: "fourth" });
    await until(
      async () => runs(tools) > before && (await rust()).state === "used",
    );
  } finally {
    await client?.close();
    rmSync(base, { recursive: true, force: true });
  }
});
