// SPDX-License-Identifier: MIT
// C-62 (Opus review): an older run's invalidation of the completion record
// removes it only while no newer run has claimed the store. Without that
// condition, an older run's late invalidation would remove the completion a
// newer run published. Two connections to one store, in turn; no timing.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteGraphStore } from "../dist/graph/index.js";
import { module as synthetic } from "./fixtures/graph-core/synthetic.mjs";

const record = (path, text = `source of ${path}`) => ({
  path,
  text,
  hash: `hash:${path}:${text.length}`,
  module: "synthetic",
  version: "1",
  result: synthetic.parse({ path, text }),
});

test("an invalidation removes only the completion it observed (R3)", () => {
  const base = mkdtempSync(join(tmpdir(), "c62-generation-"));
  const path = join(base, "graph.sqlite");
  const older = new SqliteGraphStore(path, "c62");
  const newer = new SqliteGraphStore(path, "c62");
  const reader = new SqliteGraphStore(path, "c62");
  try {
    // A run that claimed (it wrote) never removes a completion: its claim
    // removed the one it could have seen, so one there now is newer.
    older.beginIndexRun();
    older.replaceFile(record("a.syn"));
    older.finishIndexRun();
    newer.beginIndexRun();
    newer.replaceFile(record("b.syn"));
    newer.finishIndexRun();
    assert.equal(newer.completeGraphCommandState({ run: "newer" }), true);
    older.invalidateGraphCommandState();
    assert.deepEqual(newer.graphCommandState(), { run: "newer" });
    // A run that wrote nothing removes the completion it observed...
    reader.beginIndexRun();
    reader.finishIndexRun();
    reader.invalidateGraphCommandState();
    assert.equal(newer.graphCommandState(), null);
    // ...and not one published after its baseline.
    reader.beginIndexRun();
    reader.finishIndexRun();
    newer.beginIndexRun();
    newer.replaceFile(record("c.syn"));
    newer.finishIndexRun();
    assert.equal(newer.completeGraphCommandState({ run: "again" }), true);
    reader.invalidateGraphCommandState();
    assert.deepEqual(newer.graphCommandState(), { run: "again" });
  } finally {
    older.close();
    newer.close();
    reader.close();
    rmSync(base, { recursive: true, force: true });
  }
});

// Opus review: a run that claims (here a takeover of a dead mark) and writes
// no graph rows before a complete finish leaves no claim snapshot behind for
// a later claim to adopt: it goes with the mark.
test("a claim that writes no rows before a complete finish leaves no claim-undo", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const base = mkdtempSync(join(tmpdir(), "c62-claim-undo-"));
  const path = join(base, "graph.sqlite");
  const store = new SqliteGraphStore(path, "c62");
  try {
    store.close();
    const db = new DatabaseSync(path);
    db.exec("INSERT INTO graph_meta VALUES ('index-run','dead')");
    db.close();
    const run = new SqliteGraphStore(path, "c62");
    try {
      assert.equal(run.beginIndexRun(), true, "it takes the mark over");
      run.finishIndexRun();
    } finally {
      run.close();
    }
    const after = new DatabaseSync(path, { readOnly: true });
    try {
      const keys = after
        .prepare("SELECT key FROM graph_meta")
        .all()
        .map((row) => row.key);
      assert.equal(keys.includes("index-run"), false, "the mark is cleared");
      assert.equal(keys.includes("claim-undo"), false, "and its snapshot");
    } finally {
      after.close();
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
