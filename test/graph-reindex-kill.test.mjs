// SPDX-License-Identifier: MIT
// C-22: a re-index killed at a write boundary — after a committed store
// write — is repaired by ONE normal re-index to exactly a cold index
// of the same tree, and the killed store never reports itself complete.
// Before C-22, a TypeScript re-index killed during its analysis writes left
// files that matched their source hashes but carried stale analysis, and the
// next run reused them for ever. The technique is C-6's: a child process
// that kills itself (test/graph-reindex-kill-child.mjs).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import { rollupRows } from "../dist/graph/store-dump.js";
import { currentRollup } from "../dist/graph/store-folders.js";
import { endIndexes, firstRunIndexes } from "../dist/graph/store-link-ends.js";
import { deferredObjects } from "../dist/graph/store-schema.js";
import * as graphStore from "../dist/graph/store.js";

const child = new URL("graph-reindex-kill-child.mjs", import.meta.url).pathname;
const registry = await discoverLanguages();
const graph = (root) => join(root, ".pymtheg/rebuildable/graph.sqlite");
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
const killAt = (root, n, ...batchRows) =>
  new Promise((resolve) => {
    const args = [child, root, n, ...batchRows].map(String);
    const process_ = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let out = "";
    process_.stdout.on("data", (data) => (out += data));
    // "close", not "exit": the output is whole only once the pipe closes.
    process_.on("close", (code, signal) => resolve({ code, signal, out }));
  });

/** A store's tables, indexes and triggers, with their SQL. */
function schemaObjects(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name")
      .all();
  } finally {
    db.close();
  }
}

/** Reads a store. */
function reading(path, read) {
  const store = openSqliteGraphStore(path, undefined, { readOnly: true });
  try {
    return read(store);
  } finally {
    graphStore.close(store);
  }
}
const totals = (path) => reading(path, rollupRows);

