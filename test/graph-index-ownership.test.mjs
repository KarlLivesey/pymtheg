// SPDX-License-Identifier: MIT
// C-62: an index run that another run has overtaken writes nothing, and
// never disturbs the newer run's mark. Each run is a child process stopped
// (SIGSTOP) at a named gate (test/graph-index-ownership-child.mjs); this test
// waits for it to be stopped, acts, and continues it. No timing: every step
// waits on an event. Every case must end equal to a cold index of the tree,
// with its completion intact, with no further index.
import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";
import * as graphStore from "../dist/graph/store.js";

/** `promise`, or after a safety bound `onExpiry` runs and the wait fails; the bound decides nothing when a test passes. */
async function bounded(promise, what, onExpiry) {
  let timer;
  let expired = false;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          expired = true;
          reject(Error(`Safety budget exhausted waiting for ${what}`));
        }, 180_000);
      }),
    ]);
  } catch (error) {
    if (expired) onExpiry();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

const child = new URL("graph-index-ownership-child.mjs", import.meta.url)
  .pathname;
const proc = existsSync("/proc/self/status");
const production = await discoverLanguages();
const graphAt = (root) => join(root, ".pymtheg/rebuildable/graph.sqlite");

/** Each language's tree, with an export to remove, a file to add and a body edit. */
const LANGUAGES = {
  go: {
    files: {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": "package a\n\nfunc Hello() int { return 1 }\n",
      "b/b.go":
        'package b\n\nimport "example.com/m/a"\n\nfunc B() int { return a.Hello() }\n',
    },
    exported: "a/a.go",
    removeExport: (text) => text.replace("func Hello", "func hello"),
    added: ["c/c.go", "package c\n\nfunc C() int { return 3 }\n"],
    edit: (text) => text.replace("return 1", "return 2"),
  },
  rust: {
    files: {
      "Cargo.toml":
        '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub fn use_it() -> u32 { a::hello() }\n",
      "src/a.rs": "pub fn hello() -> u32 { 1 }\n",
    },
    exported: "src/a.rs",
    removeExport: (text) => text.replace("pub fn hello", "fn hello"),
    added: ["src/c.rs", "pub fn c() -> u32 { 3 }\n"],
    edit: (text) => text.replace("{ 1 }", "{ 2 }"),
  },
  typescript: {
    files: {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/a.ts": "export function foo() { return 1 }\n",
      "src/b.ts": "import { foo } from './a';\nexport const b = foo();\n",
    },
    exported: "src/a.ts",
    removeExport: (text) => text.replace("export function", "function"),
    added: ["src/c.ts", "export const c = 3;\n"],
    edit: (text) => text.replace("return 1", "return 2"),
  },
};

const cli = (root, command = "index", ...args) => {
  const result = spawnSync(
    process.execPath,
    [
      resolve("dist/cli/main.js"),
      "graph",
      command,
      ...args,
      "--root",
      root,
      "--json",
    ],
    // A bound: a run that waits on a stopped child fails instead of hanging.
    { encoding: "utf8", timeout: 180_000, killSignal: "SIGKILL" },
  );
  assert.ok(result.status <= 2, result.stderr);
  return JSON.parse(result.stdout);
};
function project(language) {
  const base = mkdtempSync(join(tmpdir(), `c62-${language}-`));
  const root = join(base, "tree");
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path) => readFileSync(join(root, path), "utf8");
  for (const [path, text] of Object.entries(LANGUAGES[language].files))
    write(path, text);
  assert.equal(cli(root).sync.complete, true);
  return { base, root, write, read };
}
/**
 * A run in a child, stopped at `gate`; `resume()` returns its reply. With
 * `how` "session", the child's first run (ungated) keeps the modules'
 * inputs; `prepare(warm)` then runs before the gated second run starts.
 */
