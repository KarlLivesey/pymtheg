// SPDX-License-Identifier: MIT
// Shared design history across machines: checkpoint order, record
// identities, attributed changes, branch reviews and withdrawals, and
// exports that carry no machine-local paths.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
  storeRevisions,
  reviewStoreBranch,
  withdrawStoreBranchReview,
  readStoreIndex,
  exportStoreRecordedHistory,
  storeWithdrawalHistory,
  exportStoreHistory,
  importStoreHistory,
  readStoreDraft,
  saveStoreDraft,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";
import { startVersion } from "../dist/architecture/plan-versions-table.js";
import { branchReview } from "../dist/architecture/branches.js";
import { validateHistory } from "../dist/architecture/history.js";
import { indexSchema } from "../dist/architecture/schema.js";
import { indexArchitecture } from "../dist/architecture/model.js";
import { DatabaseSync } from "node:sqlite";
import { newPlanItem } from "../dist/architecture/planning.js";
import { openDatabase, storagePath } from "../dist/storage/local.js";
import { sharedProjectPath } from "../dist/storage/paths.js";
import { compareRecordedChanges } from "../dist/storage/recorded-history.js";
import { packedText } from "../dist/storage/packed-text.js";
import { saveDesignText } from "../dist/architecture/design-save.js";
import { setupProject } from "../dist/project/setup.js";
import * as studio from "../dist/studio/service.js";
import {
  architectureHead,
  close as closeArchitecture,
  createArchitectureAccess,
  open as openForWrite,
} from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import { exportArchitectureHistory } from "../dist/architecture/history-file.js";

async function withRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-history-"));
  const stores = [];
  const open = async (name, options) => {
    const directory = name ? join(root, name) : root;
    await mkdir(directory, { recursive: true });
    const store = await openArchitectureStore(directory, options);
    stores.push(store);
    return store;
  };
  try {
    await run(root, open);
  } finally {
    for (const store of stores)
      try {
        closeArchitectureStore(store);
      } catch {
        // Already closed by the test.
      }
    await rm(root, { recursive: true, force: true });
  }
}
function writer(machine, author = "Alice") {
  let time = "2040-01-01T00:00:00.000Z";
  return {
    origin: { machine, actor: `actor-${machine}`, author },
    now: () => time,
    setTime(value) {
      time = value;
    },
  };
}
const plan = (title = "Requirement", linked = true) => [
  {
    path: "design/plan.json",
    text: JSON.stringify({
      schema: "pymtheg.plan/v1",
      items: [
        {
          ...newPlanItem("R1"),
          title,
          links: linked ? [{ kind: "depends-on", target: "plan:D1" }] : [],
        },
        { ...newPlanItem("D1"), title: "Decision", kind: "decision" },
      ],
    }),
  },
];
const design = (text) => [{ path: "design.md", text }];
const entity = (records, name) =>
  records.find(
    (r) =>
      r.kind === "entity" &&
      r.hash !== null &&
      JSON.parse(r.key)[1] === `plan:${name}`,
  );
/** Recorded history with each random ID named for what it is: a record by
 * its kind, key and how many records it replaced; a checkpoint by its
 * order. */
const sameHistory = ({ records, changes }) => {
  const byId = new Map(records.map((r) => [r.id, r]));
  const checkpoints = new Map();
  for (const change of changes)
    if (change.checkpoint && !checkpoints.has(change.checkpoint))
      checkpoints.set(change.checkpoint, `checkpoint ${checkpoints.size}`);
  const named = (text) => checkpoints.get(text) ?? text;
  const name = (id) => {
    let depth = 0;
    for (let r = byId.get(id); r?.previous; r = byId.get(r.previous)) depth++;
    const r = byId.get(id);
    return `${r.kind} ${named(r.key)} ${depth}`;
  };
  return JSON.stringify({
    records: records
      .map((r) => [name(r.id), r.hash, r.previous && name(r.previous)])
      .sort(),
    changes: changes.map((c) => ({
      ...c,
      id: undefined,
      checkpoint: named(c.checkpoint),
      changes: c.changes.map((d) => [name(d.record), d.before, d.after]).sort(),
    })),
  });
};
const failNextReceipt = (root) => {
  const db = openDatabase(storagePath(root, "planning"));
  db.exec(
    "CREATE TRIGGER reject_receipt BEFORE INSERT ON recorded_changes BEGIN SELECT RAISE(ABORT,'reject receipt'); END",
  );
  db.close();
};

