// SPDX-License-Identifier: MIT
// C-50: one cancellation scenario of the CLI's graph coordinator, run in a
// child process by test/graph-cli-cancel.test.mjs, so a regression that
// leaves a worker or a process running ends with this process (the test
// kills its process group) instead of hanging the test run. It prints one
// JSON line per fact the test checks.
//   node graph-cli-cancel-scenario.mjs <stuck|child|stretch|block|await-child|cleanup> <scratch>
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { existsSync, openSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runGraphInWorker } from "../dist/cli/graph-runner.js";
import { executeGraph } from "../dist/graph/commands.js";
import { languageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import { fixtureFiles, fixtureModule } from "./graph-kill-fixture.ts";
import { until } from "./until.ts";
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
  process.env.PYMTHEG_TEST_OVERLAP_GIB = "64";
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
if (scenario === "compiler") {
  // The native TypeScript compiler as a child process. A stopped one stands
  // for one that computes for ever: only a kill ends it.
  const { inParts, startCompiler } = await import(
    "../dist/graph/languages/typescript/compiler-process.js"
  );
  const { together } = await import(
    "../dist/graph/languages/typescript/together.js"
  );
  /** Once `pid` has ended: a dead child of an ended thread stays listed
   * until this process ends too. */
  const gone = (pid) =>
    until(() => {
      const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)]);
      return /^(?:Z|$)/.test(stdout.toString().trim());
    });
  // On the disk and not handed over: the compiler must not find it.
  await writeFile(join(scratch, "unseen.ts"), "export const unseen = 1;\n");
  const texts = new Map([
    ["/a.ts", 'import { b } from "./b"; export const a = [b].map(String);'],
    [
      "/b.ts",
      `import { unseen } from ${JSON.stringify(join(scratch, "unseen"))}; export const b = [unseen];`,
    ],
    // Nested past what the compiler's stack holds: it crashes.
    ["/deep.ts", "x = " + "[".repeat(1e6)],
  ]);
  const pids = [];
  /** Each file's variables, with their types, as asked of its walk. */
  const types = ({ api, fileSystem, pid }, files) => {
    pids.push(pid);
    const { createdPrograms } = api.createSnapshot({
      fileSystem: fileSystem(texts),
      createPrograms: [
        { rootFiles: files, compilerOptions: { strict: true, target: 99 } },
      ],
    }).operation;
    const program = createdPrograms[0];
    const { checker } = program.getProject();
    const count = { rounds: 0, questions: 0 };
    const found = together(
      api,
      files.map(function* (file) {
        const { statements } = program.getSourceFile(file);
        const { name } = statements.at(-1).declarationList.declarations[0];
        const type = yield* checker.getTypeAtLocation.gen(name);
        return `${file} ${yield* checker.typeToString.gen(type)}`;
      }),
      count,
    );
    return { rounds: count.rounds, types: found.map(({ value }) => value) };
  };
  const { answered, failed } = await inParts([...texts.keys()], types);
  say({
    types: answered.flatMap(({ result }) => result.types).sort(),
    rounds: answered.map(({ result }) => result.rounds),
    failed,
    tooLittleMemory: startCompiler(100) === undefined,
  });
  // Killed from outside (as by a system out of memory): no file's fault.
  say({
    killed: await inParts(["/a.ts", "/b.ts"], (compiler) => {
      process.kill(compiler.pid, "SIGKILL");
      return types(compiler, ["/a.ts"]);
    }).catch((error) => `${error.name} ${error.cancelled}`),
  });

  // An answer that cannot be read is told apart from an end.
  const noise = join(scratch, "noise");
  await writeFile(noise, "not a message");
  const { compilerTransport } = await import(
    "../dist/graph/languages/typescript/compiler-transport.js"
  );
  const garbled = compilerTransport(
    { read: openSync(noise, "r"), write: openSync("/dev/null", "w") },
    (unreadable) => Error(`unreadable ${unreadable}`),
    () => {},
  );
  try {
    garbled.requestSync("echo", "");
  } catch (error) {
    say({ garbled: error.message });
  }

  // The links a project gets from the native compiler's names: each as
  // 5.9's checker gives it, or withheld where it rests on a type.
  const names = join(scratch, "names");
  await mkdir(names);
  for (const [path, text] of Object.entries({
    "tsconfig.json": '{"compilerOptions":{"strict":true}}',
    "b.ts":
      "export const b = (n: number) => n;\nexport class C { run() { return 1; } }\n",
    "a.ts":
      'import { b, C } from "./b";\nexport type T = C;\nconst { run } = new C();\nexport const one = () => b(1) + new C().run() + run();\nsetTimeout(b);\n',
  }))
    await writeFile(join(names, path), text);
  const { status, stdout } = spawnSync(
    process.execPath,
    ["scripts/reindex/compilers.ts", names],
    { encoding: "utf8" },
  );
  say({ compared: status, table: stdout });

  // Our own process killed from outside while the compiler answers.
  const parent = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { startCompiler } = await import(${JSON.stringify(new URL("../dist/graph/languages/typescript/compiler-process.js", import.meta.url).href)});
const { api, pid } = startCompiler();
process.kill(pid, "SIGSTOP");
(await import("node:fs")).writeSync(1, JSON.stringify({ pid }));
api.getDefaultFormatCodeSettings();`,
      scratch,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [first] = await once(parent.stdout, "data");
  const orphan = JSON.parse(first).pid;
  parent.kill("SIGKILL");
  say({ orphanEnded: await gone(orphan) });

  // A cancel while a graph worker waits for an answer.
  const project = join(scratch, "project");
  await mkdir(project);
  await writeFile(join(project, "z.x"), "def compiler\n");
  const flags = new SharedArrayBuffer(12);
  const flag = new Int32Array(flags);
  const controller = new AbortController();
  const run = runGraphInWorker(
    { command: "index", root: project },
    {
      signal: controller.signal,
      workerURL: new URL("./graph-cli-stuck-worker.mjs", import.meta.url),
      workerData: { flag: flags },
    },
  );
  await Atomics.waitAsync(flag, 0, 0).value;
  controller.abort();
  const rejected = await run.catch((error) => error.name);
  pids.push(Atomics.load(flag, 2));
  const ended = await Promise.all(pids.map(gone));
  say({ rejected, allEnded: ended.every(Boolean) });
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
const run = runGraphInWorker(
  { command: "index", root },
  {
    signal: controller.signal,
    workerURL: new URL("./graph-cli-stuck-worker.mjs", import.meta.url),
    workerData: data,
  },
);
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
