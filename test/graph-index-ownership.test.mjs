// SPDX-License-Identifier: MIT
// C-62: an index run that another run has overtaken writes nothing, and
// never disturbs the newer run's mark. Each run is a child process stopped
// (SIGSTOP) at a named gate (test/graph-index-ownership-child.mjs); this test
// waits for it to be stopped, acts, and continues it. No timing: every step
// waits on an event. Every case must end equal to a cold index of the tree,
// with its completion intact, with no further index.
import assert from "node:assert/strict";
import { execFile, fork, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { after, describe, test as nodeTest } from "node:test";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import { requirementsFor } from "../dist/architecture/code-links.js";
import * as graphStore from "../dist/graph/store.js";

const child = new URL("graph-index-ownership-child.mjs", import.meta.url)
  .pathname;
const proc = existsSync("/proc/self/status");
const production = await discoverLanguages();
const graphAt = (root) => join(root, ".pymtheg/rebuildable/code-graph.sqlite");

/** The tree, with an export to remove, a file to add and a body edit. The
 * ownership checks are the indexer's, the same for every language, so one
 * language's tree shows them. */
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
};

const cliArgs = (root, command, args) => [
  resolve("dist/cli/main.js"),
  "graph",
  command,
  ...args,
  "--root",
  root,
  "--json",
];
/** Builds a file's template tree, before its tests run. */
const cliSync = (root, command = "index", ...args) => {
  const result = spawnSync(process.execPath, cliArgs(root, command, args), {
    encoding: "utf8",
  });
  assert.ok(result.status <= 2, result.stderr);
  return JSON.parse(result.stdout);
};
/** A CLI graph command's answer (exit 0, 1 or 2), without blocking the
 * other tests' children. */
const cli = (root, command = "index", ...args) =>
  new Promise((done, fail) =>
    execFile(
      process.execPath,
      cliArgs(root, command, args),
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        if (typeof code === "number" && code <= 2) done(JSON.parse(stdout));
        else fail(Error(stderr || String(error)));
      },
    ),
  );
/**
 * Each language's tree is indexed once per file; each test gets its own
 * copy. The store keeps paths relative to the root, so a copy is current
 * at its new path.
 */
const indexed = new Map();
after(() => {
  for (const tree of indexed.values())
    rmSync(dirname(tree), { recursive: true, force: true });
});
function indexedTree(language) {
  if (!indexed.has(language)) {
    const tree = join(mkdtempSync(join(tmpdir(), `c62-${language}-`)), "tree");
    for (const [path, text] of Object.entries(LANGUAGES[language].files)) {
      mkdirSync(dirname(join(tree, path)), { recursive: true });
      writeFileSync(join(tree, path), text);
    }
    assert.equal(cliSync(tree).sync.complete, true);
    indexed.set(language, tree);
  }
  return indexed.get(language);
}
function project(language) {
  const base = mkdtempSync(join(tmpdir(), `c62-${language}-`));
  const root = join(base, "tree");
  cpSync(indexedTree(language), root, { recursive: true });
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const read = (path) => readFileSync(join(root, path), "utf8");
  return { base, root, write, read };
}
/**
 * A run in a child, stopped at `gate`; `resume()` returns its reply. With
 * `how` "session", the child's first run (ungated) keeps the modules'
 * inputs; `prepare(warm)` then runs before the gated second run starts.
 */
// Opus review: a child left stopped by a failing test is killed when the
// test ends, so the file always exits. Each test keeps its own children, so
// the tests run at once: every step waits on its own children's events.
const live = new AsyncLocalStorage();
const cases = [];
const test = (name, options, fn) =>
  cases.push([
    name,
    options,
    (t) => {
      const children = new Set();
      t.after(() => {
        for (const run of children) run.kill("SIGKILL");
      });
      return live.run(children, () => fn(t));
    },
  ]);