test("two machines record distinct identities and one change order whatever their clocks", () =>
  withRoot(async (root, open) => {
    const wa = writer("machine-A"),
      wb = writer("machine-B", "Bob");
    const one = await open("a", { writer: wa });
    const two = await open("b", { writer: wb });
    await saveStoreCheckpoint(one, "A1", "local", plan());
    await saveStoreCheckpoint(two, "B1", "local", plan());
    wa.setTime("2000-01-01T00:00:00.000Z");
    wb.setTime("1990-01-01T00:00:00.000Z");
    await saveStoreCheckpoint(one, "A2", "local", plan("Changed A"));
    await saveStoreCheckpoint(two, "B2", "local", plan("Changed B"));
    const left = exportStoreRecordedHistory(one),
      right = exportStoreRecordedHistory(two);
    const ids = [
      ...left.records,
      ...right.records,
      ...left.changes,
      ...right.changes,
    ].map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length);
    const combined = [...left.changes, ...right.changes].sort(
      compareRecordedChanges,
    );
    assert.deepEqual(
      [...right.changes, ...left.changes].sort(compareRecordedChanges),
      combined,
    );
    assert.deepEqual(
      combined.map((e) => [e.sequence, e.origin.author]),
      [
        [1, "Alice"],
        [1, "Bob"],
        [2, "Alice"],
        [2, "Bob"],
      ],
    );
  }));

test("checkpoints keep their save order through equal or backward clocks, reopen and import", () =>
  withRoot(async (root, open) => {
    const savedISO = Date.prototype.toISOString;
    const source = await open("source");
    const ids = [];
    try {
      for (const [i, time] of [
        "2030-01-01T00:00:00.000Z",
        "2030-01-01T00:00:00.000Z",
        "2029-01-01T00:00:00.000Z",
      ].entries()) {
        Date.prototype.toISOString = () => time;
        ids.push(
          (
            await saveStoreCheckpoint(
              source,
              `save ${i}`,
              "clock",
              design(String(i % 2)),
            )
          ).id,
        );
      }
    } finally {
      Date.prototype.toISOString = savedISO;
    }
    // Design data beside checkpoints: a link updated, removed and re-added
    // (new identity), and a plan version.
    const key = "link-key";
    for (const value of [{ n: 1 }, { n: 2 }, null, { n: 3 }])
      await writeStoreCodeLink(source, key, value);
    startVersion(
      source,
      { id: "v1", startedFrom: "" },
      [{ item: "R1" }],
      () => [],
    );
    const destination = await open("destination");
    await importStoreHistory(destination, exportStoreHistory(source));
    for (const store of [source, destination])
      assert.deepEqual(
        storeRevisions(store).map((r) => r.id),
        ids.toReversed(),
      );
    assert.equal(readStoreIndex(destination).id, ids.at(-1));
    const designOf = (store) => exportStoreHistory(store).design;
    assert.deepEqual(designOf(destination), designOf(source));
    assert.equal(designOf(source).codeLinks.length, 2);
    assert.equal(designOf(source).planVersions.length, 1);
    assert.equal(designOf(source).changes.length, 5);
    // Merged branches keep their parents; a cycle or a missing parent is refused.
    const right = await open("right");
    await importStoreHistory(right, exportStoreHistory(source));
    const r = await saveStoreCheckpoint(
      right,
      "right branch",
      "local",
      design("right"),
    );
    await writeStoreCodeLink(right, key, { n: 4 });
    await importStoreHistory(source, exportStoreHistory(right));
    assert.equal(
      storeRevisions(source).find((rev) => rev.id === r.id).parentId,
      ids.at(-1),
    );
    // A link changed on one side only takes the newer state; changed on both
    // sides, the import is refused and nothing changes.
    assert.deepEqual(designOf(source), designOf(right));
    await writeStoreCodeLink(source, key, { n: 5 });
    await writeStoreCodeLink(right, key, { n: 6 });
    await assert.rejects(
      () => importStoreHistory(source, exportStoreHistory(right)),
      /changed differently/,
    );
    assert.equal(
      designOf(source).codeLinks.find((l) => !l.removed).body,
      JSON.stringify({ n: 5 }),
    );
    const corrupt = exportStoreHistory(source);
    corrupt.revisions.find((rev) => rev.id === ids[0]).parentId = r.id;
    const empty = await open("empty");
    await assert.rejects(() => importStoreHistory(empty, corrupt), /cycle/);
    const missing = exportStoreHistory(source);
    missing.revisions[0].parentId = "f".repeat(64);
    await assert.rejects(
      () => importStoreHistory(empty, missing),
      /missing parent/,
    );
    assert.equal(readStoreIndex(empty), null);
  }));

