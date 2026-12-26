// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-43: the Rust toolchain route's runs with a controlled fake toolchain:
// reuse and re-runs, cancellation, the run limit, warm equals cold, and
// declared inputs (C-109). No test asserts a time.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, test as nodeTest } from "node:test";
import { withDesignLock } from "../dist/architecture/design-lock.js";
import { executeGraph } from "../dist/graph/commands.js";
import { openSqliteGraphStore } from "../dist/graph/index.js";
import { upgradeTurn } from "../dist/mcp/rust-upgrade.js";
import { setRunControls } from "../dist/graph/languages/rust/toolchain-route.js";
import { graphWork } from "../dist/graph/work.js";
import { toolchainWorkDirectory } from "../dist/project/local-trust.js";
import { systemClock } from "../dist/backends/process.js";
import { storagePath } from "../dist/storage/local.js";
import { controlledClock } from "./controlled-clock.ts";
import {
  GATES,
  environment,
  fakeToolchain,
  gateScip,
  index,
  metadata,
  ready,
  runs,
  sameRows,
  scratch,
  treeContents,
  withTrustedTools,
  writeProject,
} from "./rust-toolchain-harness.ts";
import { namedIn } from "../dist/graph/languages/rust/toolchain-named-files.js";
import * as graphStore from "../dist/graph/store.js";

// "The run limit" sets the route's clock and "source first" the process's
// PATH and Cargo cache, for the whole process: they run alone, first. The
// other tests pass their tools to the index they run, share nothing, and
// run at once.
const serial = nodeTest;
const concurrent = [];
const test = (...args) => concurrent.push(args);

test("cache: unchanged inputs reuse the index; an edit to a Rust file, a manifest or another project file runs rust-analyzer again; an edit that makes the route partial leaves no earlier outcome and the rows equal a cold index", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const first = await index(project, root, env);
    assert.equal(first.state.cached, false);
    const second = await index(project, root, env);
    assert.equal(second.state.cached, true);
    assert.equal(second.state.key, first.state.key);
    assert.equal(runs(tools), 1);
    assert.deepEqual(
      second.links.map((l) => [l.id, l.resolution, l.targetId]),
      first.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn more() {}\n",
    );
    const edited = await index(project, root, env);
    assert.equal(edited.state.cached, false);
    assert.equal(runs(tools), 2);
    writeFileSync(join(project, "data.json"), "{}");
    await index(project, root, env);
    assert.equal(runs(tools), 3);
    // A text that nothing names is not in the run's copy, nor in its key.
    writeFileSync(join(project, "data.txt"), "text");
    await index(project, root, env);
    assert.equal(runs(tools), 3);
    // A page counts only where a text names it: not one of the language, or one
    // read when the program runs.
    const named = `#[embed(folder = "../../assets")] struct A;
load!("../../web/*.html", "word"); at_root!("web/a dist");
include!("../../../gen/made.inc"); include!(concat!(env!("OUT_DIR"), "/a/x.rs"));
include!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../in/", "x.inc"));
#[doc = "../../no"] const T: &str = include_str!("../../../README.md");
fn f() { println!("../../no"); read("../../no"); }`;
    const { paths, endings } = namedIn(
      [
        { path: "crates/a/src/lib.rs", text: named },
        // A build script reads them itself, also in a module or by another name.
        { path: "crates/a/gen/main.rs", text: "mod more;" },
        { path: "crates/a/gen/more.rs", text: 'read("../../proto/x.txt");' },
      ],
      [{ path: "crates/a/Cargo.toml", text: 'build = "gen/main.rs"' }],
    );
    for (const path of [
      "README.md",
      "assets",
      "gen/made.inc",
      "in/x.inc",
      "proto/x.txt",
      "web",
      "web/a dist",
    ])
      assert.ok(paths.includes(path), path);
    assert.ok(endings["crates/a"].includes("word"));
    assert.equal(
      paths.some((path) => /(?:^|\/)(?:no|x\.rs)$/.test(path)),
      false,
    );
    // The three runs shared one warm folder, which keeps no project copy.
    const warmFolders = readdirSync(join(root, "toolchain", "rust")).filter(
      (n) => /^warm-[0-9a-f]{32}$/.test(n),
    );
    assert.equal(warmFolders.length, 1);
    assert.equal(
      existsSync(join(root, "toolchain", "rust", warmFolders[0], "project")),
      false,
    );
    writeFileSync(
      join(project, "Cargo.toml"),
      GATES["Cargo.toml"] + "\n[features]\nextra = []\n",
    );
    const used = await index(project, root, { ...env, store: "warm.sqlite" });
    assert.equal(runs(tools), 4);
    assert.equal(used.state.state, "used");
    assert.ok(
      used.links.some((l) => l.data?.toolchain?.selection === "seen"),
      "the used index records a label",
    );
    // cargo metadata now fails offline (partial), and a Rust file changes.
    fakeToolchain(join(root, "tools"), { scip, metadata: null });
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn added() {}\n",
    );
    const warm = await index(project, root, { ...env, store: "warm.sqlite" });
    const cold = await index(project, root, { ...env, store: "cold.sqlite" });
    assert.equal(warm.state.state, "partial");
    assert.equal(cold.state.state, "partial");
    assert.equal(
      warm.links.some((l) => l.data?.toolchainOutcome || l.data?.toolchain),
      false,
      "no record or outcome survives",
    );
    sameRows(warm, cold);
  });
});

