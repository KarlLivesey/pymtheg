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
import * as graphStore from "../dist/graph/store.js";

const child = new URL("graph-reindex-kill-child.mjs", import.meta.url).pathname;
const registry = await discoverLanguages();
const graph = (root) => join(root, ".pymtheg/rebuildable/code-graph.sqlite");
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

/**
 * Indexes `files`, applies `edit`, and kills the re-index after its first,
 * middle, second-to-last and last write, each on a fresh copy, then checks
 * one normal re-index against a cold index. With `firstIndex`, a first index
 * is killed too, at four of its commits.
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
    if (firstIndex) {
      // Each write commits on its own, so that there are kills at every stage.
      const fresh = (name) => {
        const root = join(base, name);
        write(root, { ...files, ...edit });
        mkdirSync(dirname(graph(root)), { recursive: true });
        graphStore.close(openSqliteGraphStore(graph(root), project));
        return root;
      };
      const whole = await killAt(fresh("first-whole"), 0, 1);
      const commits = Number(/^not killed (\d+)/.exec(whole.out)?.[1]);
      for (const n of [1, 3, commits >> 1, commits - 1]) {
        const root = fresh(`first-${n}`);
        const killed = await killAt(root, n, 1);
        assert.equal(killed.signal, "SIGKILL", killed.out);
        // Before its finish it answers from syntax, and says so.
        const asked = {
          command: "symbol",
          args: ["hello"],
          noSync: true,
          root,
        };
        const syntax = await executeGraph(asked);
        assert.equal(syntax.sync.complete, false);
        assert.equal(
          syntax.syntaxOnly,
          (n > 1 && n < commits - 1) || undefined,
        );
        const repaired = await executeGraph({ command: "index", root });
        assert.equal(repaired.sync.complete, true);
        assert.equal(repaired.syntaxOnly, undefined);
        assert.deepEqual(compareRows(storeRows(graph(root)), cold), []);
        assert.deepEqual(schemaObjects(graph(root)), schemaObjects(coldPath));
      }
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