test("record identities survive edits and reopen; removed and re-added records get linked new ones", () =>
  withRoot(async (root, open) => {
    let store = await open("", { writer: writer("machine-A") });
    await saveStoreCheckpoint(store, "first", "local", plan());
    const before = exportStoreRecordedHistory(store);
    const requirement = entity(before.records, "R1");
    const link = before.records.find((r) => r.kind === "link");
    await saveStoreCheckpoint(store, "edited", "local", plan("Edited"));
    assert.equal(
      entity(exportStoreRecordedHistory(store).records, "R1").id,
      requirement.id,
    );
    await saveStoreCheckpoint(
      store,
      "unlinked",
      "local",
      plan("Edited", false),
    );
    closeArchitectureStore(store);
    store = await open("", { writer: writer("machine-B", "Bob") });
    await saveStoreCheckpoint(store, "linked again", "local", plan());
    const after = exportStoreRecordedHistory(store);
    assert.equal(entity(after.records, "R1").id, requirement.id);
    assert.equal(after.records.find((r) => r.id === link.id).hash, null);
    const readded = after.records.find(
      (r) => r.kind === "link" && r.hash !== null,
    );
    assert.notEqual(readded.id, link.id);
    assert.equal(readded.previous, link.id);
    assert.deepEqual(after.changes[0], before.changes[0]);
    assert.equal(after.changes.at(-1).origin.author, "Bob");
    // A removed requirement key gets a new identity chained to the old one.
    await saveStoreCheckpoint(
      store,
      "removed",
      "local",
      plan("x").map((d) => ({
        ...d,
        text: JSON.stringify({ schema: "pymtheg.plan/v1", items: [] }),
      })),
    );
    await saveStoreCheckpoint(
      store,
      "back",
      "local",
      plan("Another requirement"),
    );
    const back = entity(exportStoreRecordedHistory(store).records, "R1");
    assert.notEqual(back.id, requirement.id);
    assert.equal(back.previous, requirement.id);
    // A store kept open records each save against the records it last
    // committed; one reopened for every save compares with every row. Both
    // record the same history, record IDs aside (they are random).
    const steps = [
      plan(),
      plan("Edited"),
      plan("Edited", false),
      plan(),
      plan("x").map((d) => ({
        ...d,
        text: JSON.stringify({ schema: "pymtheg.plan/v1", items: [] }),
      })),
      plan("Another requirement"),
    ];
    const kept = await open("kept", { writer: writer("machine-A") });
    for (const [i, step] of steps.entries())
      await saveStoreCheckpoint(kept, `step ${i}`, "local", step);
    for (const [i, step] of steps.entries()) {
      const reopened = await open("reopened", { writer: writer("machine-A") });
      await saveStoreCheckpoint(reopened, `step ${i}`, "local", step);
      closeArchitectureStore(reopened);
    }
    const reader = await open("reopened", { readOnly: true });
    assert.equal(
      sameHistory(exportStoreRecordedHistory(kept)),
      sameHistory(exportStoreRecordedHistory(reader)),
    );
    // Another writer (another process, or an older release) saves between
    // two of a store's saves: the next still records what changed since.
    const first = await open("older", { writer: writer("machine-A") });
    await saveStoreCheckpoint(first, "one", "local", design("One"));
    const recorded = (path) =>
      exportStoreRecordedHistory(first).records.find(
        (r) => r.kind === "document" && r.key === path,
      )?.hash ?? null;
    const one = recorded("design.md");
    const older = await open("older", { writer: writer("machine-B") });
    await saveStoreCheckpoint(older, "two", "local", [
      ...design("Two"),
      { path: "extra.md", text: "# Extra\n" },
    ]);
    await saveStoreCheckpoint(first, "one again", "local", design("One"));
    assert.deepEqual(
      [recorded("design.md"), recorded("extra.md")],
      [one, null],
    );
    // Three documents saved, then one edited and one removed: the edited and
    // the unchanged one keep their identities, the removed one is gone.
    const three = await open("three", { writer: writer("machine-A") });
    const docs = (a) => [
      { path: "a.md", text: `# A ${a}\n` },
      { path: "b.md", text: "# B\n" },
      { path: "c.md", text: "# C\n" },
    ];
    const documents = () =>
      new Map(
        three.db
          .prepare(
            "SELECT key, id, hash FROM shared_record_ids WHERE kind='document'",
          )
          .all()
          .map((r) => [r.key, [r.id, r.hash]]),
      );
    await saveStoreCheckpoint(three, "abc", "local", docs("one"));
    const abc = documents();
    await saveStoreCheckpoint(
      three,
      "ac",
      "local",
      docs("two").filter((d) => d.path !== "b.md"),
    );
    const ac = documents();
    assert.deepEqual(
      [ac.get("a.md")[0], ac.get("c.md")[0], ac.get("b.md")[1]],
      [abc.get("a.md")[0], abc.get("c.md")[0], null],
    );
    // A large document's kept digest is reused only while its text is the
    // same: each recorded digest is the one its entity's JSON gives, in the
    // index schema's form, whichever way it was saved.
    for (const end of ["x", "y", "y"]) {
      const text = "# Notes\n\n" + "a".repeat(4000) + end;
      await saveStoreCheckpoint(store, "notes " + end, "local", [
        { path: "notes.md", text },
      ]);
      const records = exportStoreRecordedHistory(store).records;
      for (const e of indexSchema.parse(readStoreIndex(store)).entities)
        assert.equal(
          records.find(
            (r) =>
              r.kind === "entity" &&
              r.key === JSON.stringify([e.document, e.id]),
          ).hash,
          createHash("sha256").update(JSON.stringify(e)).digest("hex"),
          e.id,
        );
    }
    // An edit saved through Studio records only what it changes: the other
    // document's records keep their digests.
    closeArchitectureStore(store);
    const stable = async () => {
      const reader = await open("", { readOnly: true });
      try {
        return exportStoreRecordedHistory(reader)
          .records.filter((r) => r.key.includes("stable.md"))
          .map((r) => [r.key, r.hash]);
      } finally {
        closeArchitectureStore(reader);
      }
    };
    const app = studio.createStudioService(root);
    try {
      const save = async (path, text) =>
        edits.editArchitectureDocument(
          app.architecture,
          await architectureHead(app.architecture),
          path,
          text,
          "Save " + path,
          new AbortController().signal,
        );
      await save("stable.md", "# Stable heading\n\nKept.\n");
      await save("z-note.txt", "First\n");
      const stableBefore = await stable();
      assert.ok(stableBefore.some(([key]) => key.includes("heading:")));
      await save("z-note.txt", "Second\n");
      assert.deepEqual(await stable(), stableBefore);
      // A CLI command loading a changed design folder (as after a pull),
      // then a Studio save: the other document's digests stay as they were.
      await writeFile(
        join(root, ".pymtheg/design/documents/z-note.txt"),
        "Third\n",
      );
      const loaded = spawnSync(
        process.execPath,
        [resolve("dist/cli/main.js"), "plan", "versions", "--root", root],
        { encoding: "utf8" },
      );
      assert.equal(loaded.status, 0, loaded.stderr);
      assert.deepEqual(await stable(), stableBefore);
      await save("z-note.txt", "Fourth\n");
      assert.deepEqual(await stable(), stableBefore);
      // A store recorded by an earlier release holds a raw index's digest
      // for the heading: its first save adopts the one form once, recording
      // no change for the heading it does not change.
      const raw = indexArchitecture([
        { path: "stable.md", text: "# Stable heading\n\nKept.\n" },
      ]).entities.find((e) => e.id.startsWith("heading:"));
      const headingKey = JSON.stringify([raw.document, raw.id]);
      const rawDigest = createHash("sha256")
        .update(JSON.stringify(raw))
        .digest("hex");
      assert.notEqual(rawDigest, new Map(stableBefore).get(headingKey));
      const older = new DatabaseSync(
        join(root, ".pymtheg/shared/architecture.sqlite"),
      );
      older.prepare("DELETE FROM meta WHERE key = 'recordedDigestForm'").run();
      older
        .prepare(
          "UPDATE shared_record_ids SET hash = ? WHERE kind = 'entity' AND key = ?",
        )
        .run(rawDigest, headingKey);
      older.close();
      const recorded = async () => {
        const reader = await open("", { readOnly: true });
        try {
          return exportStoreRecordedHistory(reader);
        } finally {
          closeArchitectureStore(reader);
        }
      };
      const changesBefore = (await recorded()).changes.length;
      await save("z-note.txt", "Fifth\n");
      assert.deepEqual(await stable(), stableBefore);
      const after = await recorded();
      const heading = after.records.find((r) => r.key === headingKey).id;
      assert.deepEqual(
        after.changes
          .slice(changesBefore)
          .flatMap((c) => c.changes)
          .filter((c) => c.record === heading),
        [],
      );
      // Each is the digest of its entity in the schema's form, as main's
      // Studio saves record it.
      const reader = await open("", { readOnly: true });
      try {
        const held = new Map(stableBefore);
        for (const e of indexSchema
          .parse(readStoreIndex(reader))
          .entities.filter((e) => e.document === "stable.md"))
          assert.equal(
            held.get(JSON.stringify([e.document, e.id])),
            createHash("sha256").update(JSON.stringify(e)).digest("hex"),
            e.id,
          );
      } finally {
        closeArchitectureStore(reader);
      }
    } finally {
      await studio.close(app);
    }
  }));