test("cancellation: aborting the index ends a rust-analyzer that never finishes and leaves nothing running, also before it has opened its pipe", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // Exit handshake: the hanging fake opens the write end of this FIFO and
    // keeps it; once it dies, by any signal, a reader sees end of file.
    const alive = join(root, "alive.fifo");
    execFileSync("mkfifo", [alive]);
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      hang: true,
      alive,
    });
    const cancel = async (whenRunning) => {
      const controller = new AbortController();
      const indexing = index(project, root, {
        environment: environment(tools),
        signal: controller.signal,
      });
      await whenRunning(indexing);
      controller.abort();
      const dump = await indexing;
      assert.deepEqual(
        dump.report.analysisErrors.map((e) => e.message),
        ["Indexing was cancelled"],
      );
    };
    // Cancelled while the fake waits to open its pipe (no reader yet): the
    // index still ends, and the fake has exited.
    await cancel((indexing) => ready(tools.started, indexing));
    const pid = Number(readFileSync(tools.started, "utf8"));
    assert.ok(pid > 0, `the fake recorded its pid (${pid})`);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    // Cancelled once the fake runs. Held read-write first, so the fake's
    // open never waits; the reader opens only after the readiness handshake,
    // then the hold is dropped, so end of file means the fake exited.
    const hold = openSync(alive, constants.O_RDWR);
    let gone;
    try {
      await cancel(async (indexing) => {
        await ready(tools.ready, indexing);
        const reader = createReadStream(null, { fd: openSync(alive, "r") });
        gone = new Promise((resolve, reject) => {
          reader.on("data", () => {});
          reader.on("end", resolve);
          reader.on("error", reject);
        });
      });
    } finally {
      closeSync(hold);
    }
    await gone;
    assert.deepEqual(
      readdirSync(join(root, "toolchain", "rust")).filter((n) =>
        n.startsWith("run-"),
      ),
      [],
    );
  });
});

serial(
  "the run limit: a hang past the limit (a controlled clock) makes the route unavailable, not stuck",
  async () => {
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, GATES);
      const scip = join(root, "answer.scip");
      writeFileSync(scip, gateScip());
      const tools = fakeToolchain(join(root, "tools"), {
        scip,
        metadata: metadata(),
        hang: true,
      });
      const clock = controlledClock();
      const LIMIT = 123456;
      // Only the run limit is controlled; other timers keep the system clock.
      const real = {
        schedule: (cb, ms) =>
          ms === LIMIT ? clock.schedule(cb, ms) : systemClock.schedule(cb, ms),
        cancel: (h) =>
          typeof h === "number" ? clock.cancel(h) : systemClock.cancel(h),
      };
      setRunControls({ clock: real, limitMs: LIMIT });
      try {
        const indexing = index(project, root, {
          environment: environment(tools),
        });
        await ready(tools.ready, indexing);
        assert.equal(clock.fireNext(), LIMIT);
        const dump = await indexing;
        assert.equal(dump.state.state, "unavailable");
        assert.match(dump.state.reason, /^rust-analyzer timed_out/);
        assert.equal(
          dump.links.some((l) => l.data?.toolchain),
          false,
        );
      } finally {
        setRunControls({});
      }
    });
  },
);