/** How a store finds a symbol's links: the plans of what `read` asks it. */
const plans = (path, read) =>
  reading(path, (store) => {
    const { db } = store;
    const prepare = db.prepare;
    const asked = [];
    db.prepare = function (sql) {
      asked.push(sql);
      return prepare.call(this, sql);
    };
    read(store);
    db.prepare = prepare;
    return asked
      .flatMap((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all())
      .map(({ detail }) => detail)
      .join();
  });

/**
 * Indexes `files`, applies `edit`, and kills the re-index after its first,
 * middle, second-to-last and last write, each on a fresh copy, then checks
 * one normal re-index against a cold index. With `firstIndex`, a first index
 * is killed too, once it has published its first file.
 */
async function killPoints(files, edit, { firstIndex = false } = {}) {
  const base = mkdtempSync(join(tmpdir(), "c22-kill-"));
  try {
    const start = join(base, "start");
    write(start, files);
    assert.equal(
      (await executeGraph({ command: "index", root: start })).sync.complete,
      true,
    );
    write(start, edit);
    const project = storeRows(graph(start)).project[0];
    const coldPath = join(base, "cold.sqlite");
    const coldStore = openSqliteGraphStore(coldPath, project);
    try {
      await indexProject(start, registry, graphStore.graphStorage(coldStore), {
        excludeDirectories: [".pymtheg"],
      });
    } finally {
      graphStore.close(coldStore);
    }
    const cold = storeRows(coldPath);
    // A cold index builds the indexes it deferred before it finishes.
    const emptyPath = join(base, "empty.sqlite");
    graphStore.close(openSqliteGraphStore(emptyPath, project));
    assert.deepEqual(schemaObjects(coldPath), schemaObjects(emptyPath));
    if (firstIndex) {
      const root = join(base, "first");
      write(root, { ...files, ...edit });
      mkdirSync(dirname(graph(root)), { recursive: true });
      cpSync(emptyPath, graph(root));
      // Its contexts, then one file, each committed on its own.
      const killed = await killAt(root, 2, 1);
      assert.equal(killed.signal, "SIGKILL", killed.out);
      assert.equal(storeRows(graph(root)).files.length, 1);
      // Killed before it built the indexes and triggers its early rows go
      // without.
      const names = schemaObjects(graph(root)).map(({ name }) => name);
      assert.deepEqual(
        names.filter((name) => deferredObjects.includes(name)),
        [],
      );
      // Its source and target indexes are the small ones until it finishes,
      // and a link is found by either end through them.
      for (const [i, find] of [
        graphStore.outgoing,
        graphStore.incoming,
      ].entries()) {
        const byEnd = (store) => find(store, "", "calls");
        assert.ok(plans(graph(root), byEnd).includes(firstRunIndexes[i]));
        assert.ok(plans(coldPath, byEnd).includes(`${endIndexes[i]} `));
      }
      // Nor has it the triggers its rows go without, so its rollup is not
      // current; the run that repairs it restores both.
      assert.equal(reading(graph(root), currentRollup), undefined);
      assert.ok(totals(graph(root)).waiting > 0);
      const repaired = await executeGraph({ command: "index", root });
      assert.equal(repaired.sync.complete, true);
      assert.deepEqual(compareRows(storeRows(graph(root)), cold), []);
      assert.deepEqual(schemaObjects(graph(root)), schemaObjects(emptyPath));
      assert.deepEqual(totals(graph(root)), totals(coldPath));
      assert.equal(totals(coldPath).waiting, 0);
    }
    // How many writes the re-index makes when nothing kills it.
    const whole = join(base, "whole");
    cpSync(start, whole, { recursive: true });
    const unkilled = await killAt(whole, 0);
    const writes = Number(/^not killed (\d+)/.exec(unkilled.out)?.[1]);
    assert.ok(writes > 1, unkilled.out);
    assert.deepEqual(compareRows(storeRows(graph(whole)), cold), []);
    const points = new Set([1, Math.ceil(writes / 2), writes - 1, writes]);
    for (const n of points) {
      const root = join(base, `kill-${n}`);
      cpSync(start, root, { recursive: true });
      const killed = await killAt(root, n);
      assert.equal(killed.signal, "SIGKILL", `kill ${n}: ${killed.out}`);
      // Only a run whose completion record committed (its last write) is
      // reported complete.
      const status = await executeGraph({ command: "status", root });
      assert.equal(status.sync.complete, n === writes, `kill ${n}: status`);
      const repaired = await executeGraph({ command: "index", root });
      assert.equal(repaired.sync.complete, true, `kill ${n}: repaired`);
      assert.deepEqual(
        compareRows(storeRows(graph(root)), cold),
        [],
        `kill ${n} of ${writes}: one re-index after the kill equals a cold index`,
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const tsA = `export function hello(): string {
  return "hello";
}

export function other(): number {
  return 1;
}
`;
test("TypeScript: a re-index killed at its first, middle or last write is repaired by the next one", async () => {
  await killPoints(
    {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/a.ts": tsA,
      "src/b.ts":
        'import { hello, other } from "./a";\n\nexport const b = hello() + other();\n',
      "src/c.ts":
        'import { other } from "./a";\n\nexport const c = other() + 1;\n',
    },
    // Moves every declaration of a.ts and renames one export the other files
    // import, so their recorded facts change (moving alone no longer changes
    // them: keys are name paths, C-49).
    {
      "src/a.ts":
        "// moved\n" + tsA.replace("function other", "function renamed"),
    },
    { firstIndex: true },
  );
});

test("Go: a re-index killed at its first, middle or last write is repaired by the next one", async () => {
  await killPoints(
    {
      "go.mod": "module example.com/m\n\ngo 1.22\n",
      "a/a.go": "package a\n\nfunc Hello() error { return nil }\n",
      "b/b.go":
        'package b\n\nimport "example.com/m/a"\n\nfunc B() error { return a.Hello() }\n',
      "b/c.go": "package b\n\nfunc C() error { return B() }\n",
    },
    // A package-level declaration shadows `error` in both files of b.
    { "b/shadow.go": "package b\n\ntype error = int\n" },
  );
});

test("Rust: a re-index killed at its first, middle or last write is repaired by the next one", async () => {
  await killPoints(
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub mod b;\npub mod c;\n",
      "src/a.rs": "pub fn hello() -> u32 {\n    1\n}\n",
      "src/b.rs":
        "use crate::a::hello;\n\npub fn b() -> u32 {\n    hello()\n}\n",
      "src/c.rs":
        "use crate::a::*;\n\npub fn c() -> u32 {\n    hello() + 1\n}\n",
    },
    // The target moves behind a cfg: both callers' facts change.
    {
      "src/a.rs": '#[cfg(feature = "x")]\npub fn hello() -> u32 {\n    1\n}\n',
    },
  );
});
