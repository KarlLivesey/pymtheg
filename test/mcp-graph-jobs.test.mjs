// SPDX-License-Identifier: MIT
// MCP graph jobs: an inline answer is the first result page, a slow job
// hands back a progress handle, and a cancelled or crashed job leaves a store
// the next index repairs to what a cold index gives.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { Worker } from "node:worker_threads";
import { executeGraph } from "../dist/graph/commands.js";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { registerGraphTools } from "../dist/mcp/graph.js";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";
import { module as synthetic } from "./fixtures/graph-core/synthetic.mjs";
import { SAFETY_BOUND_MS } from "./owned-processes.mjs";
import * as graphStore from "../dist/graph/store.js";
import * as graphJobs from "../dist/mcp/graph-jobs.js";

const worker = new URL(
  "./fixtures/mcp-graph/session-worker.mjs",
  import.meta.url,
);
const graphAt = (root) => join(root, ".pymtheg/rebuildable/graph.sqlite");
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
// C-50 review: a test whose awaited event never comes fails instead of
// hanging the run. The bound runs from the test's last step (a worker
// started, a job finished): past it every worker the test's jobs started is
// terminated and its gates are opened, so each of its waits ends. Whatever
// the test found, its workers are terminated when it ends. The bound
// decides nothing when a test passes.
let current;
beforeEach(() => {
  let timer;
  const mine = (current = {
    workers: [],
    gates: [],
    expired: false,
    step() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        mine.expired = true;
        for (const gate of mine.gates)
          for (let i = 0; i < gate.length; i++) {
            Atomics.store(gate, i, 1);
            Atomics.notify(gate, i);
          }
        for (const started of mine.workers) void started.terminate();
      }, SAFETY_BOUND_MS);
    },
    end: () => clearTimeout(timer),
  });
  mine.step();
});
afterEach(async () => {
  const mine = current;
  mine.end();
  await Promise.all(mine.workers.map((started) => started.terminate()));
  assert.equal(
    mine.expired,
    false,
    "Safety budget exhausted; evidence unresolved",
  );
});

/** Jobs whose workers run `mode`, with a gate the test holds. */
function jobsFor(root, mode, options = {}) {
  const gate = new Int32Array(new SharedArrayBuffer(16));
  const mine = current;
  mine.gates.push(gate);
  const jobs = graphJobs.createGraphJobs(root, {
    launch: (control) => {
      const started = new Worker(worker, {
        workerData: { control, gate: gate.buffer, mode, root },
        stdout: true,
        stderr: true,
      });
      mine.workers.push(started);
      mine.step();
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
  current.step();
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

test("a cancel inside a module call ends the worker; the next job repairs the store", async () => {
  const { base, root } = tree(synFiles);
  const registry = new LanguageRegistry([synthetic]);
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
  // The store the terminated worker left is repaired by the next index.
  const repaired = await executeGraph({ command: "index", root }, { registry });
  assert.equal(repaired.sync.complete, true);
  assert.deepEqual(await differencesFromCold(base, root, registry), []);
  rmSync(base, { recursive: true, force: true });
});

test("a worker that crashes ends its job; the next job starts a new worker and equals cold", async () => {
  const { base, root, write } = tree({ ...synFiles, "crash.syn": "boom" });
  const registry = new LanguageRegistry([synthetic]);
  const { jobs } = jobsFor(root, "crash-module");
  try {
    const crashed = await run(jobs);
    assert.equal(crashed.state, "error");
    assert.match(String(crashed.error), /exited/);
    rmSync(join(root, "crash.syn"));
    write("0.syn", "edited source 0");
    const next = await run(jobs);
    assert.equal(next.state, "complete");
    assert.deepEqual(await differencesFromCold(base, root, registry), []);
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
    assert.match(pending.next, /graph_result/);
    job.worker.postMessage("complete");
    const result = await call("graph_result", { jobId: job.id, wait: true });
    assert.equal(result.structuredContent.items[0].name, "Ready");
  }));