serial(
  "source first: an uncached route leaves source-only answers pending, index runs it, and a cached index answers at once; removing all Rust source deactivates its route and never serves old toolchain facts (C-43)",
  async () => {
    await scratch(async (root) => {
      const gated = (project) =>
        writeProject(project, {
          "src/lib.rs":
            GATES["src/lib.rs"] + '\n#[cfg(feature = "x")] mod x;\n',
          "src/x.rs": "pub fn extra() {}\n",
        });
      await withTrustedTools(root, {}, gated, async (project, tools) => {
        const first = await executeGraph({
          command: "index",
          root: project,
          rustSourceFirst: true,
        });
        assert.equal(first.sync.complete, true);
        assert.equal(first.toolchain.rust.state, "stale");
        assert.equal(first.toolchain.rust.pending, true);
        // With only the route waiting, a second one answers from the first.
        const again = await executeGraph({
          command: "index",
          root: project,
          rustSourceFirst: true,
        });
        assert.equal(again.sync.durationMs, 0);
        assert.equal(again.toolchain.rust.state, "stale");
        assert.equal(runs(tools), 0);
        // Its decisions wait for the run with the toolchain, which takes them.
        const waiting = () =>
          readdirSync(join(toolchainWorkDirectory(project), "rust")).filter(
            (name) => name.startsWith("decisions-"),
          ).length;
        const taken = () =>
          graphWork.counts["analyze.rust.decisionsTaken"] ?? 0;
        const links = () => {
          const store = openSqliteGraphStore(storagePath(project, "graph"));
          try {
            return graphStore.moduleLinks(store, "rust");
          } finally {
            graphStore.close(store);
          }
        };
        assert.deepEqual([waiting(), taken()], [1, 0]);
        const upgraded = await executeGraph({
          command: "index",
          root: project,
        });
        assert.equal(upgraded.toolchain.rust.state, "used");
        assert.equal(runs(tools), 1);
        assert.deepEqual([waiting(), taken()], [0, 1]);
        // A run that finds none decides the same.
        const withThem = links();
        await executeGraph({ command: "index", root: project, full: true });
        assert.equal(taken(), 1);
        assert.deepEqual(links(), withThem);
        // After one stopped while it writes, a first pass is as any other.
        const lib = join(project, "src/lib.rs");
        const text = readFileSync(lib, "utf8");
        writeFileSync(lib, `${text}pub fn more() {}\n`);
        const stop = new AbortController();
        await assert.rejects(
          executeGraph(
            { command: "index", root: project },
            {
              signal: stop.signal,
              progress: ({ phase }) => phase === "analyze" && stop.abort(),
            },
          ),
        );
        const next = await executeGraph({
          command: "index",
          root: project,
          rustSourceFirst: true,
        });
        assert.equal(next.toolchain.rust.pending, true);
        assert.equal(waiting(), 1);
        writeFileSync(lib, text);
        await executeGraph({ command: "index", root: project, full: true });
        assert.deepEqual(links(), withThem);
        for (const suffix of ["", "-wal", "-shm"])
          await rm(storagePath(project, "graph") + suffix, { force: true });
        const cached = await executeGraph({
          command: "index",
          root: project,
          rustSourceFirst: true,
        });
        assert.equal(cached.toolchain.rust.state, "used");
        assert.equal(cached.toolchain.rust.cached, true);
        assert.equal(runs(tools), 1);
        // Only the default pass is cached when the user enables all features.
        writeFileSync(
          join(project, ".pymtheg/settings.json"),
          JSON.stringify({
            version: 1,
            scenarios: {},
            graph: { rustAllFeatures: true },
          }),
        );
        const request = { command: "index", root: project };
        const pending = await executeGraph({
          ...request,
          rustSourceFirst: true,
        });
        assert.equal(pending.toolchain.rust.state, "used");
        assert.equal(pending.toolchain.rust.allFeatures.state, "pending");
        assert.equal(runs(tools), 1);
        // The command makes both rounds, and reports what they did together.
        for (const suffix of ["", "-wal", "-shm"])
          await rm(storagePath(project, "graph") + suffix, { force: true });
        const all = JSON.parse(
          execFileSync(
            process.execPath,
            ["dist/cli/main.js", "graph", "index", "--json", "--root", project],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
          ),
        );
        assert.equal(all.toolchain.rust.allFeatures.state, "used");
        assert.equal(all.sync.report.indexed, all.counts.files);
        assert.equal(all.sync.report.unchanged, 0);
        assert.equal(runs(tools), 2);
        // The run a server makes by itself, with nothing in the settings,
        // stores the same links; until then, and never by an index, none.
        const everyFeature = links();
        writeFileSync(
          join(project, ".pymtheg/settings.json"),
          JSON.stringify({ version: 1, scenarios: {} }),
        );
        const kept = join(toolchainWorkDirectory(project), "rust");
        for (const name of readdirSync(kept))
          if (name.includes("-allfeatures"))
            await rm(join(kept, name), { force: true });
        const source = readFileSync(lib, "utf8");
        for (const [asked, state, edit = ""] of [
          [{}, undefined],
          [{ rustSecondRun: true }, "used"],
          [{}, "used"],
          // Also one that analyses again has its answers, an edit does not,
          // and with the edit taken back they are there again.
          [{ full: true }, "used"],
          [{ full: true }, undefined, "pub fn more() {}\n"],
          [{ full: true }, "used"],
        ]) {
          writeFileSync(lib, source + edit);
          let { toolchain } = await executeGraph({ ...request, ...asked });
          // After an edit the toolchain's round follows, as the command makes it.
          if (toolchain.rust.state === "stale")
            ({ toolchain } = await executeGraph(request));
          assert.equal(toolchain.rust.state, "used");
          assert.equal(toolchain.rust.allFeatures?.state, state);
        }
        assert.deepEqual(links(), everyFeature);
        // Killed hard while it writes, that run takes the completion with it:
        // what is synced next makes the graph whole again.
        const dist = (path) =>
          JSON.stringify(new URL(`../dist/${path}`, import.meta.url).href);
        const writing = spawn(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { executeGraph } from ${dist("graph/commands.js")};
            import { stopPoints } from ${dist("graph/store.js")};
            import { writeSync } from "node:fs";
            stopPoints.reached = (point) => {
              if (point !== "finish") return;
              writeSync(1, "writing");
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
            };
            await executeGraph(${JSON.stringify({ ...request, full: true, rustSecondRun: true })});`,
          ],
          { stdio: ["ignore", "pipe", "inherit"] },
        );
        await once(writing.stdout, "data");
        writing.kill("SIGKILL");
        await once(writing, "close");
        const status = { command: "status", root: project };
        assert.equal((await executeGraph(status)).sync.complete, false);
        await executeGraph({ ...request, command: "sync" });
        await executeGraph(request);
        assert.equal((await executeGraph(status)).sync.complete, true);
        assert.deepEqual(links(), everyFeature);
        // A crash of rust-analyzer is not repeated on the same inputs, unless
        // it is asked for; one over the system (a full disk, no more threads)
        // can go away. The panic that only passes it on does not say which.
        const behaviour = join(dirname(tools.runs), "behaviour.json");
        const answers = readFileSync(behaviour, "utf8");
        const passedOn =
          "thread 'main' panicked at b.rs:3:4:\ncalled `Result::unwrap()` on an `Err` value: Any { .. }";
        for (const [said, tries] of [
          ["no type for `Closure`", [1, 0, 0, 1]],
          ["IOError(Os { code: 11, kind: WouldBlock })", [1, 1, 1, 1]],
          ["cannot write: no space (os error 28)", [1, 1, 1, 1]],
        ]) {
          writeFileSync(lib, `${source}// ${said}\n`);
          const scipSays = `thread 'a' panicked at a.rs:1:2:\n${said}\n${passedOn}\nnote: see`;
          writeFileSync(
            behaviour,
            JSON.stringify({ ...JSON.parse(answers), scipSays }),
          );
          const made = [];
          for (const asked of [
            {},
            {},
            { rustSourceFirst: true },
            { full: true, scriptsSince: Number.MAX_SAFE_INTEGER },
          ]) {
            const already = runs(tools);
            let { toolchain, sync } = await executeGraph({
              ...request,
              ...asked,
            });
            const unchanged = sync.durationMs === 0;
            if (toolchain.rust.state === "stale")
              ({ toolchain } = await executeGraph(request));
            made.push(runs(tools) - already);
            assert.equal(unchanged, tries[1] === 0 && made.at(-1) === 0);
            assert.equal(toolchain.rust.state, "unavailable");
            assert.ok(toolchain.rust.reason.includes(said));
          }
          assert.deepEqual(made, tries);
        }
        writeFileSync(behaviour, answers);
        writeFileSync(lib, source);
        await executeGraph(request);
        assert.deepEqual(links(), everyFeature);
        const before = readFileSync(tools.processCalls, "utf8");
        await rm(join(project, "src"), { recursive: true });
        // A Go-only checkout with Go explicitly off has no active route.
        writeFileSync(
          join(project, "main.go"),
          "package main\nfunc main() {}\n",
        );
        // Left by a run stopped between its passes.
        const folder = join(toolchainWorkDirectory(project), "rust");
        for (const name of [`${"0".repeat(64)}.jsonl`, "of-another.jsonl"])
          writeFileSync(join(folder, `decisions-${name}`), "");
        const query = { command: "search", args: ["caller"], root: project };
        const old = await executeGraph({
          ...query,
          command: "callers",
          noSync: true,
        });
        assert.equal(old.toolchain, undefined);
        assert.equal(old.sync.complete, false);
        assert.equal(old.data, null);
        assert.ok(
          old.warnings.some((w) => w.code === "rust-toolchain-rows-stale"),
        );
        for (let i = 0; i < 2; i++) {
          const current = await executeGraph(query);
          assert.equal(current.toolchain, undefined);
          assert.equal(current.sync.complete, true);
          assert.deepEqual(current.data.matches, []);
          assert.equal(current.modules.find((m) => m.id === "rust").files, 0);
        }
        assert.equal(waiting(), 1);
        const store = openSqliteGraphStore(storagePath(project, "graph"));
        try {
          assert.deepEqual(graphStore.moduleLinks(store, "rust"), []);
          assert.equal(
            graphStore.findSymbols(store).some((s) => s.module === "rust"),
            false,
          );
          assert.equal(
            graphStore
              .links(store)
              .some((l) => l.data?.toolchain || l.data?.toolchainLibrary),
            false,
          );
        } finally {
          graphStore.close(store);
        }
        assert.equal(readFileSync(tools.processCalls, "utf8"), before);
      });
      const beside = join(root, "beside");
      mkdirSync(beside);
      // Its rust-analyzer ends once this is there.
      const go = join(beside, "go");
      await withTrustedTools(
        beside,
        { until: go },
        gated,
        async (project, tools) => {
          // While a pass runs, nothing waits for it: an edit is indexed, linked
          // and answered; the pass, whose files changed, is made again.
          const cli = (...args) => {
            const child = spawn(
              process.execPath,
              ["dist/cli/main.js", ...args, "--root", project],
              { stdio: ["ignore", "pipe", "pipe"] },
            );
            let [out, said] = ["", ""];
            child.stdout.on("data", (data) => (out += data));
            child.stderr.on("data", (data) => (said += data));
            const done = new Promise((resolve) =>
              child.once("close", (code) => resolve({ code, out, said })),
            );
            return { child, done };
          };
          const lib = join(project, "src/lib.rs");
          await cli("link", "requirement", "R0", "--title", "Early").done;
          const early = await cli("link", "add", "R0", "caller", "--no-sync")
            .done;
          assert.equal(early.code, 1);
          assert.match(early.out, /^Not indexed yet: run pymtheg graph index/);
          const pass = cli("graph", "index", "--json");
          await ready(tools.ready, pass.done);
          appendFileSync(lib, "pub fn edited_now() {}\n");
          for (const args of [
            ["link", "requirement", "R1", "--title", "Edited"],
            ["link", "add", "R1", "edited_now"],
            ["link", "list", "--no-sync"],
            ["plan", "versions"],
          ]) {
            const { code, out, said } = await cli(...args).done;
            assert.equal(code, 0, `${args.join(" ")}: ${out}${said}`);
          }
          assert.equal(pass.child.exitCode, null);
          writeFileSync(go, "");
          const passed = JSON.parse((await pass.done).out);
          assert.equal(passed.toolchain.rust.state, "used");
          assert.equal(passed.sync.complete, true);
          assert.equal(
            JSON.parse((await cli("link", "check", "--json").done).out).passed,
            true,
          );
          // Nor for the second run, which has the turn of passes: no query,
          // no link and no edit; and what it publishes covers the edit.
          await rm(go);
          await rm(tools.ready);
          const turn = await upgradeTurn(project, new AbortController().signal);
          let ended = false;
          const second = executeGraph({
            command: "index",
            root: project,
            rustSecondRun: true,
          }).finally(() => (ended = true));
          await ready(tools.ready, second);
          for (const args of [
            ["graph", "search", "caller"],
            ["link", "add", "R1", "caller"],
            ["link", "add", "R1", "edited_again"],
          ]) {
            if (args[3] === "edited_again")
              appendFileSync(lib, "pub fn edited_again() {}\n");
            const { code, out, said } = await cli(...args).done;
            assert.equal(code, 0, `${args.join(" ")}: ${out}${said}`);
            assert.equal(ended, false);
          }
          writeFileSync(go, "");
          // Its files have changed: that was the default run for the new ones.
          const { toolchain, sync } = await second;
          turn.close();
          assert.equal(toolchain.rust.state, "used");
          assert.equal(toolchain.rust.allFeatures, undefined);
          assert.equal(sync.complete, true);
          assert.equal(
            JSON.parse((await cli("link", "check", "--json").done).out).passed,
            true,
          );
          // A name is found also where a file was edited after the link's own
          // sync; an impact that is withheld then does not call itself whole.
          let adds;
          await withDesignLock(project, async () => {
            adds = cli("link", "add", "R1", "variant");
            await new Promise((said) => adds.child.stderr.once("data", said));
            appendFileSync(lib, "pub fn later() {}\n");
          });
          const added = await adds.done;
          assert.equal(added.code, 0, added.out + added.said);
          const touched = ["link", "touched", "edited_now"];
          const byFile = ["link", "touched", "--file", "src/lib.rs"];
          for (const args of [touched, byFile]) {
            const { code, out } = await cli(
              ...[...args, "--impact", "--no-sync", "--json"],
            ).done;
            const impact = JSON.parse(out);
            assert.deepEqual([code, impact.impactIncomplete], [2, true]);
            assert.match(
              impact.impactNotes.join(),
              /Rust toolchain links are stale/,
            );
          }
          // A wait for another's design write is said, and ends on Ctrl-C.
          await withDesignLock(project, async () => {
            const waits = cli("link", "add", "R1", "caller");
            await new Promise((said) => waits.child.stderr.once("data", said));
            waits.child.kill("SIGINT");
            const { code, said } = await waits.done;
            assert.equal(code, 130);
            assert.match(
              said,
              /^link: another command is writing this project's design/,
            );
          });
        },
      );
    });
  },
);

