// SPDX-License-Identifier: MIT
// C-6: graph writes on a local disk use a write-ahead log. Readers are never
// locked out by a writer, a second writer waits as before, a store at rest
// keeps the rollback-journal format, and an index cut short at any point
// (process kill, or power loss: only synced data survives) reports
// incomplete and the next run repairs it to exactly a clean index.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  truncate,
  stat,
  chmod,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { executeGraph } from "../dist/graph/commands.js";
import { languageRegistry } from "../dist/graph/registry.js";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { openDatabase, writeAheadLogSafe } from "../dist/storage/local.js";
import { fixtureFiles, fixtureModule } from "./graph-kill-fixture.ts";
import * as graphStore from "../dist/graph/store.js";
import { chooseJournal } from "../dist/graph/store-connection.js";
import { storeRows } from "../scripts/reindex/dump.ts";

const child = new URL("graph-kill-child.mjs", import.meta.url).pathname;
const wal = writeAheadLogSafe(tmpdir());
const graphPath = (root) =>
  join(root, ".pymtheg/rebuildable/code-graph.sqlite");
const run = (root, command = "status") =>
  executeGraph(
    { command, root },
    { registry: languageRegistry([fixtureModule()]) },
  );

async function project(files = fixtureFiles()) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-c6-"));
  for (const [path, text] of Object.entries(files))
    await writeFile(join(root, path), text);
  return root;
}
/** Reads a project's store. */
function reading(root, read) {
  const store = openSqliteGraphStore(graphPath(root), undefined, {
    readOnly: true,
  });
  try {
    return read(store);
  } finally {
    graphStore.close(store);
  }
}
/** Everything the graph holds, and its completion. */
const rows = (root) => ({
  ...storeRows(graphPath(root)),
  completion: reading(root, graphStore.graphCommandState),
});
const projectId = (root) => reading(root, (store) => store.projectId);
/** A clean index of the same files under the same project identity. */
async function cleanRows(files, id) {
  const root = await project(files);
  try {
    await mkdir(join(root, ".pymtheg/rebuildable"), { recursive: true });
    graphStore.close(openSqliteGraphStore(graphPath(root), id));
    const response = await run(root, "index");
    assert.equal(response.sync.complete, true);
    return rows(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
/**
 * Leave the file in write-ahead-log mode with an empty log, as a run cut short
 * after its last checkpoint does, and return its bytes. The next run then
 * writes nothing to the database file before its first checkpoint.
 */
async function walAtRest(root) {
  const db = new DatabaseSync(graphPath(root));
  assert.equal(db.prepare("PRAGMA journal_mode=WAL").get().journal_mode, "wal");
  db.close();
  return readFile(graphPath(root));
}
function killAt(root, point) {
  const process_ = spawn(process.execPath, [child, root, point], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  const open = new Promise((resolve) =>
    process_.stdout.on("data", (d) => {
      out += d;
      resolve();
    }),
  );
  const ended = new Promise((resolve) =>
    // "close", not "exit": the output is whole only once the pipe closes.
    process_.on("close", (code, signal) => resolve({ code, signal, out })),
  );
  return Object.assign(ended, { open: Promise.race([open, ended]) });
}

for (const point of ["open", "file", "resolved", "complete"])
  test(`an index killed at "${point}" is repaired by the next run to exactly a clean index`, async () => {
    const files = fixtureFiles();
    const root = await project(files);
    try {
      const killed = await killAt(root, point);
      assert.equal(killed.signal, "SIGKILL", killed.out);
      const status = await run(root);
      // Only a run that committed its completion record is trusted.
      assert.equal(status.sync.complete, point === "complete");
      const repaired = await run(root, "index");
      assert.equal(repaired.sync.complete, true);
      assert.equal(repaired.exitCode, 0);
      assert.deepEqual(rows(root), await cleanRows(files, projectId(root)));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

test(
  "power loss: a cold index loses its unsynced log tail mid-frame, reports incomplete and is repaired",
  {
    skip: !wal && "no write-ahead log here (filesystem or SQLite version)",
  },
  async () => {
    const files = fixtureFiles();
    const root = await project(files);
    try {
      await mkdir(join(root, ".pymtheg/rebuildable"), { recursive: true });
      graphStore.close(openSqliteGraphStore(graphPath(root)));
      const before = await walAtRest(root);
      assert.equal((await killAt(root, "resolved")).signal, "SIGKILL");
      // Nothing of this run reached the database file: every commit is still
      // in the unsynced log, so any cut of the log is a state power loss can leave.
      assert.deepEqual(await readFile(graphPath(root)), before);
      const log = graphPath(root) + "-wal";
      const size = (await stat(log)).size;
      assert.ok(size > 32 + 4096 * 3);
      await truncate(log, Math.floor(size / 2) + 7);
      await rm(graphPath(root) + "-shm", { force: true });
      assert.equal((await run(root)).sync.complete, false);
      const repaired = await run(root, "index");
      assert.equal(repaired.sync.complete, true);
      assert.deepEqual(rows(root), await cleanRows(files, projectId(root)));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "power loss: an edit's re-index that loses its whole log returns to the previous complete index, which is reported stale and repaired",
  {
    skip: !wal && "no write-ahead log here (filesystem or SQLite version)",
  },
  async () => {
    const files = fixtureFiles();
    const root = await project(files);
    try {
      assert.equal((await run(root, "index")).sync.complete, true);
      const previous = rows(root);
      files["f0.x"] += "def h\ncall g1\n";
      await writeFile(join(root, "f0.x"), files["f0.x"]);
      const before = await walAtRest(root);
      assert.equal((await killAt(root, "resolved")).signal, "SIGKILL");
      assert.deepEqual(await readFile(graphPath(root)), before);
      await rm(graphPath(root) + "-wal");
      await rm(graphPath(root) + "-shm", { force: true });
      assert.deepEqual(rows(root), previous);
      const status = await run(root);
      assert.equal(status.sync.complete, false);
      assert.deepEqual(
        status.staleFiles.map((file) => file.path),
        ["f0.x"],
      );
      assert.equal((await run(root, "index")).sync.complete, true);
      assert.deepEqual(rows(root), await cleanRows(files, projectId(root)));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("while a writer holds the write lock, readers keep reading and a second index waits, then succeeds", async () => {
  const root = await project();
  try {
    assert.equal((await run(root, "index")).sync.complete, true);
    const store = openSqliteGraphStore(graphPath(root));
    try {
      chooseJournal(store);
      const holder = spawn(
        process.execPath,
        [
          "-e",
          `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("BEGIN EXCLUSIVE");process.stdout.write("ready\\n");process.stdin.once("data",()=>{d.exec("COMMIT");d.close();process.exit(0)});`,
          graphPath(root),
        ],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      await new Promise((done) => holder.stdout.once("data", done));
      if (wal) {
        // With a rollback journal this lock shuts readers out (main's behaviour).
        const read = await run(root);
        assert.equal(read.sync.complete, true);
        assert.equal(read.counts.symbols, 12);
      }
      await writeFile(join(root, "f0.x"), "def f0\ncall g1\n");
      const writer = killAt(root, "none");
      // Readiness: the second writer has the locked database open.
      await writer.open;
      holder.stdin.write("go\n");
      const result = await writer;
      assert.equal(result.code, 0, result.out);
      assert.equal(result.out, "open\nnot killed\n");
    } finally {
      graphStore.close(store);
    }
    const status = await run(root);
    assert.equal(status.sync.complete, true);
    assert.equal(status.counts.symbols, 11);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a completed index is readable from a storage directory the reader cannot write", async () => {
  // macOS: no connection that can make a checkpoint makes one with a plain
  // sync, and a store kept in step with a cloud drive has no log.
  if (process.platform === "darwin") {
    const home = await mkdtemp(join(tmpdir(), "pymtheg-home-"));
    const { HOME } = process.env;
    try {
      const at = async (name) => {
        const path = join(home, "Library", name);
        await mkdir(path, { recursive: true });
        return path;
      };
      process.env.HOME = home;
      assert.equal(
        writeAheadLogSafe(await at("Mobile Documents/notes")),
        false,
      );
      assert.equal(writeAheadLogSafe(await at("CloudStorage/drive")), false);
      const own = await at("Mobile");
      assert.equal(writeAheadLogSafe(own), wal);
      const db = openDatabase(join(own, "a.sqlite"));
      const set = db.prepare("PRAGMA checkpoint_fullfsync").get();
      db.close();
      assert.equal(set.checkpoint_fullfsync, 1);
    } finally {
      process.env.HOME = HOME;
      await rm(home, { recursive: true, force: true });
    }
  }
  const root = await project();
  const directory = join(root, ".pymtheg/rebuildable");
  try {
    assert.equal((await run(root, "index")).sync.complete, true);
    await chmod(directory, 0o555);
    const status = await executeGraph(
      { command: "symbol", args: ["f1"], root, noSync: true },
      { registry: languageRegistry([fixtureModule()]) },
    );
    assert.equal(status.sync.complete, true);
    assert.equal(status.data.symbol.name, "f1");
  } finally {
    await chmod(directory, 0o755);
    await rm(root, { recursive: true, force: true });
  }
});
