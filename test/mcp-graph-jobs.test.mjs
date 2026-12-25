// SPDX-License-Identifier: MIT
// MCP graph jobs: an inline answer is the first result page, a slow job
// hands back a progress handle, and a cancelled or crashed job leaves a store
// the next index repairs to what a cold index gives.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { until } from "./until.ts";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Worker } from "node:worker_threads";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { secondRustRun } from "../dist/cli/rust-second-run.js";
import { executeGraph } from "../dist/graph/commands.js";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { registerGraphTools } from "../dist/mcp/graph.js";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import { module as synthetic } from "./fixtures/graph-core/synthetic.mjs";
import * as graphStore from "../dist/graph/store.js";
import * as graphJobs from "../dist/mcp/graph-jobs.js";
import {
  closeSecondRun,
  createRustSecondRun,
  yieldSecondRun,
} from "../dist/mcp/rust-second-run.js";
import {
  beginSecondRun,
  keepSecondRunTries,
  secondRunEnded,
} from "../dist/graph/rust-second-run.js";
import { toolchainWorkDirectory } from "../dist/project/local-trust.js";
import { upgradeAfter, upgradeTurn } from "../dist/mcp/rust-upgrade.js";

const worker = new URL(
  "./fixtures/mcp-graph/session-worker.mjs",
  import.meta.url,
);
const graphAt = (root) => join(root, ".pymtheg/rebuildable/code-graph.sqlite");
function tree(files) {
  const base = mkdtempSync(join(tmpdir(), "c48-mcp-"));
  const root = join(base, "tree");
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  mkdirSync(join(root, ".pymtheg"), { recursive: true });
  for (const [path, text] of Object.entries(files)) write(path, text);
  return { base, root, write };
}
const synFiles = Object.fromEntries(
  Array.from({ length: 4 }, (_, i) => [`${i}.syn`, `source ${i}`]),
);
// Whatever a test found, the workers its jobs started are terminated when
// it ends.
let current;
beforeEach(() => {
  current = { workers: [] };
});
afterEach(async () => {
  await Promise.all(current.workers.map((started) => started.terminate()));
});

/** Jobs whose workers run `mode`, with a gate the test holds. */
function jobsFor(root, mode, options = {}) {
  const gate = new Int32Array(new SharedArrayBuffer(16));
  const mine = current;
  const jobs = graphJobs.createGraphJobs(root, {
    launch: (control) => {
      const started = new Worker(worker, {
        workerData: { control, gate: gate.buffer, mode, root },
        stdout: true,
        stderr: true,
      });
      mine.workers.push(started);
      return started;
    },
    ...options,
  });
  return {
    jobs,
    gate,
    stopped: async () => {
      while (Atomics.load(gate, 0) === 0)
        await Atomics.waitAsync(gate, 0, 0).value;
    },
    release: () => {
      Atomics.store(gate, 1, 1);
      Atomics.notify(gate, 1);
    },
  };
}
const run = async (jobs) => {
  const job = graphJobs.start(jobs, { command: "index" });
  await job.done;
  return job;
};
async function differencesFromCold(base, root, registry) {
  const rows = storeRows(graphAt(root));
  const path = join(base, `cold-${Math.random().toString(36).slice(2)}.sqlite`);
  const cold = openSqliteGraphStore(path, rows.project[0]);
  try {
    await indexProject(root, registry, graphStore.graphStorage(cold), {
      excludeDirectories: [".pymtheg"],
    });
  } finally {
    graphStore.close(cold);
  }
  return compareRows(rows, storeRows(path));
}

/** An upgrade stand-in: after SIGTERM it exits once told the job ended. */
const upgradeWaitingOnHold = `let ended = false, stopping = false;
process.stdin.on("data", () => { ended = true; if (stopping) process.exit(0); });
process.on("SIGTERM", () => { stopping = true; if (ended) process.exit(0); });
process.stdout.write("ready\\n");`;