test("failed or unchanged saves record nothing", () =>
  withRoot(async (root, open) => {
    const store = await open("", { writer: writer("machine-A") });
    await saveStoreCheckpoint(store, "first", "local", plan());
    const draft = {
      kind: "document",
      baseRevision: "",
      label: "draft",
      document: { path: "draft.md", text: "unfinished" },
    };
    await saveStoreDraft(store, 0, draft);
    const before = exportStoreRecordedHistory(store),
      revisions = storeRevisions(store);
    await saveStoreCheckpoint(
      store,
      "unchanged",
      "local",
      plan(),
      undefined,
      undefined,
      {
        skipUnchanged: true,
      },
    );
    await saveStoreDraft(store, 1, draft);
    assert.deepEqual(exportStoreRecordedHistory(store), before);
    failNextReceipt(root);
    await assert.rejects(
      () =>
        saveStoreCheckpoint(store, "rejected", "local", plan("Must roll back")),
      /reject receipt/,
    );
    await assert.rejects(
      () => saveStoreDraft(store, 2, { ...draft, label: "Changed" }),
      /reject receipt/,
    );
    assert.deepEqual(readStoreDraft(store).draft, draft);
    assert.deepEqual(exportStoreRecordedHistory(store), before);
    assert.deepEqual(storeRevisions(store), revisions);
  }));