const gitIn = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      // No automatic maintenance after a commit: Git runs it detached, so it
      // could still be writing the fixture (objects/maintenance.lock) after
      // the command returns.
      "-c",
      "maintenance.auto=false",
      "-c",
      "gc.auto=0",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      },
    },
  ).trim();
const NESTED = "1".repeat(40);
/**
 * A child repository (a symbolic link, an executable file and a nested Git
 * link), its export and raw commit object, and a parent checkout (the gate
 * project) that records it at `vendor/child` and leaves it unpopulated.
 */
function gitlinkFixture(root, childFiles = {}, childLinks = {}) {
  const child = join(root, "child-src");
  writeProject(child, {
    "Cargo.toml": '[package]\nname = "child"\nversion = "0.1.0"\n',
    "src/lib.rs": "pub fn child() {}\n",
    "run.sh": "#!/bin/sh\nexit 0\n",
    ".gitmodules":
      '[submodule "inner"]\n\tpath = deps/inner\n\turl = https://example.invalid/inner.git\n',
    ...childFiles,
  });
  chmodSync(join(child, "run.sh"), 0o755);
  execFileSync("ln", ["-s", "src/lib.rs", join(child, "lib-link.rs")]);
  for (const [path, target] of Object.entries(childLinks))
    execFileSync("ln", ["-s", target, join(child, path)]);
  gitIn(child, "init", "-q", "--template=");
  gitIn(child, "add", "-A");
  gitIn(
    child,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${NESTED},deps/inner`,
  );
  gitIn(child, "commit", "-q", "-m", "child");
  const commit = gitIn(child, "rev-parse", "HEAD");
  const tree = gitIn(child, "rev-parse", "HEAD^{tree}");
  const files = join(root, "inputs", "child");
  mkdirSync(files, { recursive: true });
  execFileSync("sh", [
    "-c",
    `git -C "$1" archive HEAD | tar -x -C "$2"`,
    "sh",
    child,
    files,
  ]);
  mkdirSync(join(files, "deps", "inner"), { recursive: true });
  const commitObject = join(root, "inputs", "child.commit");
  writeFileSync(
    commitObject,
    execFileSync("git", ["-C", child, "cat-file", "commit", "HEAD"]),
  );
  const project = join(root, "project");
  writeProject(project, GATES);
  gitIn(project, "init", "-q", "--template=");
  gitIn(project, "add", "-A");
  gitIn(
    project,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${commit},vendor/child`,
  );
  gitIn(project, "commit", "-q", "-m", "parent");
  const declaration = {
    version: 1,
    gitlinks: [
      {
        path: "vendor/child",
        files,
        commitObject,
        nested: [{ path: "deps/inner", commit: NESTED }],
      },
    ],
  };
  return { child, commit, tree, files, commitObject, project, declaration };
}
const ids = (dump) => dump.links.map((l) => l.id).sort();