test("a cancel inside a module call ends the worker; the next job repairs the store", async (t) => {
  const { base, root, write } = tree(synFiles);
  const registry = languageRegistry([synthetic]);
  const { jobs, stopped } = jobsFor(root, "pause-module");
  try {
    const job = graphJobs.start(jobs, { command: "index" });
    await stopped();
    await graphJobs.cancel(jobs, job.id);
    assert.equal(job.state, "cancelled");
    assert.equal(job.exited, true);
  } finally {
    await graphJobs.close(jobs);
  }
  // No index has completed: an answer says it is partial, and a selector
  // that matches nothing is not reported as absent.
  const before = await executeGraph(
    { command: "explore", root, args: ["absent"], noSync: true },
    { registry },
  );
  assert.deepEqual(before.partial, { indexedFiles: 0, totalFiles: 4 });
  assert.equal(before.status, "incomplete");
  assert.ok(before.warnings.some((w) => w.code === "index-partial"));
  // The store the terminated worker left is repaired by the next index.
  const repaired = await executeGraph({ command: "index", root }, { registry });
  assert.equal(repaired.sync.complete, true);
  assert.equal(repaired.partial, undefined);
  assert.deepEqual(await differencesFromCold(base, root, registry), []);
  // Closing stops a running upgrade and the worker together: the upgrade's
  // index waits on its hold for the worker's write to end (C-62), as this
  // stand-in does after SIGTERM, and then exits.
  write("0.syn", "edited source 0");
  const holding = jobsFor(root, "pause-module", {
    launchUpgrade: () =>
      spawn(process.execPath, ["-e", upgradeWaitingOnHold], {
        stdio: ["pipe", "pipe", "inherit"],
      }),
  });
  const writing = graphJobs.start(holding.jobs, { command: "index" });
  await holding.stopped();
  upgradeAfter(holding.jobs.upgrade, "stale", false);
  const upgrade = holding.jobs.upgrade.child;
  await once(upgrade.stdout, "data");
  void writing.done.then(() => upgrade.stdin.end("ended\n"));
  await graphJobs.close(holding.jobs);
  assert.equal(writing.state, "cancelled");
  assert.equal(holding.jobs.upgrade.child, undefined);
  // Another server's upgrade is waited for, and no longer once it is killed.
  const module = new URL("../dist/mcp/rust-upgrade.js", import.meta.url);
  // A server that has nothing else to do waits for the one it stops.
  const closing = `
    import { spawn } from "node:child_process";
    import * as rust from ${JSON.stringify(module.href)};
    const hangs = ["-e", "setInterval(() => {}, 1000)"];
    const upgrade = rust.createRustUpgrade("/", () =>
      spawn(process.execPath, hangs, { stdio: "ignore", detached: true }));
    rust.upgradeAfter(upgrade, "stale", false);
    await rust.closeRustUpgrade(upgrade);
    console.log("closed");`;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", closing],
    { encoding: "utf8" },
  );
  assert.deepEqual([status, stdout, stderr], [0, "closed\n", ""]);
  const other = spawn(
    process.execPath,
    [
      "-e",
      `import(${JSON.stringify(module.href)}).then(({ upgradeTurn }) => upgradeTurn(${JSON.stringify(root)}, new AbortController().signal)).then((turn) => { console.log("held"); setInterval(() => turn, 1000); });`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  try {
    await once(other.stdout, "data");
    await assert.rejects(upgradeTurn(root, AbortSignal.abort()));
  } finally {
    other.kill("SIGKILL");
  }
  const turn = await upgradeTurn(root, new AbortController().signal);
  turn.close();
  // The second Rust run waits while an index is at work, and while memory is
  // short. Killed from outside while it writes, the graph is mended and it is
  // made once more, however often it had to give way meanwhile; an edit ends
  // it, by force if it does not go.
  let busy = 2;
  const verdicts = ["later", "start"];
  const launched = [];
  let launch, code;
  const next = () => new Promise((resolve) => (launch = resolve));
  const gaveUp = Promise.withResolvers();
  let whole = true;
  let mended = 0;
  const mend = () => {
    mended++;
    whole = true;
    void yieldSecondRun(second); // As the index does that mends.
  };
  const wanted = async () => {
    if (verdicts.length) return verdicts.shift();
    if (!whole) return "mend";
    const ended = secondRunEnded(root, "features", "inputs");
    if (ended === undefined) return "start";
    gaveUp.resolve(ended);
    return "no";
  };
  const second = createRustSecondRun(root, () => busy-- > 0, mend, {
    quietMs: 1,
    graceMs: 1,
    wanted,
    launch: () => {
      beginSecondRun(root, "features", "inputs");
      const child = spawn(process.execPath, ["-e", code], {
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      });
      launched.push(child);
      child.stdout.once("data", () => launch(child));
      return child;
    },
  });
  code = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log("ready");`;
  let starts = next();
  await yieldSecondRun(second);
  for (let kill = 0; kill < 2; kill++) {
    const child = await starts;
    starts = next();
    whole = false;
    child.kill("SIGKILL");
  }
  assert.match(await gaveUp.promise, /broken off twice/);
  assert.deepEqual([launched.length, verdicts.length, mended], [2, 0, 2]);
  assert.ok(busy < 0);
  // Other inputs begin anew.
  assert.equal(secondRunEnded(root, "features", "others"), undefined);
  keepSecondRunTries(root, "features", undefined);
  await yieldSecondRun(second);
  const child = await starts;
  await yieldSecondRun(second);
  assert.equal(child.signalCode, "SIGKILL");
  await closeSecondRun(second);
  assert.equal(second.run.child, undefined);
  // Memory that runs short in a run for packages below the root, and stays so:
  // one attempt, then the end. With room again the others are looked at, but
  // not for ever where no folder was at work.
  t.mock.timers.enable({ apis: ["setInterval"] });
  const folder = join(toolchainWorkDirectory(root), "rust-roots/a/rust");
  for (const recovers of [false, true]) {
    let free = Infinity;
    const asked = [];
    const graph = async ({ command, rustSecondRun }, { signal, progress }) => {
      asked.push(command === "status" ? command : rustSecondRun);
      const rust = { key: "inputs", nestedReady: true };
      if (command === "status") {
        if (recovers) free = Infinity;
        return { root, staleFiles: [], toolchain: { rust } };
      }
      if (asked.length === 2) {
        mkdirSync(folder, { recursive: true });
        const tries = { key: "folder", reason: "", broken: 1, running: true };
        writeFileSync(join(folder, "failed.json"), JSON.stringify(tries));
      }
      progress({ phase: "analyze", module: "rust", done: 0, total: 1 });
      free = 0;
      t.mock.timers.tick(1000);
      signal.throwIfAborted();
    };
    const { signal } = new AbortController();
    await secondRustRun({ root }, signal, () => free, graph);
    const once = ["status", "nested", "status"];
    assert.deepEqual(
      asked,
      recovers ? [...once, "nested-others", "status"] : once,
    );
    const kept = JSON.parse(readFileSync(join(folder, "failed.json"), "utf8"));
    assert.match(kept.reason, /^it was stopped with 0\.0 GB of memory left/);
  }
  rmSync(base, { recursive: true, force: true });
});

test("a worker that crashes ends its job; the next job starts a new worker and equals cold", async () => {
  const { base, root, write } = tree({ ...synFiles, "crash.syn": "boom" });
  const registry = languageRegistry([synthetic]);
  const { jobs } = jobsFor(root, "crash-module");
  try {
    const crashed = await run(jobs);
    assert.equal(crashed.state, "error");
    assert.match(String(crashed.error), /ended \(code 9\)/);
    // So does one whose analysis waits for what nothing can settle.
    const dry = await run(jobsFor(root, "await-deaf").jobs);
    assert.equal(dry.state, "error");
    assert.match(String(dry.error), /with work still open/);
    rmSync(join(root, "crash.syn"));
    write("0.syn", "edited source 0");
    const next = await run(jobs);
    assert.equal(next.state, "complete");
    assert.deepEqual(await differencesFromCold(base, root, registry), []);
    // The worker answers, then collects and reports its memory: a job
    // started meanwhile is sent once it has reported. One cancelled while
    // it waits finishes cancelled and is never sent; a worker that ends
    // before its report hands the waiting job to a new worker; a worker
    // whose report exceeds the bound is retired then.
    const resting = jobsFor(root, "pause-memory");
    const answered = graphJobs.start(resting.jobs, { command: "index" });
    await answered.done;
    await resting.stopped();
    assert.equal(answered.state, "complete");
    assert.equal(answered.memory, undefined);
    const unsent = graphJobs.start(resting.jobs, { command: "index" });
    const cancelling = graphJobs.cancel(resting.jobs, unsent.id);
    resting.release();
    await cancelling;
    assert.equal(unsent.state, "cancelled");
    await answered.rested;
    assert.ok(answered.memory.liveBytes > 0);
    // The worker the server starts (no stand-in) runs on its set stack, as
    // the thread itself reads its limits.
    const own = tree({ "a.ts": "export const a = 1;\n" });
    const standard = graphJobs.createGraphJobs(own.root);
    try {
      const indexed = graphJobs.start(standard, { command: "index" });
      await indexed.done;
      await indexed.rested;
      assert.equal(indexed.memory.stackSizeMb, 4);
    } finally {
      await graphJobs.close(standard);
      rmSync(own.base, { recursive: true, force: true });
    }
    assert.equal((await run(resting.jobs)).state, "complete");
    assert.equal(resting.jobs.generation, 1);
    await graphJobs.close(resting.jobs);
    const dying = jobsFor(root, "pause-memory");
    const last = graphJobs.start(dying.jobs, { command: "index" });
    await last.done;
    await dying.stopped();
    const handed = graphJobs.start(dying.jobs, { command: "index" });
    // Ended while it waits to report (a thread ends inside Atomics.wait).
    await last.worker.terminate();
    await handed.done;
    await last.rested;
    assert.equal(last.memory, undefined);
    assert.equal(handed.state, "complete");
    assert.notEqual(handed.worker, last.worker);
    // The held job's report is its new worker's, which waits to report.
    let reported = false;
    void handed.rested.then(() => (reported = true));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reported, false);
    dying.release();
    await handed.rested;
    assert.ok(handed.memory.liveBytes > 0);
    await graphJobs.close(dying.jobs);
    // A worker that fails (an error, then its exit) before its report:
    // the held job was never sent, so it is not failed.
    const faulty = jobsFor(root, "pause-memory");
    await graphJobs.start(faulty.jobs, { command: "index" }).done;
    await faulty.stopped();
    const kept = graphJobs.start(faulty.jobs, { command: "index" });
    Atomics.store(faulty.gate, 2, 1);
    faulty.release();
    await kept.done;
    assert.equal(kept.state, "complete");
    await graphJobs.close(faulty.jobs);
    // A held job whose next worker cannot start fails with why: its done
    // and rested settle. Started now, such a job is not taken: `start`
    // throws, and the next job runs once a worker can start.
    const unstartable = jobsFor(root, "pause-memory");
    await graphJobs.start(unstartable.jobs, { command: "index" }).done;
    await unstartable.stopped();
    const stranded = graphJobs.start(unstartable.jobs, { command: "index" });
    const launch = unstartable.jobs.launch;
    unstartable.jobs.launch = () => {
      throw Error("no worker can start");
    };
    await stranded.worker.terminate();
    await stranded.done;
    await stranded.rested;
    assert.equal(stranded.state, "error");
    assert.match(String(stranded.error), /no worker can start/);
    assert.throws(
      () => graphJobs.start(unstartable.jobs, { command: "index" }),
      /no worker can start/,
    );
    unstartable.jobs.launch = launch;
    unstartable.release();
    assert.equal((await run(unstartable.jobs)).state, "complete");
    await graphJobs.close(unstartable.jobs);
    // A worker ended for idleness while it waits to report, then closed
    // before it exits: the dropped job's report settles (with none).
    let idleClock = 0;
    const idle = jobsFor(root, "pause-memory", {
      idleMs: 600_000,
      clock: () => idleClock,
    });
    const paused = graphJobs.start(idle.jobs, { command: "index" });
    await paused.done;
    await idle.stopped();
    idleClock += 600_000;
    assert.equal(graphJobs.releaseIfIdle(idle.jobs), true);
    await graphJobs.close(idle.jobs);
    await paused.rested;
    assert.equal(paused.memory, undefined);
    // The server can hear a worker's error before the answer it posted
    // first (a stand-in worker, in that order): the answer stands.
    const early = graphJobs.createGraphJobs(root, {
      launch: () => {
        const fake = Object.assign(new EventEmitter(), {
          stdout: null,
          stderr: null,
          terminate: async () => 0,
          postMessage(message) {
            if (message.kind !== "request") return;
            setImmediate(() => {
              fake.emit("error", Error("a fault after its answer"));
              fake.emit("message", {
                kind: "result",
                id: message.id,
                memoryFollows: true,
              });
              fake.emit("exit", 1);
            });
          },
        });
        return fake;
      },
    });
    const answeredFirst = await run(early);
    assert.equal(answeredFirst.state, "complete");
    await answeredFirst.rested;
    await graphJobs.close(early);
    const retiring = jobsFor(root, "pause-memory", { restingBytes: 1 });
    retiring.release();
    const over = await run(retiring.jobs);
    await over.rested;
    assert.equal(over.workerEnded, true);
    assert.equal((await run(retiring.jobs)).state, "complete");
    assert.equal(retiring.jobs.generation, 2);
    await graphJobs.close(retiring.jobs);
    // A job that asks for it ends its worker once it has reported, however
    // little the worker keeps (auto-sync's sync of a tree with nothing to read).
    const ending = jobsFor(root, "pause-memory");
    ending.release();
    const ended = graphJobs.start(
      ending.jobs,
      { command: "index" },
      undefined,
      true,
    );
    await ended.done;
    await ended.rested;
    assert.equal(ended.workerEnded, true);
    assert.equal((await run(ending.jobs)).state, "complete");
    assert.equal(ending.jobs.generation, 2);
    await graphJobs.close(ending.jobs);
    // A worker run as a separate process that cannot start ends its job,
    // and its jobs close.
    const unstarted = graphJobs.createGraphJobs(root, {
      separateProcess: true,
      processExecPath: join(base, "no-node"),
    });
    assert.equal((await run(unstarted)).state, "error");
    await graphJobs.close(unstarted);
    // One waiting on the store's write lock is ended by close: SIGTERM,
    // then SIGKILL when the grace (here none) ends.
    const now = {
      schedule: (callback) => setImmediate(callback),
      cancel: (handle) => clearImmediate(handle),
    };
    const held = graphJobs.createGraphJobs(root, {
      separateProcess: true,
      cancelClock: now,
      graceMs: 0,
    });
    const lock = new DatabaseSync(`${graphAt(root)}-turnstile`);
    lock.exec("BEGIN IMMEDIATE");
    try {
      write("1.syn", "edited source 1");
      const waiting = graphJobs.start(held, { command: "index" });
      // It opens the turnstile and takes it in one synchronous step: once
      // it holds the file open it waits there, where no signal handler runs
      // (Linux: /proc).
      if (process.platform === "linux") {
        const turnstile = realpathSync(`${graphAt(root)}-turnstile`);
        const read = (path) => {
          try {
            return readFileSync(path, "utf8");
          } catch {
            return "";
          }
        };
        const waitsOnLock = () =>
          readdirSync("/proc")
            .filter((pid) => /^\d+$/.test(pid))
            .some((pid) => {
              const stat = read(`/proc/${pid}/stat`).split(") ")[1] ?? "";
              if (stat.split(" ")[1] !== String(process.pid)) return false;
              if (!read(`/proc/${pid}/cmdline`).includes("graph-sync-process"))
                return false;
              try {
                return readdirSync(`/proc/${pid}/fd`).some((fd) => {
                  try {
                    return readlinkSync(`/proc/${pid}/fd/${fd}`) === turnstile;
                  } catch {
                    return false;
                  }
                });
              } catch {
                return false;
              }
            });
        await until(waitsOnLock);
      } else await new Promise((resolve) => waiting.listeners.add(resolve));
      await graphJobs.close(held);
      assert.equal(waiting.exited, true);
    } finally {
      lock.exec("ROLLBACK");
      lock.close();
    }
  } finally {
    await graphJobs.close(jobs);
    rmSync(base, { recursive: true, force: true });
  }
});

/** Production graph tools over an in-memory transport, with deadlines the test fires. */
async function inlineFixture(run) {
  const root = mkdtempSync(join(tmpdir(), "pym-inline-"));
  const jobs = graphJobs.createGraphJobs(root, {
    launch: (control) =>
      new Worker(
        new URL("./fixtures/mcp-graph/controlled-worker.mjs", import.meta.url),
        { workerData: { control } },
      ),
  });
  const deadlines = [];
  let announce;
  const created = () => new Promise((resolve) => (announce = resolve));
  const deadline = () => {
    let fire;
    const value = {
      cleanup: Promise.resolve(),
      expired: new Promise((resolve) => (fire = resolve)),
      clear() {},
      fire: () => fire(),
    };
    deadlines.push(value);
    announce?.();
    return value;
  };
  const server = new McpServer({ name: "controlled-graph", version: "1" });
  registerGraphTools(server, { graph: jobs }, { deadline });
  const client = new Client({ name: "controlled-agent", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  const ready = async () => {
    const job = graphJobs.get(jobs, graphJobs.activeId(jobs));
    if (!job.progress)
      await new Promise((resolve) => {
        const listener = () => {
          if (!job.progress) return;
          job.listeners.delete(listener);
          resolve();
        };
        job.listeners.add(listener);
      });
    return job;
  };
  try {
    await server.connect(left);
    await client.connect(right);
    await run({ client, created, ready, deadlines });
  } finally {
    await client.close();
    await graphJobs.close(jobs);
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

test("an inline graph answer is the first result page; a slow one returns a handle whose later result is the same", async () =>
  inlineFixture(async ({ client, created, ready, deadlines }) => {
    const call = (name, args) => client.callTool({ name, arguments: args });
    const search = { action: "search", query: "Ready" };
    let waiting = created();
    let response = call("code_graph", search);
    await waiting;
    let job = await ready();
    job.worker.postMessage("complete");
    const inline = await response;
    assert.equal(inline.structuredContent.state, "complete");
    assert.equal(inline.structuredContent.items[0].name, "Ready");
    assert.deepEqual(inline, await call("graph_result", { jobId: job.id }));
    assert.ok(Buffer.byteLength(JSON.stringify(inline)) <= 65536);

    waiting = created();
    response = call("code_graph", search);
    await waiting;
    job = await ready();
    deadlines.at(-1).fire();
    const pending = (await response).structuredContent;
    assert.equal(pending.state, "running");
    assert.equal(pending.progress.phase, "controlled-ready");
    // What the run said before stays beside its progress.
    assert.deepEqual(pending.notices, ["little memory"]);
    assert.match(pending.next, /graph_result/);
    // graph_result's wait is bounded too: a job still running then says so.
    waiting = created();
    const polled = call("graph_result", { jobId: job.id, wait: true });
    await waiting;
    deadlines.at(-1).fire();
    const still = (await polled).structuredContent;
    assert.equal(still.state, "running");
    assert.match(still.next, /call graph_result again/);
    job.worker.postMessage("complete");
    const result = await call("graph_result", { jobId: job.id, wait: true });
    assert.equal(result.structuredContent.items[0].name, "Ready");
  }));