test("shared history and Studio recovery store project-relative paths only", () =>
  withRoot(async (root, open) => {
    const store = await open("", { writer: writer("machine-A") });
    const revision = await saveStoreCheckpoint(
      store,
      "relative",
      join(root, "docs"),
      plan(),
    );
    assert.equal(storeRevisions(store)[0].source, "docs");
    await saveStoreCheckpoint(
      store,
      "external",
      join(root, "..", "external"),
      plan(),
    );
    assert.equal(
      storeRevisions(store)[0].source,
      "External source (machine-local location omitted)",
    );
    const draft = {
      kind: "document",
      baseRevision: revision.id,
      label: "draft",
      document: { path: join(root, "design/draft.md"), text: "unfinished" },
    };
    await saveStoreDraft(store, 0, draft);
    assert.equal(readStoreDraft(store).draft.document.path, "design/draft.md");
    await assert.rejects(
      () =>
        saveStoreDraft(store, 1, {
          ...draft,
          document: { path: join(root, "..", "escape.md"), text: "no" },
        }),
      /Shared paths/,
    );
    assert.equal(
      JSON.stringify(exportStoreRecordedHistory(store)).includes(root),
      false,
    );
    assert.throws(() => sharedProjectPath(root, root), /Shared paths/);
    assert.equal(sharedProjectPath(root, ""), "");

    const service = studio.createStudioService(root);
    await studio.initializeRecovery(service);
    try {
      const context = {
        file: join(root, "unsaved.pym"),
        entry: "main",
        tab: "source",
        settings: {
          seed: "42",
          maxSteps: 6,
          maxSamples: 10,
          timeoutMs: 12000,
          scope: "",
        },
      };
      const saved = await studio.saveRecovery(service, 0, {
        drafts: [{ path: context.file, text: "unfinished", baseHash: null }],
        context,
      });
      assert.equal(saved.drafts[0].path, "unsaved.pym");
      assert.equal(saved.context.file, "unsaved.pym");
      await assert.rejects(
        studio.saveRecovery(service, 1, {
          drafts: [],
          context: { ...context, file: join(root, "..", "escape.pym") },
        }),
        (error) => error.status === 400 && /Shared paths/.test(error.message),
      );
    } finally {
      await studio.close(service);
    }
  }));

