// SPDX-License-Identifier: MIT
// Stored architecture: named versions, recovery drafts, search, read-only
// and legacy databases, and portable history.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, chmod, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { ArchitectureStore } from "../dist/architecture/store.js";
import { indexArchitecture } from "../dist/architecture/model.js";
import { architectureIndexVersion } from "../dist/architecture/schema.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { hash } from "../dist/shared/identity.js";
import * as studio from "../dist/studio/service.js";

const signal = new AbortController().signal;
const database = (root) => join(root, ".pymtheg/shared", "architecture.sqlite");
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-arch-store-")),
    open = [];
  const track = (x) => (open.push(x), x);
  try {
    await run(root, track);
  } finally {
    for (const x of open.reverse()) await x.close();
    await chmod(join(root, ".pymtheg/shared"), 0o700).catch(() => {});
    await chmod(database(root), 0o600).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}
// A version-1 history archive holding one revision of `documents`.
const archiveOf = (documents, id) => {
  const refs = documents.map((d) => ({ path: d.path, hash: hash(d.text) })),
    texts = new Map(documents.map((d) => [hash(d.text), d.text]));
  id ??= hash(JSON.stringify(refs.map((d) => [d.path, d.hash])));
  return {
    schema: "pymtheg.architecture-history/v1",
    active: id,
    revisions: [
      {
        id,
        label: "Legacy",
        created: "2026-11-08T00:00:00.000Z",
        source: "test",
        documents: refs,
      },
    ],
    blobs: [...texts].map(([hash, text]) => ({ hash, text })),
    draft: null,
  };
};

test("saved versions keep their exact documents, names and order across reopen", () =>
  inRoot(async (root) => {
    const catalogue = {
      path: "catalogue.json",
      text: '{"futureField":{"must":"survive"},"types":{},"functions":[]}',
    };
    let store = await ArchitectureStore.open(root);
    const a = store.save("Initial", "local", [
        catalogue,
        { path: "d.md", text: "Proposed" },
      ]),
      b = store.save("Accept", "local", [
        catalogue,
        { path: "d.md", text: "Accepted" },
      ]),
      named = store.save("Release review", "local", [
        catalogue,
        { path: "d.md", text: "Accepted" },
      ]),
      reopened = store.save("Reopen", "local", [
        catalogue,
        { path: "d.md", text: "Proposed" },
      ]);
    assert.notEqual(named.id, b.id, "a new name is a new version");
    assert.equal(named.snapshotHash, b.snapshotHash);
    assert.notEqual(reopened.id, a.id);
    store.close();
    store = await ArchitectureStore.open(root);
    try {
      assert.equal(store.read().id, reopened.id);
      assert.equal(store.revisions()[0].label, "Reopen");
      assert.deepEqual(
        new Set(store.revisions().map((r) => r.label)),
        new Set(["Reopen", "Release review", "Accept", "Initial"]),
      );
      assert.equal(store.document(a.id, "catalogue.json").text, catalogue.text);
      assert.equal(store.document(b.id, "d.md").text, "Accepted");
      assert.equal(store.export(a.id).documents.length, 2);
    } finally {
      store.close();
    }
  }));

test("a recovery draft survives restart and refuses a competing session", () =>
  inRoot(async (root, track) => {
    let first = await ArchitectureStore.open(root);
    const second = track(await ArchitectureStore.open(root));
    const draft = {
      kind: "document",
      baseRevision: "",
      label: "Draft",
      document: { path: "", text: "An unfinished decision" },
    };
    assert.equal(first.saveDraft(0, draft).version, 1);
    assert.throws(() => second.saveDraft(0, draft), /another session/);
    first.close();
    first = track(await ArchitectureStore.open(root));
    assert.equal(
      first.readDraft().draft.document.text,
      "An unfinished decision",
    );
    assert.equal(first.saveDraft(1, null).draft, null);
  }));