async function stopped(root, how, gate, prepare, env) {
  const run = fork(child, [root, how, gate], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  const children = live.getStore();
  children.add(run);
  run.once("exit", () => children.delete(run));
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
  // "close", not "exit": the child's last message (its reply) is delivered
  // before its channel closes, not necessarily before it exits.
  const exited = new Promise((done) =>
    run.once("close", (code, signal) => {
      stop(undefined);
      done({ code, signal });
    }),
  );
  const message = await at;
  assert.ok(message, `the run reached ${gate}`);
  // Stopped for certain, not only about to be.
  while (!/^State:\s+T/m.test(readFileSync(`/proc/${run.pid}/status`, "utf8")))
    await new Promise(setImmediate);
  return {
    async resume() {
      run.kill("SIGCONT");
      const result = await exited;
      assert.equal(result.code, 0);
      return reply;
    },
    async kill() {
      run.kill("SIGKILL");
      await exited;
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
  assert.equal((await cli(root, "status")).sync.complete, true, what);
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
        assert.equal((await cli(root, "status")).sync.complete, true);
        const query = await cli(root, "file", L.exported);
        assert.equal(query.sync.complete, true);
        assert.equal((await cli(root)).sync.complete, true);
        const B = storeRows(graphAt(root));
        overtaken(await A.resume(), "A");
        // B's store is untouched, row for row; A's refused claim leaves it
        // reporting incomplete until one more index (no undo).
        assert.deepEqual(compareRows(B, storeRows(graphAt(root))), [], "B");
        assert.equal((await cli(root)).sync.complete, true);
        await settled(base, root, "after A and one more index");
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

  test(
    `${language}: a run paused after its walk never deletes a file another run indexed meanwhile`,
    { skip: !proc && "needs /proc to see the child stopped" },
    async () => {
      const { base, root, write } = project(language);
      try {
        const A = await stopped(root, "index", "after-walk");
        write(...L.added);
        assert.equal((await cli(root)).sync.complete, true);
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

test(
  "an index keeps the store: a query answers from a first one's syntax and waits for a later one, a second index waits",
  { skip: !proc && "needs /proc to see the child stopped" },
  async () => {
    const { base, root, write, read } = project("go");
    try {
      const stored = join(root, ".pymtheg/rebuildable");
      rmSync(stored, { recursive: true });
      const A = await stopped(root, "locked", "before-finish");
      const early = await cli(root, "callers", "Hello");
      assert.equal(early.syntaxOnly, true);
      assert.equal(early.data.possibleCallers.length, 1);
      // Which records an edit touches rests on callers that are not there yet.
      const touched = await requirementsFor({
        root,
        symbol: "Hello",
        impact: true,
      });
      assert.equal(touched.impactWithheld, true);
      assert.match(touched.impactNotes.join(), /first index has not finished/);
      // It says that all is there only while that is so.
      const said = async () => {
        const { warnings, data } = await cli(root, "search", "Later");
        assert.deepEqual(data.matches, []);
        return warnings.find(({ code }) => code === "syntax-only").message;
      };
      assert.match(await said(), /source are complete; callers/);
      const [edited, before] = [
        LANGUAGES.go.exported,
        read(LANGUAGES.go.exported),
      ];
      write(edited, `${before}\nfunc Later() {}\n`);
      assert.match(await said(), /complete but for 1 file not read yet or/);
      write(edited, before);
      const waits = cli(root);
      assert.deepEqual(await A.resume(), { complete: true });
      assert.equal((await waits).sync.complete, true);
      assert.equal((await cli(root, "callers", "Hello")).data.links.length, 1);
      // A later one is waited for; without a sync the stored graph answers.
      write(...LANGUAGES.go.added);
      const B = await stopped(root, "locked", "before-finish");
      const fresh = cli(root, "search", "C");
      const stale = await cli(root, "callers", "Hello", "--no-sync");
      assert.equal(stale.sync.complete, false);
      assert.equal(stale.data.links.length, 1);
      assert.deepEqual(await B.resume(), { complete: true });
      assert.equal((await fresh).sync.complete, true);
      assert.ok((await fresh).data.matches.some(({ name }) => name === "C"));
      // One that was killed is not waited for.
      rmSync(stored, { recursive: true });
      await (await stopped(root, "locked", "before-finish")).kill();
      assert.equal((await cli(root, "callers", "Hello")).sync.complete, true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  },
);

/**
 * B: a `graph index` run in another process that waits for the write lock
 * as a graph worker does (no deadline). `waiting` resolves when it first has
 * to wait for another writer; `done` with its exit code and answer.
 */
function waitingRun(root) {
  const run = fork(child, [root, "command", "lock-wait"]);
  let reply;
  const waiting = new Promise((ready) =>
    run.on("message", (message) => {
      if (message.waiting) ready();
      if (message.reply) reply = message.reply;
    }),
  );
  const done = new Promise((finished) =>
    run.once("close", (code) => finished({ code, reply })),
  );
  return { waiting, done };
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
        // B runs while A is held: it cannot verify the old completion (the
        // claim removed it), and its first write waits for the lock A
        // holds. A then finishes, and B writes after it.
        const B = waitingRun(root);
        await B.waiting;
        await A.resume();
        const b = await B.done;
        assert.equal(b.code, 0, JSON.stringify(b.reply));
        if (b.reply?.complete === true)
          await settled(base, root, "B answered complete");
        else {
          assert.equal((await cli(root)).sync.complete, true);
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
        assert.equal((await cli(root)).sync.complete, true);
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
          assert.equal((await cli(root, "status")).sync.complete, false, gate);
        if (gate === "after-walk" || gate === "after-parse")
          assert.deepEqual(
            compareRows(before, storeRows(graphAt(root))),
            [],
            "nothing written before the claim",
          );
        assert.equal((await cli(root)).sync.complete, true);
        await settled(base, root, `after ${gate}`);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
  );

describe("index ownership", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