test("a change is recorded with the name Git has, never the login name", () =>
  withRoot(async (root, open) => {
    const project = join(root, "project"),
      config = join(root, "gitconfig");
    const before = { ...process.env };
    const login = { USER: "login-name", LOGNAME: "login-name" };
    const nameIs = (name) =>
      writeFile(config, name ? `[user]\n\tname = ${name}\n` : "");
    const authors = (store) =>
      exportStoreRecordedHistory(store).changes.map((c) => c.origin.author);
    let links = 0;
    const link = (store) =>
      writeStoreCodeLink(store, `link-${++links}`, { n: links });
    const studioProject = createArchitectureAccess(project, {
      isClosed: () => false,
      firstWrite: () => ({ initialize: false, trust: undefined }),
    });
    try {
      Object.assign(process.env, login, {
        GIT_CONFIG_GLOBAL: config,
        GIT_CONFIG_NOSYSTEM: "1",
      });
      await mkdir(project);
      await setupProject(
        project,
        "Names",
        false,
        new AbortController().signal,
        {
          trust: "trusted",
        },
      );
      // Recorded before 0.10.0, by this machine: one is in the folder.
      const own = { machine: "machine", actor: "actor", author: "login-name" };
      const local = join(project, ".pymtheg/local");
      await mkdir(local, { recursive: true });
      await writeFile(join(local, "writer.json"), JSON.stringify(own));
      const old = await open("project", {
        writer: { origin: own, now: () => "2040-01-01T00:00:00.000Z" },
      });
      await link(old);
      const [first] = exportStoreRecordedHistory(old).changes;
      const folder = join(project, ".pymtheg/design/history");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, `${first.id}.json`), JSON.stringify(first));
      await link(old);
      // As a long history keeps it.
      const [, second] = exportStoreRecordedHistory(old).changes;
      old.db
        .prepare("UPDATE recorded_changes SET body = ? WHERE id = ?")
        .run(packedText(JSON.stringify(second)), second.id);
      closeArchitectureStore(old);
      await nameIs("Ada");
      let store = await open("project");
      await link(store);
      assert.deepEqual(
        exportStoreRecordedHistory(store).changes.at(-1).origin,
        { ...own, author: "Ada" },
      );
      // What has a file keeps its name; what gets one now, or once the folder
      // was deleted, has Git's.
      await saveDesignText(store, true);
      assert.deepEqual(authors(store), ["login-name", "Ada", "Ada"]);
      await rm(join(project, ".pymtheg/design"), { recursive: true });
      await saveDesignText(store);
      assert.deepEqual(authors(store), ["Ada", "Ada", "Ada"]);
      for (const file of await readdir(folder))
        assert.doesNotMatch(
          await readFile(join(folder, file), "utf8"),
          /login-name/,
        );
      closeArchitectureStore(store);
      await nameIs("");
      store = await open("project");
      await link(store);
      assert.equal(authors(store).at(-1), "Unknown author");
      // One more of that time, for the archive below.
      closeArchitectureStore(store);
      store = await open("project", {
        writer: { origin: own, now: () => "2040-01-01T00:00:00.000Z" },
      });
      await link(store);
      const late = exportStoreRecordedHistory(store).changes.at(-1);
      closeArchitectureStore(store);
      // A store that stays open asks at each write.
      const kept = await openForWrite(studioProject, true);
      assert.equal(kept.recorded.writer.origin.author, "Unknown author");
      await nameIs("Grace");
      await openForWrite(studioProject, true);
      assert.equal(kept.recorded.writer.origin.author, "Grace");
      // So does an archive, also for what was recorded with the login name; a
      // project that has that change as it was takes the archive all the same.
      await closeArchitecture(studioProject);
      const last = await open("project");
      studioProject.architectureStore = Promise.resolve(last);
      await saveStoreCheckpoint(last, "plan", "saved", plan());
      const { archive } = await exportArchitectureHistory(studioProject);
      assert.deepEqual(
        archive.design.changes.find((c) => c.id === late.id).origin,
        {
          ...own,
          author: "Grace",
        },
      );
      assert.doesNotMatch(JSON.stringify(archive), /login-name/);
      const other = await open("other"),
        firstOf = (store) =>
          exportStoreRecordedHistory(store).changes.find(
            (c) => c.id === late.id,
          ).origin.author;
      await importStoreHistory(other, exportStoreHistory(last));
      assert.equal(firstOf(other), "login-name");
      await link(last);
      const later = await exportArchitectureHistory(studioProject);
      await importStoreHistory(other, later.archive);
      assert.equal(firstOf(other), "login-name");
      assert.deepEqual(
        exportStoreHistory(other).design.codeLinks.length,
        links,
      );
      assert.deepEqual(
        JSON.parse(await readFile(join(local, "writer.json"), "utf8")),
        own,
      );
    } finally {
      await closeArchitecture(studioProject);
      for (const name of [
        "USER",
        "LOGNAME",
        "GIT_CONFIG_GLOBAL",
        "GIT_CONFIG_NOSYSTEM",
      ])
        if (before[name] === undefined) delete process.env[name];
        else process.env[name] = before[name];
    }
  }));