test("search is case-insensitive for Unicode and hides internal registry files", () =>
  inRoot(async (root, track) => {
    const store = track(await ArchitectureStore.open(root));
    const index = store.save("Docs", "test", [
      {
        path: "decision.md",
        text: "CAFÉ policy: retain résumé fields. Searchneedle.",
      },
      ...Array.from({ length: 105 }, (_, i) => ({
        path: `.pymtheg-imported-${i}.json`,
        text: '{"searchneedle":"metadata"}',
      })),
    ]);
    for (const query of ["café", "RÉSUMÉ", "searchneedle"])
      assert.deepEqual(
        store.search(index.id, query).map((d) => d.path),
        ["decision.md"],
        query,
      );
  }));

test("an older database opens with its revision IDs, documents and draft intact", () =>
  inRoot(async (root, track) => {
    await mkdir(join(root, ".pymtheg/shared"), { recursive: true });
    const db = new DatabaseSync(database(root)),
      doc = { path: "design.md", text: "Legacy design" },
      index = indexArchitecture([doc]);
    db.exec(
      "CREATE TABLE revisions(id TEXT PRIMARY KEY,label TEXT,created TEXT,source TEXT,index_json TEXT);CREATE TABLE blobs(hash TEXT PRIMARY KEY,text TEXT);CREATE TABLE documents(revision TEXT,path TEXT,hash TEXT,PRIMARY KEY(revision,path));CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE authoring_draft(key TEXT PRIMARY KEY,version INTEGER,json TEXT);PRAGMA user_version=2;",
    );
    db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)").run(
      index.id,
      "Legacy baseline",
      "2026-11-08T00:00:00.000Z",
      "legacy",
      JSON.stringify(index),
    );
    db.prepare("INSERT INTO blobs VALUES(?,?)").run(hash(doc.text), doc.text);
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(
      index.id,
      doc.path,
      hash(doc.text),
    );
    db.prepare("INSERT INTO meta VALUES('active',?)").run(index.id);
    db.prepare("INSERT INTO authoring_draft VALUES('active',1,?)").run(
      JSON.stringify({
        kind: "document",
        baseRevision: index.id,
        label: "Draft",
        document: { path: "new.md", text: "Draft" },
      }),
    );
    db.close();
    const store = track(await ArchitectureStore.open(root));
    assert.equal(store.read().id, index.id);
    assert.equal(store.read().indexVersion, architectureIndexVersion);
    assert.equal(store.readDraft().draft.baseRevision, index.id);
    assert.equal(store.document(index.id, "design.md").text, "Legacy design");
    assert.notEqual(store.save("New checkpoint", "legacy", [doc]).id, index.id);
    assert.equal(store.revisions().length, 2);
  }));

test("read-only browsing of an outdated database changes no bytes or permissions", () =>
  inRoot(async (root) => {
    let store = await ArchitectureStore.open(root);
    const docs = [{ path: "notes.md", text: "A retained decision" }],
      index = store.save("Legacy", "test", docs);
    store.close();
    const db = new DatabaseSync(database(root));
    db.prepare("UPDATE revisions SET index_json=?").run(
      JSON.stringify({ ...index, indexVersion: 3 }),
    );
    db.close();
    await chmod(database(root), 0o444);
    await chmod(join(root, ".pymtheg/shared"), 0o555);
    const before = await readFile(database(root)),
      mode = (await stat(database(root))).mode;
    store = await ArchitectureStore.open(root, { readOnly: true });
    assert.equal(store.read().indexVersion, architectureIndexVersion);
    assert.equal(store.search(index.id, "retained").length, 1);
    assert.throws(() => store.save("Write", "bad", docs), /read-only/);
    store.close();
    const service = studio.createStudioService(root);
    try {
      assert.equal(
        (await studio.architectureOverview(service)).index.id,
        index.id,
      );
      assert.equal(
        (await studio.architectureDocument(service, index.id, "notes.md")).text,
        "A retained decision",
      );
    } finally {
      await studio.close(service);
    }
    assert.deepEqual(await readFile(database(root)), before);
    assert.equal((await stat(database(root))).mode, mode);
  }));