test("C-109: verified Git-link contents reach only the compiler copy, under their own key; warm reuses it and no declaration keys as before; contents that do not match the recorded commit are refused and source-only rows stand", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const before = treeContents(fx.project);
    const plain = await index(fx.project, root, env);
    assert.equal(plain.state.state, "used");
    assert.equal(plain.state.inputs, undefined);
    let seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.files.includes("vendor/child/src/lib.rs"), false);
    const cold = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(cold.state.state, "used", JSON.stringify(cold.state));
    assert.equal(cold.state.cached, false);
    assert.notEqual(cold.state.key, plain.state.key);
    assert.deepEqual(
      cold.state.inputs.gitlinks.map(({ path, commit, tree, nested }) => [
        path,
        commit,
        tree,
        nested,
      ]),
      [["vendor/child", fx.commit, fx.tree, 1]],
    );
    assert.equal(cold.state.inputs.pkgConfig, "absent");
    seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    for (const file of [
      "vendor/child/src/lib.rs",
      "vendor/child/run.sh",
      "vendor/child/lib-link.rs",
      "vendor/child/deps/inner",
    ])
      assert.ok(seen.files.includes(file), file);
    // The checkout is never written; its Git link stays unpopulated.
    assert.deepEqual(treeContents(fx.project), before);
    assert.equal(existsSync(join(fx.project, "vendor")), false);
    // The capture is the same with and without the declaration.
    assert.deepEqual(ids(cold), ids(plain));
    const warm = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(warm.state.cached, true);
    assert.equal(warm.state.key, cold.state.key);
    assert.equal(runs(tools), 2);
    // Without the declaration again: the first key, from the cache.
    const again = await index(fx.project, root, env);
    assert.equal(again.state.key, plain.state.key);
    assert.equal(again.state.cached, true);
    assert.equal(runs(tools), 2);
    const off = await index(fx.project, root, { toolchains: null });
    const lib = join(fx.files, "src", "lib.rs");
    writeFileSync(lib, readFileSync(lib, "utf8").replace("child", "chilD"));
    const dump = await index(fx.project, root, {
      environment: environment(tools),
      rustInputs: fx.declaration,
    });
    assert.equal(dump.state.state, "unavailable");
    assert.match(
      dump.state.reason,
      /^declared compiler inputs: .*vendor\/child contents do not match commit/,
    );
    assert.deepEqual(
      dump.links.map((l) => [l.id, l.resolution, l.targetId]),
      off.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
  });
});

describe("Rust toolchain runs", { concurrency: true }, () => {
  for (const args of concurrent) nodeTest(...args);
});
