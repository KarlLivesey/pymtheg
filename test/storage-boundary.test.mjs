// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initializeWorkspace,
  readWorkspace,
} from "../dist/project/workspace.js";
import { loadConfig } from "../dist/project/config.js";
import {
  closeArchitectureStore,
  exportStoreHistory,
  openArchitectureStore,
  readStoreDocument,
  readStoreDraft,
  readStoreIndex,
  readStoreIndexAsync,
  saveStoreCheckpoint,
  storeRevisions,
} from "../dist/architecture/store.js";
import { layout, storagePath } from "../dist/storage/local.js";
import { openProjectGraph } from "../dist/storage/graph.js";
import { languageRegistry, indexProject } from "../dist/graph/index.js";
import toy from "../dist/graph/languages/toy/index.js";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { indexArchitecture } from "../dist/architecture/model.js";
import { hash } from "../dist/shared/identity.js";
import * as graphStore from "../dist/graph/store.js";
import * as recoveryStore from "../dist/studio/recovery.js";

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-storage-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("initialization and all project stores use only .pymtheg", () =>
  fixture(async (root) => {
    const initialized = await initializeWorkspace(root, "Storage");
    assert.equal(initialized.created, true);
    assert.deepEqual(await readdir(root), [".pymtheg"]);
    assert.deepEqual(
      JSON.parse(JSON.stringify((await loadConfig(root)).config)),
      {
        version: 1,
        scenarios: {},
      },
    );
    assert.equal(
      (await initializeWorkspace(root)).workspace.id,
      initialized.workspace.id,
    );
    const planning = await openArchitectureStore(root);
    closeArchitectureStore(planning);
    const recovery = await recoveryStore.openRecoveryStore(root);
    recoveryStore.close(recovery);
    const graph = openProjectGraph(root, initialized.workspace.id);
    graphStore.close(graph);
    assert.deepEqual(await readdir(root), [".pymtheg"]);
    for (const [item, path] of Object.entries(layout)) {
      assert.match(path, /^\.pymtheg\//, item);
      // The sync lease exists only while a process keeps the graph current,
      // the upgrade's lock once a server has started one, what the second Rust
      // run left once one gave no answer,
      // the files it read only once it has, its notice count and its sync
      // process's groups once it has synced, a watch's mark while its event
      // is awaited, the import locations once a folder outside the project is
      // imported, the last visit once Studio was open, and the kept runs once a
      // check has run. Only an earlier release made the graph before.
      if (
        ![
          "graphSync",
          "rustUpgrade",
          "rustSecondRun",
          "knownFiles",
          "graphSyncNotices",
          "graphSyncGroups",
          "watchMark",
          "importLocations",
          "visit",
          "verification",
          "graphBefore",
        ].includes(item)
      )
        await readFile(storagePath(root, item));
    }
  }));

test("deleting rebuildable state preserves history, decisions, links, settings and unsaved drafts; the graph regenerates identically", () =>
  fixture(async (root) => {
    const { workspace } = await initializeWorkspace(root);
    await writeFile(join(root, "x.toy"), "def x\ncall x\n");
    const planning = await openArchitectureStore(root);
    const documents = [
      { path: "decisions.md", text: "# Decision\nKeep durable content." },
      {
        path: "requirements.md",
        text: "# R1\nPreserve [decision](decisions.md).",
      },
    ];
    await saveStoreCheckpoint(planning, "first", "project", documents);
    await saveStoreCheckpoint(planning, "second", "project", [
      ...documents,
      { path: "notes.md", text: "History" },
    ]);
    const history = exportStoreHistory(planning);
    closeArchitectureStore(planning);
    const recovery = await recoveryStore.openRecoveryStore(root);
    const draft = {
      drafts: [{ path: "unsaved.pym", text: "unsaved design", baseHash: null }],
      context: null,
    };
    recoveryStore.save(recovery, 0, draft);
    const saved = recoveryStore.read(recovery);
    // A run-cache payload is deliberately disposable; it is never shared history.
    recoveryStore.saveRun(recovery, { id: "cache", request: { buffers: {} } });
    recoveryStore.close(recovery);
    const registry = languageRegistry([toy]);
    let graph = openProjectGraph(root, workspace.id);
    await indexProject(root, registry, graphStore.graphStorage(graph), {
      excludeDirectories: [".pymtheg"],
    });
    const facts = {
      files: graphStore.files(graph),
      symbols: graphStore.findSymbols(graph),
      links: graphStore.links(graph),
    };
    assert.deepEqual(
      facts.symbols
        .filter((symbol) => symbol.kind === "function")
        .map((symbol) => symbol.name),
      ["x"],
    );
    graphStore.close(graph);
    const shared = {};
    for (const item of ["marker", "settings", "planning", "drafts"])
      shared[item] = await readFile(storagePath(root, item));
    await rm(join(root, ".pymtheg/rebuildable"), { recursive: true });
    for (const item of Object.keys(shared))
      assert.deepEqual(await readFile(storagePath(root, item)), shared[item]);
    const reopened = await openArchitectureStore(root, { readOnly: true });
    assert.deepEqual(exportStoreHistory(reopened), history);
    closeArchitectureStore(reopened);
    const restored = await recoveryStore.openRecoveryStore(root);
    assert.deepEqual(recoveryStore.read(restored), saved);
    assert.deepEqual(recoveryStore.runs(restored), []);
    recoveryStore.close(restored);
    assert.equal((await readWorkspace(root)).id, workspace.id);
    graph = openProjectGraph(root, workspace.id);
    try {
      await indexProject(root, registry, graphStore.graphStorage(graph), {
        excludeDirectories: [".pymtheg"],
      });
      assert.deepEqual(
        {
          files: graphStore.files(graph),
          symbols: graphStore.findSymbols(graph),
          links: graphStore.links(graph),
        },
        facts,
      );
    } finally {
      graphStore.close(graph);
    }
  }));

test("old layouts are ignored and preserved by project storage entry points", () =>
  fixture(async (root) => {
    const old = [".pymtheg.json", ".pymtheg-architecture", ".pymtheg-studio"];
    for (const name of old) await writeFile(join(root, name), "old bytes");
    await initializeWorkspace(root);
    await loadConfig(root);
    closeArchitectureStore(await openArchitectureStore(root));
    recoveryStore.close(await recoveryStore.openRecoveryStore(root));
    graphStore.close(openProjectGraph(root, "id"));
    for (const name of old)
      assert.equal(await readFile(join(root, name), "utf8"), "old bytes");
    assert.deepEqual((await readdir(root)).sort(), [".pymtheg", ...old].sort());
  }));

test("path reads create nothing and reject symlink directories and database sidecars", () =>
  fixture(async (root) => {
    storagePath(root, "planning");
    assert.deepEqual(await readdir(root), []);
    await mkdir(join(root, "outside"));
    await symlink(join(root, "outside"), join(root, ".pymtheg"));
    assert.throws(() => storagePath(root, "planning", true), /real directory/);
    await rm(join(root, ".pymtheg"));
    const file = storagePath(root, "planning", true);
    await symlink(join(root, "missing"), file + "-journal");
    assert.throws(() => storagePath(root, "planning"), /regular files/);
  }));

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("storage compaction keeps original bytes, checkpoint IDs, rebuilt records and recovery drafts; failed migration rolls back", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-store-v4-"));
  let store;
  try {
    const documents = [
      {
        path: "design.md",
        text: "# Exact original\nKeep café and 😀 exactly.\n",
      },
      {
        path: "api.json",
        text: JSON.stringify({
          functions: [
            { id: "run", name: "run", owner: "worker", returns: "Bool" },
          ],
          types: {},
        }),
      },
    ];
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(root, ".pymtheg/shared"), { recursive: true });
    const path = join(root, ".pymtheg/shared", "architecture.sqlite");
    const index = indexArchitecture(documents);
    const first = { id: "a".repeat(64) },
      second = { id: "b".repeat(64) };
    const oldEntities = index.entities;
    let legacy = new DatabaseSync(path);
    legacy.exec(
      "CREATE TABLE revisions(id TEXT PRIMARY KEY,label TEXT,created TEXT,source TEXT,index_json TEXT); CREATE TABLE blobs(hash TEXT PRIMARY KEY,text TEXT); CREATE TABLE documents(revision TEXT,path TEXT,hash TEXT,PRIMARY KEY(revision,path)); CREATE TABLE checkpoints(id TEXT PRIMARY KEY,snapshot TEXT,label TEXT,created TEXT,source TEXT); CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE authoring_draft(key TEXT PRIMARY KEY,version INTEGER,json TEXT); PRAGMA user_version=3;",
    );
    legacy
      .prepare("INSERT INTO revisions VALUES(?,?,?,?,?)")
      .run(
        index.id,
        "Baseline",
        "2030-01-01T00:00:00Z",
        "source",
        JSON.stringify(index),
      );
    for (const d of documents) {
      legacy.prepare("INSERT INTO blobs VALUES(?,?)").run(hash(d.text), d.text);
      legacy
        .prepare("INSERT INTO documents VALUES(?,?,?)")
        .run(index.id, d.path, hash(d.text));
    }
    for (const [checkpoint, label] of [
      [first, "Baseline"],
      [second, "Review"],
    ])
      legacy
        .prepare("INSERT INTO checkpoints VALUES(?,?,?,?,?)")
        .run(checkpoint.id, index.id, label, "2030-01-01T00:00:00Z", "source");
    legacy.prepare("INSERT INTO meta VALUES('active',?)").run(second.id);
    legacy.prepare("INSERT INTO authoring_draft VALUES('active',1,?)").run(
      JSON.stringify({
        kind: "document",
        baseRevision: first.id,
        label: "Unfinished",
        document: { path: "new.md", text: "unsaved text" },
      }),
    );
    legacy.close();
    const original = digest(await readFile(path));
    store = await openArchitectureStore(root, { readOnly: true });
    assert.equal(readStoreIndex(store).id, second.id);
    closeArchitectureStore(store);
    store = null;
    assert.equal(digest(await readFile(path)), original);
    let db = new DatabaseSync(path);
    db.exec(
      "CREATE TRIGGER fail_compaction BEFORE UPDATE ON revisions BEGIN SELECT RAISE(FAIL,'controlled migration failure'); END",
    );
    db.close();
    await assert.rejects(
      openArchitectureStore(root),
      /controlled migration failure/,
    );
    db = new DatabaseSync(path);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 3);
    assert.ok(
      JSON.parse(
        db.prepare("SELECT index_json FROM revisions").get().index_json,
      ).entities,
    );
    db.exec("DROP TRIGGER fail_compaction");
    db.close();
    store = await openArchitectureStore(root);
    const rebuilt = await readStoreIndexAsync(store);
    // Projection order is normalized by the document loader. Preserve every
    // identity and complete record, not the caller's original document order.
    assert.deepEqual(
      new Map(rebuilt.entities.map((e) => [e.id, e])),
      new Map(oldEntities.map((e) => [e.id, e])),
    );
    assert.equal(rebuilt.id, second.id);
    assert.deepEqual(
      new Set(storeRevisions(store).map((r) => r.id)),
      new Set([first.id, second.id]),
    );
    for (const d of documents)
      assert.equal(readStoreDocument(store, first.id, d.path).text, d.text);
    assert.equal(readStoreDraft(store).draft.document.text, "unsaved text");
    db = new DatabaseSync(path, { readOnly: true });
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 11);
    const marker = JSON.parse(
      db.prepare("SELECT index_json FROM revisions").get().index_json,
    );
    assert.deepEqual(Object.keys(marker).sort(), ["id", "indexVersion"]);
    assert.equal(marker.indexVersion, 0);
    db.close();
  } finally {
    if (store) closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});