test("history remove-login-name gives this machine's old changes Git's name, in the store and the files, and says the login name nowhere", () =>
  withRoot(async (root, open) => {
    const project = join(root, "project"),
      config = join(root, "gitconfig"),
      folder = join(project, ".pymtheg/design/history");
    await mkdir(project);
    await setupProject(project, "Names", false, new AbortController().signal, {
      trust: "trusted",
    });
    const own = { machine: "machine", actor: "actor", author: "zqxlogin" };
    const other = { machine: "other", actor: "actor", author: "Bob" };
    // Each copy of the project has numbers of its own.
    const copy = { machine: "copy", actor: "copied", author: "zqxlogin" };
    for (const [origin, key] of [
      [own, "first"],
      [other, "second"],
      [own, "third"],
      [copy, "fourth"],
    ]) {
      const store = await open("project", {
        writer: { origin, now: () => "2040-01-01T00:00:00.000Z" },
      });
      await writeStoreCodeLink(store, key, { key });
      await saveDesignText(store);
      closeArchitectureStore(store);
    }
    await mkdir(join(project, ".pymtheg/local"), { recursive: true });
    await writeFile(
      join(project, ".pymtheg/local/writer.json"),
      JSON.stringify(own),
    );
    const nameIs = (name) =>
      writeFile(config, name ? `[user]\n\tname = ${name}\n` : "");
    const run = (...args) => {
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          ...["history", "remove-login-name", "--root", project, ...args],
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            ...{ GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" },
          },
        },
      );
      assert.doesNotMatch(stdout + stderr, /zqxlogin/);
      return { status, said: stdout + stderr };
    };
    const files = async () => {
      const found = {};
      for (const file of (await readdir(folder)).sort())
        found[file] = await readFile(join(folder, file), "utf8");
      return found;
    };
    const authors = async () =>
      Object.values(await files())
        .map((text) => JSON.parse(text))
        .sort((a, b) => a.sequence - b.sequence)
        .map(({ origin }) => origin.author);
    // One laid out anew by a formatter, with its keys in another order.
    const [third] = Object.entries(await files())
      .filter(([, text]) => JSON.parse(text).sequence === 3)
      .map(([file]) => file);
    const { origin, ...rest } = JSON.parse(
      await readFile(join(folder, third), "utf8"),
    );
    await writeFile(
      join(folder, third),
      JSON.stringify(
        {
          ...rest,
          origin: Object.fromEntries(Object.entries(origin).toReversed()),
        },
        null,
        2,
      ),
    );
    const before = await files();
    assert.deepEqual(await authors(), [
      "zqxlogin",
      "Bob",
      "zqxlogin",
      "zqxlogin",
    ]);
    // Without a name in Git it goes on only when told to.
    await nameIs("");
    const nobody = run();
    assert.equal(nobody.status, 1);
    assert.match(nobody.said, /"Unknown author" will stand there/);
    await nameIs("Ada");
    const { said } = run("--preview", "--json");
    const preview = JSON.parse(said);
    assert.equal(preview.changes, 2);
    assert.equal(preview.name, "Ada");
    assert.equal(preview.files.length, 2);
    assert.equal(preview.otherCopies, 1);
    assert.deepEqual(await files(), before);
    assert.equal(run().status, 0);
    assert.deepEqual(await authors(), ["Ada", "Bob", "Ada", "zqxlogin"]);
    const store = await open("project");
    assert.deepEqual(
      exportStoreRecordedHistory(store).changes.map((c) => c.origin.author),
      ["Ada", "Bob", "Ada", "zqxlogin"],
    );
    closeArchitectureStore(store);
    const after = await files();
    assert.match(
      run().said,
      /No change recorded in this copy .*\n1 carries the same login name and was recorded in another copy/,
    );
    assert.deepEqual(await files(), after);
    // Another branch has less: what only the store still holds does not count.
    const [fourth] = Object.entries(after)
      .filter(([, text]) => JSON.parse(text).sequence === 4)
      .map(([file]) => file);
    await rm(join(folder, fourth));
    assert.match(run("--preview", "--all-copies").said, /Nothing to do/);
    await writeFile(join(folder, fourth), after[fourth]);
    assert.match(run("--all-copies").said, /1 of them was recorded in another/);
    assert.deepEqual(await authors(), ["Ada", "Bob", "Ada", "Ada"]);
    assert.match(run("--all-copies").said, /Nothing to do/);
    // A branch whose design has no history yet: what the store still holds is
    // the other branch's, and a removal says what it did itself.
    const pymtheg = (...args) => {
      const { status, stderr } = spawnSync(
        process.execPath,
        [resolve("dist/cli/main.js"), ...args],
        { encoding: "utf8", cwd: project },
      );
      assert.equal(status, 0, stderr);
    };
    await writeFile(join(project, "notes.md"), "# Notes\n");
    pymtheg("import-architecture", "notes.md", "--into", ".");
    for (const [file, text] of Object.entries(before))
      await writeFile(join(folder, file), text);
    pymtheg("plan", "status", "--no-sync");
    const loaded = await open("project");
    assert.ok(
      exportStoreRecordedHistory(loaded).changes.some(
        ({ origin }) => origin.author === "zqxlogin",
      ),
    );
    closeArchitectureStore(loaded);
    for (const kept of ["history", "links"])
      await rm(join(project, ".pymtheg/design", kept), { recursive: true });
    for (const args of [["--preview"], []])
      assert.match(run(...args, "--all-copies").said, /Nothing to do/);
  }));