test("portable history round-trips versions and drafts; a corrupt archive changes nothing", async () =>
  inRoot(async (root, track) => {
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    const a = track(await ArchitectureStore.open(join(root, "a")));
    const v1 = a.save("First", "origin", [
        { path: "note.md", text: "Original" },
      ]),
      v2 = a.save("Second", "origin", [
        { path: "note.md", text: "Original" },
        { path: "new.md", text: "New decision" },
      ]);
    a.saveDraft(0, {
      kind: "plan",
      baseRevision: v1.id,
      item: { ...newPlanItem("Draft"), title: "Unfinished", owner: "design" },
    });
    const archive = a.exportHistory();
    const b = track(await ArchitectureStore.open(join(root, "b")));
    const corrupt = structuredClone(archive);
    corrupt.blobs[0].text += "corrupt";
    assert.throws(() => b.importHistory(corrupt), /hash/);
    assert.equal(b.revisions().length, 0);
    b.importHistory(archive);
    assert.deepEqual(b.revisions(), a.revisions());
    assert.equal(b.read().id, v2.id);
    assert.equal(b.document(v1.id, "note.md").text, "Original");
    assert.equal(b.readDraft().draft.item.title, "Unfinished");
    assert.deepEqual(b.exportHistory(), archive);
    const local = b.save("Local newer work", "local", [
      { path: "l.md", text: "Keep" },
    ]);
    b.importHistory(archive);
    assert.equal(
      b.read().id,
      local.id,
      "importing again keeps newer local work",
    );
  }));

test("Studio versions: names, comparison, stale naming, legacy archives and size limits", () =>
  inRoot(async (root, track) => {
    const app = studio.createStudioService(root);
    track({ close: () => studio.close(app) });
    const catalogue = {
      path: "catalogue.json",
      text: JSON.stringify({
        types: {},
        functions: [
          { id: "f", name: "f", owner: "service", args: {}, returns: "Unit" },
        ],
      }),
    };
    const old = indexArchitecture([catalogue]);
    const preview = await studio.previewArchitectureHistory(
      app,
      archiveOf([catalogue], old.id),
      signal,
    );
    await studio.commitArchitectureHistory(app, preview.token, signal);
    assert.equal((await studio.architectureOverview(app)).index.id, old.id);

    const reviewed = await studio.savePlanItem(
      app,
      old.id,
      {
        ...newPlanItem("R1"),
        title: "Review f",
        owner: "service",
        status: "reviewed",
        acceptance: "Expected contract",
        evidence: "Review note",
        evidenceRevision: old.id,
        links: [{ kind: "supports", target: "function:f" }],
      },
      "Reviewed",
      signal,
    );
    const named = await studio.nameArchitectureVersion(
      app,
      reviewed.id,
      "Ready for API review",
      signal,
    );
    assert.notEqual(named.id, reviewed.id);
    assert.equal(named.snapshotHash, reviewed.snapshotHash);
    const diff = await studio.compareArchitecture(app, named.id, reviewed.id);
    assert.deepEqual([diff.changed, diff.added, diff.removed], [[], [], []]);
    assert.ok(
      !(await studio.architectureWork(app, named.id)).some(
        (i) => i.kind === "stale-evidence",
      ),
      "naming a version does not stale linked evidence",
    );
    await assert.rejects(
      studio.nameArchitectureVersion(app, reviewed.id, "Stale name", signal),
      /current architecture changed/,
    );
    const overview = await studio.architectureOverview(app);
    assert.equal(overview.index.id, named.id);
    assert.ok(
      overview.revisions.some((r) => r.label === "Ready for API review"),
    );
    assert.ok(!overview.revisions.some((r) => r.label === "Stale name"));

    const before = await studio.exportArchitectureHistory(app);
    for (const [text, count, error] of [
      ["界".repeat(6 * 1024 * 1024), 1, /document byte limit/],
      ["x".repeat(65536), 1025, /logical snapshot byte limit/],
    ]) {
      const documents = Array.from({ length: count }, (_, i) => ({
        path: `${i}.md`,
        text,
      }));
      await assert.rejects(
        studio.previewArchitectureHistory(app, archiveOf(documents), signal),
        error,
      );
    }
    assert.deepEqual(await studio.exportArchitectureHistory(app), before);
  }));
