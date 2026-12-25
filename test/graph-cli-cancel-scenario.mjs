// SPDX-License-Identifier: MIT
// C-50: one cancellation scenario of the CLI's graph coordinator, run in a
// child process by test/graph-cli-cancel.test.mjs, so a regression that
// leaves a worker or a process running ends with this process (the test
// kills its process group) instead of hanging the test run. It prints one
// JSON line per fact the test checks.
//   node graph-cli-cancel-scenario.mjs <stuck|child|stretch|block|await-child|cleanup> <scratch>
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runGraphInWorker } from "../dist/cli/graph-runner.js";
import { executeGraph } from "../dist/graph/commands.js";
import { languageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import { fixtureFiles, fixtureModule } from "./graph-kill-fixture.ts";
import * as graphStore from "../dist/graph/store.js";

const [scenario, scratch] = process.argv.slice(2);
const say = (fact) => process.stdout.write(JSON.stringify(fact) + "\n");

if (scenario === "ts-children") {
  // A cold TypeScript index whose analysis runs in two worker processes,
  // one of which says its pid and then stays busy, so it cannot see its
  // channel close: the abort ends it through the run's registry of process
  // groups (C-54). The Rust analysis beside it has a worker that never
  // finishes: TypeScript's starts only because the two overlap, and the run
  // answers only once both have ended.
  const ts = join(scratch, "ts");
  for (const [path, text] of Object.entries({
    "a/tsconfig.json": "{}",
    "a/a.ts": "export const a = 1;\n",
    "b/tsconfig.json": "{}",
    "b/b.ts": "export const b = 2;\n",
    "c/lib.rs": "fn helper() {}\npub fn entry() { helper(); }\n",
  })) {
    await mkdir(join(ts, path, ".."), { recursive: true });
    await writeFile(join(ts, path), text);
  }
  const socket = join(scratch, "ts.sock");
  let said, closed;
  const pid = new Promise((resolve) => (said = resolve));
  const gone = new Promise((resolve) => (closed = resolve));
  const server = createServer((connection) => {
    connection.setEncoding("utf8");
    connection.on("data", (text) => said(Number.parseInt(text, 10)));
    connection.on("close", closed);
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  process.env.PYMTHEG_TEST_TS_HANG_GROUP = "b/tsconfig.json";
  process.env.PYMTHEG_TEST_TS_HANG_SOCKET = socket;
  process.env.PYM_TEST_BUSY_RUST_PHASE = "analyze";
  process.env.PYMTHEG_TEST_OVERLAP_HEAPS = "8";
  const controller = new AbortController();
  const run = runGraphInWorker(
    { command: "index", root: ts },
    { signal: controller.signal },
  );
  say({ pid: await pid });
  controller.abort();
  let rejected = "resolved";
  try {
    await run;
  } catch (error) {
    rejected = error.name;
  }
  await gone;
  say({ rejected, childEnded: true });
  server.close();
  process.exit(0);
}
const root = join(scratch, "project");
await mkdir(root, { recursive: true });
for (const [path, text] of Object.entries(fixtureFiles(3)))
  await writeFile(join(root, path), text);

// [0] ready, [1] release, [2] the call that cannot finish was entered.
const flags = new SharedArrayBuffer(12);
const flag = new Int32Array(flags);
const workerData = { flag: flags };
// "cleanup": the folder the module creates and removes only on its abort.
if (scenario === "cleanup") workerData.folder = join(scratch, "run-folder");
let connections = [];
let server;
if (scenario === "child" || scenario === "await-child") {
  // The child and the grandchild each connect and say their pid; the
  // scenario aborts once both have, so the test can always clean up.
  workerData.socket = join(scratch, "child.sock");
  let connected;
  let reported = 0;
  const both = new Promise((resolve) => (connected = resolve));
  server = createServer((connection) => {
    connections.push(new Promise((resolve) => connection.on("close", resolve)));
    connection.setEncoding("utf8");
    connection.on("data", (text) => {
      const pid = Number.parseInt(text, 10);
      if (pid > 0) say({ pid });
      if (pid > 0 && ++reported === 2) connected();
    });
  });
  await new Promise((resolve) => server.listen(workerData.socket, resolve));
  workerData.both = both;
}
if (scenario === "block") {
  // Parsed first (the order is by path): its continuation blocks.
  await writeFile(join(root, "a-block.x"), "def block\n");
  await writeFile(join(root, "z.x"), "def stuck\n");
} else if (scenario === "stretch")
  await writeFile(join(root, "z.x"), "def stretch\n");
else if (scenario === "await-child")
  await writeFile(join(root, "z.x"), "def awaitchild\n");
else await writeFile(join(root, "z.x"), "def stuck\n");

const controller = new AbortController();
const { both, ...data } = workerData;
const index = () =>
  runGraphInWorker(
    { command: "index", root },
    {
      signal: controller.signal,
      workerURL: new URL("./graph-cli-stuck-worker.mjs", import.meta.url),
      workerData: data,
    },
  );
if (scenario === "stuck") {
  // One that waits for what nothing can settle ends, and says so.
  await writeFile(join(root, "z.x"), "def nothing\n");
  say({
    dry: await index().then(
      () => "answered",
      (error) => error.message,
    ),
  });
  await writeFile(join(root, "z.x"), "def stuck\n");
}
const run = index();
// Readiness: the module is where the scenario needs it.
const waited = Atomics.waitAsync(flag, 0, 0);
if (waited.async) await waited.value;
if (both) await both;
controller.abort();
if (scenario === "block") {
  // The abort found the worker outside a module call: it asked for a
  // cooperative cancel. Now let the blocked continuation go on.
  Atomics.store(flag, 1, 1);
  Atomics.notify(flag, 1);
}
let rejected = "resolved";
try {
  await run;
} catch (error) {
  rejected = error.name;
}
say({ rejected, entered: Atomics.load(flag, 2) });
if (scenario === "cleanup") say({ folderLeft: existsSync(workerData.folder) });

if (scenario === "child" || scenario === "await-child") {
  // Both processes end: each connection closes.
  await Promise.all(connections);
  say({ closed: connections.length });
  server.close();
}

if (scenario === "stuck") {
  // The store is left as a killed run leaves it; the next index (without
  // the file that cannot be analysed) repairs it to the rows of a cold one.
  await rm(join(root, "z.x"));
  const registry = () => languageRegistry([fixtureModule()]);
  const after = await executeGraph(
    { command: "index", root },
    { registry: registry() },
  );
  const cold = join(scratch, "cold");
  await mkdir(cold);
  for (const [path, text] of Object.entries(fixtureFiles(3)))
    await writeFile(join(cold, path), text);
  await executeGraph(
    { command: "index", root: cold },
    { registry: registry() },
  );
  say({ status: after.status, same: rows(root) === rows(cold) });
}

/** The stored symbols and links of `at`, independent of ids. */
function rows(at) {
  const store = openSqliteGraphStore(
    join(at, ".pymtheg/rebuildable/code-graph.sqlite"),
  );
  try {
    const symbols = graphStore.findSymbols(store);
    const name = new Map(symbols.map((s) => [s.id, `${s.file}#${s.identity}`]));
    return JSON.stringify({
      symbols: symbols.map((s) => `${s.file}#${s.identity}#${s.kind}`).sort(),
      links: graphStore
        .links(store)
        .map(
          (l) =>
            `${l.file}@${l.range.start}-${l.range.end}:${l.kind}:${l.resolution}:${name.get(l.target) ?? ""}`,
        )
        .sort(),
      files: graphStore
        .files(store)
        .map((f) => `${f.path}:${f.status ?? ""}`)
        .sort(),
    });
  } finally {
    graphStore.close(store);
  }
}