test("history from before recorded changes is read without migration", () =>
  withRoot(async (root, open) => {
    let store = await open("", { writer: writer("machine-A") });
    const revision = await saveStoreCheckpoint(
      store,
      "legacy",
      "old source",
      plan(),
    );
    const legacyExport = exportStoreHistory(store);
    closeArchitectureStore(store);
    const db = openDatabase(storagePath(root, "planning"));
    db.exec("DROP TABLE recorded_changes; DROP TABLE shared_record_ids");
    db.close();
    store = await open("", { writer: writer("machine-B") });
    assert.deepEqual(exportStoreHistory(store), legacyExport);
    assert.equal(readStoreIndex(store).id, revision.id);
    assert.deepEqual(exportStoreRecordedHistory(store).changes, []);
    await saveStoreCheckpoint(store, "new change", "local", plan("New title"));
    assert.equal(exportStoreRecordedHistory(store).changes.length, 1);
  }));

test("branch reviews and withdrawals travel with history, are attributed, and new remote work needs review", () =>
  withRoot(async (root, open) => {
    const a = await open("a", { writer: writer("machine-A") });
    const b = await open("b", { writer: writer("machine-B", "Bob") });
    const c = await open("c");
    await saveStoreCheckpoint(a, "Base", "test", design("base"));
    await importStoreHistory(b, exportStoreHistory(a));
    const local = await saveStoreCheckpoint(
      a,
      "Local",
      "test",
      design("local"),
    );
    const remote = await saveStoreCheckpoint(
      b,
      "Remote",
      "test",
      design("remote"),
    );
    await importStoreHistory(a, exportStoreHistory(b));
    const reviewed = (store) =>
      branchReview(storeRevisions(store), local.id).find(
        (r) => r.id === remote.id,
      ).reviewed;
    assert.equal(reviewed(a), false);
    await assert.rejects(
      () => reviewStoreBranch(a, remote.id, remote.id),
      /current version changed/,
    );
    const changes = exportStoreRecordedHistory(a).changes.length;
    await reviewStoreBranch(a, remote.id, local.id, {
      reviewer: "Alice",
      reason: "Retain local durability requirement",
    });
    assert.equal(readStoreIndex(a).id, local.id, "a review is not a merge");
    assert.equal(exportStoreRecordedHistory(a).changes.length, changes + 1);
    const archive = exportStoreHistory(a);
    await importStoreHistory(c, archive);
    assert.equal(reviewed(c), true);
    const record = storeRevisions(c).find((r) => r.id === remote.id)
      .reviewRecords[0];
    assert.equal(record.reason, "Retain local durability requirement");
    const bad = structuredClone(archive);
    bad.revisions[0].reviewedAgainst = ["f".repeat(64)];
    assert.throws(() => validateHistory(bad), /missing revision/);

    // Withdrawals on two machines merge; a stale archive cannot revive the review.
    await withdrawStoreBranchReview(a, record.id, local.id, {
      reviewer: "Alice",
      reason: "Durability changed",
    });
    await withdrawStoreBranchReview(c, record.id, local.id, {
      reviewer: "Carol",
      reason: "Availability changed",
    });
    await importStoreHistory(a, exportStoreHistory(c));
    await importStoreHistory(a, archive);
    assert.equal(reviewed(a), false);
    assert.deepEqual(
      storeWithdrawalHistory(a, record.id, 0, 50)
        .items.map((w) => w.reason)
        .sort(),
      ["Availability changed", "Durability changed"],
    );
    const ack = exportStoreRecordedHistory(a).records.filter(
      (r) => r.kind === "acknowledgement",
    );
    assert.equal(ack.length, 1);

    await reviewStoreBranch(a, remote.id, local.id, {
      reviewer: "Alice",
      reason: "ok",
    });
    assert.equal(reviewed(a), true);
    const newer = await saveStoreCheckpoint(
      b,
      "Remote follow-up",
      "test",
      design("more"),
    );
    await importStoreHistory(a, exportStoreHistory(b));
    assert.equal(
      branchReview(storeRevisions(a), local.id).find((r) => r.id === newer.id)
        .reviewed,
      false,
    );
  }));