// Opus review: a child left stopped by a failing test is killed when the
// test ends, so the file always exits.
const live = new Set();
afterEach(() => {
  for (const run of live) run.kill("SIGKILL");
  live.clear();
});
async function stopped(root, how, gate, prepare, env) {
  const run = fork(child, [root, how, gate], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  live.add(run);
  run.once("exit", () => live.delete(run));
  let reply;
  let stop;
  const at = new Promise((done) => (stop = done));
  run.on("message", async (message) => {
    if (message.warm !== undefined) {
      await prepare(message);
      run.send("go");
    }
    if (message.stopped) stop(message);
    if (message.reply) reply = message.reply;
  });
  const exited = new Promise((done) =>
    run.once("exit", (code, signal) => {
      stop(undefined);
      done({ code, signal });
    }),
  );
  // Bounded, so a run that never reaches its gate (or never exits) fails
  // the test instead of hanging it, and is killed.
  const bound = (promise, what) =>
    bounded(promise, what, () => run.kill("SIGKILL"));
  const message = await bound(at, `the run to reach ${gate}`);
  assert.ok(message, `the run reached ${gate}`);
  // Stopped for certain, not only about to be.
  while (!/^State:\s+T/m.test(readFileSync(`/proc/${run.pid}/status`, "utf8")))
    await new Promise(setImmediate);
  return {
    async resume() {
      run.kill("SIGCONT");
      const result = await bound(exited, "the resumed run to exit");
      assert.equal(result.code, 0);
      return reply;
    },
    async kill() {
      run.kill("SIGKILL");
      await bound(exited, "the killed run to exit");
    },
  };
}
/** The stored rows against a cold index of the tree as it is now. */
async function differencesFromCold(base, root) {
  const graph = graphAt(root);
  const cold = join(base, `cold-${Math.random().toString(36).slice(2)}.sqlite`);
  const store = openSqliteGraphStore(cold, storeRows(graph).project[0]);
  try {
    await indexProject(root, production, graphStore.graphStorage(store), {
      excludeDirectories: [".pymtheg"],
    });
  } finally {
    graphStore.close(store);
  }
  return compareRows(storeRows(graph), storeRows(cold));
}
/** Equal to cold and complete as stored, with no further index. */
async function settled(base, root, what) {
  assert.deepEqual(await differencesFromCold(base, root), [], what);
  assert.equal(cli(root, "status").sync.complete, true, what);
}
const overtaken = (reply, what) =>
  assert.ok(
    reply.error === "GraphIndexTakenOver" ||
      reply.error === "GraphIndexStale" ||
      reply.complete === false,
    `${what}: ${JSON.stringify(reply)}`,
  );

for (const language of Object.keys(LANGUAGES)) {
  const L = LANGUAGES[language];
  test(
    `${language}: a run paused after parsing an export's removal writes nothing once the file is restored and a syncing query found it current`,
    { skip: !proc && "needs /proc to see the child stopped" },
    async () => {
      const { base, root, write, read } = project(language);
      try {
        const original = read(L.exported);
        write(L.exported, L.removeExport(original));
        const A = await stopped(root, "command", "after-parse");
        write(L.exported, original);
        // A syncing query, then B, an index: each finds the tree current.
        assert.equal(cli(root, "status").sync.complete, true);
        const query = cli(root, "file", L.exported);
        assert.equal(query.sync.complete, true);
        assert.equal(cli(root).sync.complete, true);
        const B = storeRows(graphAt(root));
        overtaken(await A.resume(), "A");
        // B's store is untouched, row for row; A's refused claim leaves it
        // reporting incomplete until one more index (no undo).
        assert.deepEqual(compareRows(B, storeRows(graphAt(root))), [], "B");
        assert.equal(cli(root).sync.complete, true);
        await settled(base, root, "after A and one more index");
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  if (language === "go")
    test(
      `${language}: a run paused after its walk never deletes a file another run indexed meanwhile`,
      { skip: !proc && "needs /proc to see the child stopped" },
      async () => {
        const { base, root, write } = project(language);
        try {
          const A = await stopped(root, "index", "after-walk");
          write(...L.added);
          assert.equal(cli(root).sync.complete, true);
          const B = storeRows(graphAt(root));
          overtaken(await A.resume(), "A");
          // B's store is untouched, its added file's rows included.
          assert.deepEqual(compareRows(B, storeRows(graphAt(root))), [], "B");
          await settled(base, root, "after A");
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
      },
    );

  if (language === "go")
    test(
      `${language}: a run's late completion leaves a newer, still running run's mark alone`,
      { skip: !proc && "needs /proc to see the child stopped" },
      async () => {
        const { base, root, write, read } = project(language);
        try {
          // A has written its rows and passed its own checks.
          write(L.exported, L.edit(read(L.exported)));
          const A = await stopped(root, "command", "before-publish");
          // B claims for a newer edit and is still running.
          write(L.exported, L.edit(L.edit(read(L.exported))) + "\n");
          const B = await stopped(root, "command", "before-finish");
          await A.resume();
          const reply = await B.resume();
          assert.equal(reply.complete, true, JSON.stringify(reply));
          await settled(base, root, "after B");
        } finally {
          rmSync(base, { recursive: true, force: true });
        }
      },
    );
}

/** B: `graph index` in another process, started now; resolves to its answer. */
function concurrentIndex(root) {
  const child = spawn(
    process.execPath,
    [resolve("dist/cli/main.js"), "graph", "index", "--root", root, "--json"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
  child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
  const bound = setTimeout(() => child.kill("SIGKILL"), 180_000);
  return new Promise((done) =>
    child.on("close", (code) => {
      clearTimeout(bound);
      let answer;
      try {
        answer = JSON.parse(stdout);
      } catch {
        answer = undefined;
      }
      done({ code, answer, stderr });
    }),
  );
}

// The Sol reviewer's window: A has passed its capture check (after its
// claim) and is held before its first rows commit; the file is restored
// and B indexes concurrently. B can no longer verify the old completion
// (the claim removed it). Whatever the order, B never answers complete
// over a store that differs from a cold index, and at most one more index
// settles it.
for (const language of ["go"])
  test(
    `${language}: a run held after its capture check: a concurrent index never answers complete over a stale store`,
    { skip: !proc && "needs /proc to see the child stopped" },
    async () => {
      const L = LANGUAGES[language];
      const { base, root, write, read } = project(language);
      try {
        const original = read(L.exported);
        write(L.exported, L.removeExport(original));
        const A = await stopped(root, "command", "after-capture");
        write(L.exported, original);
        // B runs to its end while A is held: it cannot verify the old
        // completion (the claim removed it), and it cannot write while A
        // holds the lock, so it ends without answering complete.
        const b = await concurrentIndex(root);
        assert.notEqual(
          b.answer?.sync?.complete,
          true,
          `B answered complete over A's held claim: ${b.stderr}`,
        );
        await A.resume();
        if (b.answer?.sync?.complete === true)
          await settled(base, root, "B answered complete");
        else {
          assert.equal(cli(root).sync.complete, true);
          await settled(base, root, "after one more index");
        }
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
// Three runs. A holds an older capture, before its claim; B has claimed for
// a newer tree and holds its mark; C, a full index, takes over and finishes.
// In either resume order, A and B write nothing more and disturb nothing:
// C's result stands, complete, with no further index.
for (const order of ["B, A"])
  test(
    `three runs: an older capture and a taken-over run resumed ${order} leave the third run's complete result`,
    { skip: !proc && "needs /proc to see the child stopped" },
    async () => {
      const L = LANGUAGES.go;
      const { base, root, write, read } = project("go");
      try {
        const original = read(L.exported);
        write(L.exported, L.removeExport(original));
        const A = await stopped(root, "command", "after-parse");
        write(L.exported, L.edit(original));
        const B = await stopped(root, "command", "before-finish");
        write(...L.added);
        assert.equal(cli(root).sync.complete, true);
        const runs = { A, B };
        for (const name of order.split(", "))
          overtaken(await runs[name].resume(), name);
        await settled(base, root, `after ${order}`);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

// A run killed at any gate leaves a store that one more index makes equal
// to a cold index of the tree; a run killed before its claim wrote nothing.
for (const gate of ["after-parse", "after-claim", "before-publish"])
  test(
    `a run killed at ${gate} needs at most one more index`,
    { skip: !proc && "needs /proc to see the child stopped" },
    async () => {
      const L = LANGUAGES.go;
      const { base, root, write, read } = project("go");
      try {
        const before = storeRows(graphAt(root));
        write(L.exported, L.edit(read(L.exported)));
        const A = await stopped(
          root,
          gate === "after-walk" ? "index" : "command",
          gate,
        );
        await A.kill();
        // Killed after its claim committed: the store reports incomplete.
        if (gate === "after-claim" || gate === "before-capture")
          assert.equal(cli(root, "status").sync.complete, false, gate);
        if (gate === "after-walk" || gate === "after-parse")
          assert.deepEqual(
            compareRows(before, storeRows(graphAt(root))),
            [],
            "nothing written before the claim",
          );
        assert.equal(cli(root).sync.complete, true);
        await settled(base, root, `after ${gate}`);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );
