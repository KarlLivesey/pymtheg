// SPDX-License-Identifier: MIT
// Stored architecture: named versions, recovery drafts, search, read-only
// and legacy databases, and portable history.
import test from "node:test";
import assert from "node:assert/strict";
import { packedText, unpackText } from "../dist/storage/packed-text.js";
import {
  mkdtemp,
  mkdir,
  chmod,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { compactHistory } from "../dist/architecture/history-maintenance.js";
import { pruneHistory } from "../dist/architecture/history-prune.js";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { spawn, spawnSync } from "node:child_process";
import {
  closeArchitectureStore,
  exportStoreBundle,
  exportStoreHistory,
  importStoreHistory,
  openArchitectureStore,
  readStoreDocument,
  readStoreDraft,
  readStoreIndex,
  readStoreRevisionView,
  readStoreRowsView,
  adoptStoreDraft,
  saveStoreCheckpoint,
  saveStoreDraft,
  saveStorePreparedCheckpoint,
  searchStore,
  searchStorePage,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeIndexHeader,
  storeRecordSide,
  storeRevisions,
  storeStorageStats,
} from "../dist/architecture/store.js";
import {
  keptRetainedBytes,
  storedVersion,
  summedRetainedBytes,
} from "../dist/architecture/store-accounting.js";
import {
  migrateSchema,
  storedVersionOnOpen,
} from "../dist/architecture/store-open.js";
import {
  compareArchitecture,
  indexArchitecture,
} from "../dist/architecture/model.js";
import { openArchitectureWork, workIssues } from "../dist/architecture/work.js";
import { workPage } from "../dist/architecture/work-page.js";
import {
  assertViewMatchesIndex,
  changedPaths,
  planDocument,
  planRecord,
  recordEdits,
  sortedChanges,
  viewFixtures,
} from "./view-fixtures.ts";
import { indexResident } from "../dist/architecture/model.js";
import { overlayView } from "../dist/architecture/overlay-view.js";
import {
  mergeNative,
  nativeRecordsOfDocuments,
} from "../dist/architecture/native-records.js";
import {
  nativeRecordsOfRows,
  ownersReadHooks,
} from "../dist/architecture/native-rows.js";
import { factsRule } from "../dist/architecture/plan-rows.js";
import { planListing } from "../dist/architecture/plan-entity.js";
import { readsCode } from "../dist/architecture/plan-code.js";
import { nativePlanDocuments } from "../dist/architecture/import-merge.js";
import { indexRecordChanges } from "../dist/architecture/record-changes.js";
import {
  commitIndexChanges,
  commitIndexRecords,
  createRecordedHistory,
  indexRecords,
  recordChanges,
  triples,
} from "../dist/storage/recorded-history.js";
import {
  entitiesInIndexOrder,
  searchListingInIndexOrder,
  namedRevisions,
  planningRecordsFor,
} from "../dist/architecture/plan-entities.js";
import { prepareSave } from "../dist/architecture/prepared-save.js";
import { prepareHeadingIdentities } from "../dist/architecture/heading-identities.js";
import { prepareDesignSave } from "../dist/architecture/prepare-design.js";
import {
  planningIntegrityRegression,
  removedRecords,
} from "../dist/architecture/planning-integrity.js";
import { planRecordNameProblem } from "../dist/architecture/design-text.js";
import { architectureIndexVersion } from "../dist/architecture/schema.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { hash } from "../dist/shared/identity.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureRecordsPage } from "../dist/studio/service-architecture-records.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { overviewSummary } from "../dist/studio/service-revision-index.js";

const signal = new AbortController().signal;
const database = (root) => join(root, ".pymtheg/shared", "architecture.sqlite");
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-arch-store-")),
    open = [];
  const track = (x) => (open.push(x), x);
  try {
    await run(root, track);
  } finally {
    for (const x of open.reverse())
      await (x.close ? x.close() : closeArchitectureStore(x));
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
    let store = await openArchitectureStore(root);
    const a = await saveStoreCheckpoint(store, "Initial", "local", [
        catalogue,
        { path: "d.md", text: "Proposed" },
      ]),
      b = await saveStoreCheckpoint(store, "Accept", "local", [
        catalogue,
        { path: "d.md", text: "Accepted" },
      ]),
      named = await saveStoreCheckpoint(store, "Release review", "local", [
        catalogue,
        { path: "d.md", text: "Accepted" },
      ]),
      reopened = await saveStoreCheckpoint(store, "Reopen", "local", [
        catalogue,
        { path: "d.md", text: "Proposed" },
      ]);
    assert.notEqual(named.id, b.id, "a new name is a new version");
    assert.equal(named.snapshotHash, b.snapshotHash);
    assert.notEqual(reopened.id, a.id);
    closeArchitectureStore(store);
    store = await openArchitectureStore(root);
    try {
      assert.equal(readStoreIndex(store).id, reopened.id);
      // The active snapshot was also saved under the initial checkpoint.
      assert.equal((await readStoreRevisionView(store, a.id)).id, a.id);
      assert.equal(storeRevisions(store)[0].label, "Reopen");
      assert.deepEqual(
        new Set(storeRevisions(store).map((r) => r.label)),
        new Set(["Reopen", "Release review", "Accept", "Initial"]),
      );
      assert.equal(
        readStoreDocument(store, a.id, "catalogue.json").text,
        catalogue.text,
      );
      assert.equal(readStoreDocument(store, b.id, "d.md").text, "Accepted");
      const exported = exportStoreBundle(store, a.id);
      assert.equal(exported.documents.length, 2);
      // The export is the caller's own: reordering it changes no later read.
      const order = exported.index.entities.map((e) => e.id);
      exported.index.entities.reverse();
      assert.deepEqual(
        exportStoreBundle(store, a.id).index.entities.map((e) => e.id),
        order,
      );
      // The active revision's view reads its native plan records from the
      // rows, and answers as the whole index of its documents does; one
      // kept after the rows moved on still answers its own revision.
      const views = [];
      for (const [name, documents] of Object.entries(viewFixtures())) {
        await saveStoreCheckpoint(store, name, "local", documents);
        const view = await readStoreRowsView(store);
        // The revision's whole index, read back as the store reads it: its
        // documents in path order.
        const index = indexArchitecture(
          [...documents].sort((x, y) => (x.path < y.path ? -1 : 1)),
        );
        assert.equal(view.nativeRows, true, name);
        assertViewMatchesIndex(view, index, `${name} (rows)`);
        assert.deepEqual(view.measurements, index.measurements, name);
        const planning = planningRecordsFor(store, view);
        for (const e of index.entities.filter((x) => x.planning))
          assert.deepEqual(
            planning.get(e.id),
            index.entities.find((x) => x.id === e.id),
            `${name}: planning record ${e.id}`,
          );
        // The records naming earlier revisions, read from the rows' few
        // that could, name what the whole pass finds.
        const named = (records) =>
          [...records]
            .map((e) => [e.id, namedRevisions(e)])
            .filter(([, revisions]) => revisions.length);
        for (const records of [planning, planningRecordsFor(null, index)])
          assert.deepEqual(
            named(records.naming()),
            named(records.each()),
            `${name}: records naming revisions`,
          );
        if (name === "plan")
          assert.deepEqual(
            named(planning.each()).map(([id]) => id),
            ["plan:R5", "plan:R7"],
          );
        // …and many of them read together, from the rows and the index.
        const asked = [
          ...index.entities.filter((x) => x.planning).map((x) => x.id),
          "plan:Absent",
        ];
        for (const records of [planning, planningRecordsFor(null, index)])
          assert.deepEqual(
            records.getMany(asked),
            new Map(asked.map((id) => [id, records.get(id)])),
            `${name}: planning records together`,
          );
        // The records page lists, from the rows' view, what it lists from
        // the whole index: every record in the index's order.
        assert.deepEqual(
          [...entitiesInIndexOrder(view, planning)],
          [...entitiesInIndexOrder(index, planningRecordsFor(null, index))],
          `${name}: records in index order`,
        );
        // …each a listing (no hashes) as the records page reads it.
        const listed = (e) => {
          const copy = { ...e };
          for (const field of [
            "contentHash",
            "reviewHash",
            "relationshipHash",
            "linkHash",
          ])
            delete copy[field];
          return copy;
        };
        assert.deepEqual(
          [...searchListingInIndexOrder(view, planning)].map(listed),
          [...entitiesInIndexOrder(index, planningRecordsFor(null, index))].map(
            listed,
          ),
          `${name}: listed records in index order`,
        );
        // …and the content listing a comparison walks: each record without
        // its other hashes and search text.
        const content = (e) => {
          const copy = { ...e };
          for (const field of [
            "reviewHash",
            "relationshipHash",
            "linkHash",
            "searchText",
          ])
            delete copy[field];
          return copy;
        };
        assert.deepEqual(
          [...view.contentListing()].map(content),
          [...view.entities()].map(content),
          `${name}: content listing`,
        );
        // …and the records of some IDs (every third, duplicates kept), in
        // index order, as the work page reads an earlier revision's targets.
        const some = new Set(
          [...view.entities()].filter((_, i) => i % 3 === 0).map((e) => e.id),
        );
        assert.deepEqual(
          [...view.entitiesWithIds(some)],
          [...view.entities()].filter((e) => some.has(e.id)),
          `${name}: records of some IDs`,
        );
        // The overview's summary and index, from the rows' view, are the
        // whole index's (its documents in path order, as a fresh read
        // lists them; the save's cached index keeps their saved order).
        const { id, snapshotHash } = readStoreIndex(store);
        assert.deepEqual(
          [overviewSummary(view), storeIndexHeader(store, view)],
          [
            overviewSummary(index),
            { ...index, id, snapshotHash, entities: [], edges: [] },
          ],
          `${name}: overview`,
        );
        // The work list and comparisons, both ways with the revision before,
        // answer from the rows' view as from the whole index.
        const previous = views.at(-1)?.[2] ?? index;
        const bothWays = (one, other) => [
          compareArchitecture(one, other),
          compareArchitecture(other, one),
        ];
        assert.deepEqual(
          [
            openArchitectureWork(view, new Map(), documents, planning),
            ...bothWays(view, previous),
          ],
          [
            openArchitectureWork(index, new Map(), documents),
            ...bothWays(index, previous),
          ],
          `${name}: work and compare`,
        );
        // Its pages, counted from the documents' work summaries where they
        // hold (only the records they leave to the walk read), are the whole
        // walk's: the total, each kind's count and advice, and the pages.
        const items = [...workIssues(view, new Map(), documents, planning)];
        if (name === "work")
          assert.deepEqual(
            items.filter((i) => i.block).map((i) => i.count),
            [5, 2],
            name,
          );
        if (name === "forked") assert.ok(!items.some((i) => i.block), name);
        for (const [offset, limit] of [
          [0, 2],
          [1, 3],
          [3, 1000],
        ])
          assert.deepEqual(
            workPage(
              workIssues(view, new Map(), documents, planning),
              offset,
              limit,
            ),
            workPage(workIssues(index, new Map(), documents), offset, limit),
            `${name}: work page from ${offset}`,
          );
        // Studio compares with the revision before read as a side of it
        // (`readStoreRevisionView`), as with its whole index.
        if (views.length) {
          const side = await readStoreRevisionView(store, views.at(-1)[1].id);
          assert.deepEqual(
            [compareArchitecture(view, side), compareArchitecture(side, view)],
            [
              compareArchitecture(index, previous),
              compareArchitecture(previous, index),
            ],
            `${name}: compare with the revision before as a side`,
          );
        }
        views.push([name, view, index]);
      }
      for (const [name, view, index] of views.slice(0, -1))
        assertViewMatchesIndex(view, index, `${name} (kept)`);
      // What reading each plan document gave is kept beside the rows, under
      // the rows' own rule; facts read at another content (a document an
      // older version changed) are not used, and the next save keeps them
      // again.
      {
        const [name, , index] = views.at(-1);
        const facts = () =>
          store.db
            .prepare("SELECT document, hash FROM plan_documents ORDER BY 1")
            .all()
            .map((r) => `${r.document} ${r.hash}`);
        const kept = facts();
        assert.ok(kept.length, name);
        store.db.exec(
          "UPDATE plan_documents SET hash = 'stale', exact_numbers = 7",
        );
        store.views.clear();
        assertViewMatchesIndex(
          await readStoreRowsView(store),
          index,
          `${name} (stale facts)`,
        );
        await saveStoreCheckpoint(
          store,
          "Facts again",
          "local",
          viewFixtures()[name],
        );
        assert.deepEqual(facts(), kept, name);
        assert.equal(
          store.db
            .prepare("SELECT value FROM meta WHERE key = 'plan_rows_rule'")
            .get().value,
          "8",
        );
        // Each row keeps its status, what it requires and its owner as SQLite
        // reads them from the body the index reads.
        assert.equal(
          store.db
            .prepare(
              "SELECT COUNT(*) AS n FROM plan_records WHERE status IS NOT json_extract(COALESCE(exact, body), '$.status') OR requires IS NOT json_extract(COALESCE(exact, body), '$.requires') OR owner IS NOT json_extract(COALESCE(exact, body), '$.owner')",
            )
            .get().n,
          0,
        );
        // And what reads of every record take from it: its listing's status
        // and planning fields, whether it names a revision, and whether its
        // body holds a location.
        for (const row of store.db
          .prepare(
            "SELECT document, position, COALESCE(exact, body) AS read, work_facts, names_revision, located, json_extract(body, '$.location') IS NOT NULL AS has FROM plan_records",
          )
          .all()) {
          const listing = planListing(
            JSON.parse(row.read),
            row.document,
            row.position,
          );
          assert.deepEqual(
            [JSON.parse(row.work_facts), row.names_revision, row.located],
            [
              JSON.parse(
                JSON.stringify({
                  id: listing.id.slice("plan:".length),
                  kind: listing.kind,
                  status: listing.status,
                  planning: listing.planning,
                }),
              ),
              namedRevisions(listing).length ? 1 : 0,
              row.has,
            ],
          );
        }
      }
      // A large text is stored in chunks: the rows' view takes its size in
      // UTF-8 bytes from them, unread, as reading it gives.
      await saveStoreCheckpoint(store, "Large", "local", [
        {
          path: "large.md",
          text:
            "# Große Überschrift\n" + "Zeile äöü — 😀 mit Text\n".repeat(5000),
        },
        planDocument("architecture/plan.json", [
          planRecord("R1", { title: "Located", location: { path: "src" } }),
        ]),
      ]);
      {
        // A planned location, kept by the rows, makes the plan read code.
        assert.equal(readsCode(store.db), true);
        const view = await readStoreRowsView(store);
        const whole = readStoreIndex(store);
        assert.equal(view.nativeRows, true);
        assert.deepEqual(
          [view.documents, view.measurements],
          [whole.documents, whole.measurements],
        );
        // A writer of an earlier rule committing just as a read finds the
        // rows fresh: the read decides in the transaction it reads in, so
        // it reads the rule it decided on, or the bodies, never the other
        // writer's rows as this rule's.
        const records = planningRecordsFor(store, view);
        const listed = [...records.workOfDocument("architecture/plan.json")];
        const other = new DatabaseSync(store.db.location());
        other.exec("PRAGMA busy_timeout = 0");
        const get = StatementSync.prototype.get;
        let armed = false;
        StatementSync.prototype.get = function (...args) {
          const row = get.apply(this, args);
          if (armed && args[0] === "plan_rows_rule") {
            armed = false;
            try {
              other.exec(
                "BEGIN IMMEDIATE; UPDATE plan_records SET work_facts = NULL, names_revision = NULL, located = NULL; UPDATE meta SET value = '7' WHERE key = 'plan_rows_rule'; COMMIT",
              );
            } catch {
              if (other.isTransaction) other.exec("ROLLBACK");
            }
          }
          return row;
        };
        try {
          armed = true;
          assert.equal(readsCode(store.db), true);
          armed = true;
          assert.deepEqual(
            [...records.workOfDocument("architecture/plan.json")],
            listed,
          );
          assert.equal(readsCode(store.db), true);
        } finally {
          StatementSync.prototype.get = get;
          other.close();
        }
      }
      // A plan whose schema value is spelled with an escape (`\/`) has rows:
      // its rows' view answers as the whole index of its documents does.
      {
        const plan = planDocument("architecture/plan.json", [
          planRecord("R1", { title: "First" }),
          planRecord("R2", { title: "Second", parent: "plan:R1" }),
        ]);
        const documents = [
          { path: "notes.md", text: "# Notes\n" },
          {
            ...plan,
            text: plan.text.replace("pymtheg.plan/v1", "pymtheg.plan\\/v1"),
          },
        ];
        assert.ok(documents[1].text.includes("pymtheg.plan\\/v1"));
        await saveStoreCheckpoint(store, "Escaped schema", "local", documents);
        const view = await readStoreRowsView(store);
        assert.equal(view.nativeRows, true);
        assertViewMatchesIndex(
          view,
          indexArchitecture(
            [...documents].sort((x, y) => (x.path < y.path ? -1 : 1)),
          ),
          "escaped schema (rows)",
        );
        assert.equal([...view.entities()].filter((e) => e.planning).length, 2);
      }
      // An earlier version that saves a revision without such a plan leaves
      // the plan's facts (and rows of its own rule): the next writable open
      // rebuilds the rows without them, and the revision that still holds
      // the plan, read as a side, shows its records.
      {
        const other = await mkdtemp(join(tmpdir(), "pym-facts-"));
        let earlier = await openArchitectureStore(other);
        try {
          const plan = planDocument("architecture/plan.json", [
            planRecord("R1", { title: "First" }),
          ]);
          const escaped = {
            ...plan,
            text: plan.text.replace("pymtheg.plan/v1", "pymtheg.plan\\/v1"),
          };
          const notes = { path: "notes.md", text: "# Notes\n" };
          const held = await saveStoreCheckpoint(earlier, "Plan", "local", [
            notes,
            escaped,
          ]);
          const { hash } = earlier.db
            .prepare("SELECT hash FROM plan_documents WHERE document = ?")
            .get(escaped.path);
          await saveStoreCheckpoint(earlier, "No plan", "local", [notes]);
          earlier.db
            .prepare(
              "INSERT INTO plan_documents VALUES (?, ?, '1', 0) ON CONFLICT (document) DO UPDATE SET hash = excluded.hash",
            )
            .run(escaped.path, hash);
          earlier.db.exec(
            "UPDATE meta SET value = '4' WHERE key = 'plan_rows_rule'",
          );
          closeArchitectureStore(earlier);
          earlier = await openArchitectureStore(other);
          const side = await readStoreRevisionView(earlier, held.id);
          assert.deepEqual(
            [...side.entities()].filter((e) => e.planning).map((e) => e.id),
            ["plan:R1"],
          );
        } finally {
          closeArchitectureStore(earlier);
          await rm(other, { recursive: true, force: true });
        }
      }
      // A store whose texts are UTF-16 gives no UTF-8 sizes from them: its
      // documents are read, so their sizes are a whole read's.
      {
        const other = await mkdtemp(join(tmpdir(), "pym-utf16-"));
        try {
          await mkdir(join(other, ".pymtheg/shared"), { recursive: true });
          const db = new DatabaseSync(database(other));
          db.exec(
            "PRAGMA encoding = 'UTF-16le'; CREATE TABLE t(x); DROP TABLE t;",
          );
          db.close();
          const wide = await openArchitectureStore(other);
          try {
            await saveStoreCheckpoint(wide, "UTF-16", "local", [
              { path: "notes.md", text: "äöü — 😀\n" },
              planDocument("architecture/plan.json", [planRecord("R1")]),
            ]);
            assert.deepEqual(
              (await readStoreRowsView(wide)).documents,
              readStoreIndex(wide).documents,
            );
          } finally {
            closeArchitectureStore(wide);
          }
        } finally {
          await rm(other, { recursive: true, force: true });
        }
      }
      // A save's changed records, with the native records of the pages it
      // left alone read from the rows, are those the whole indexes differ by.
      const inPathOrder = (documents) =>
        [...documents].sort((x, y) => (x.path < y.path ? -1 : 1));
      const nativeOf = (documents) =>
        nativePlanDocuments(
          documents.map((d) => d.path),
          () => documents.find((d) => d.path === ".pymtheg-sources.json")?.text,
        );
      const sideOf = (documents, native) => {
        const resident = indexResident(documents, native);
        return { view: overlayView(resident, native), resident, native };
      };
      for (const [name, edited, saved] of recordEdits()) {
        await saveStoreCheckpoint(store, name, "local", edited);
        const [head, next] = [edited, saved].map(inPathOrder);
        const changed = changedPaths(head, next);
        const nextNative = nativeOf(next);
        const nextSide = sideOf(
          next,
          mergeNative(
            nativeRecordsOfRows(
              store.db,
              nextNative.filter((p) => !changed.has(p)),
            ),
            nativeRecordsOfDocuments(
              next,
              new Set(nextNative.filter((p) => changed.has(p))),
            ),
            next.map((d) => d.path),
          ),
        );
        assertViewMatchesIndex(nextSide.view, indexArchitecture(next), name);
        assert.deepEqual(
          sortedChanges(
            indexRecordChanges(
              sideOf(head, nativeRecordsOfRows(store.db, nativeOf(head))),
              nextSide,
              changed,
            ),
          ),
          sortedChanges(
            recordChanges(
              indexRecords(indexArchitecture(head)),
              indexRecords(indexArchitecture(next)),
            ),
          ),
          `${name} (rows)`,
        );
      }
      // A document's owners are kept by the hash of the text they were read
      // from: a writer committing just before they are read (owner Alice
      // to Bob) leaves Bob kept under Bob's text, and another store holding
      // Alice's text still reads Alice.
      {
        const dir = await mkdtemp(join(tmpdir(), "pymtheg-owners-"));
        const path = "architecture/plan.json";
        const [alice, bob] = ["alice", "bob"].map(
          (name) => `${name}-${Math.random()}`,
        );
        const put = (db, owner, hash) => {
          db.exec(
            "CREATE TABLE IF NOT EXISTS plan_records (document TEXT, position INTEGER, id TEXT, kind TEXT, title TEXT, parent TEXT, location TEXT, body TEXT, exact TEXT); CREATE TABLE IF NOT EXISTS plan_documents (document TEXT PRIMARY KEY, hash TEXT, rule TEXT, exact_numbers INTEGER); CREATE TABLE IF NOT EXISTS plan_record_links (document TEXT, position INTEGER, ordinal INTEGER, source TEXT, kind TEXT, target TEXT); DELETE FROM plan_records; DELETE FROM plan_documents;",
          );
          db.prepare(
            "INSERT INTO plan_records VALUES (?, 0, 'R1', 'requirement', 'R', NULL, NULL, ?, NULL)",
          ).run(path, JSON.stringify({ id: "R1", owner }));
          db.prepare("INSERT INTO plan_documents VALUES (?, ?, ?, 0)").run(
            path,
            hash,
            factsRule,
          );
        };
        const open = (file) => new DatabaseSync(join(dir, file));
        const reader = open("a.sqlite"),
          writer = open("a.sqlite"),
          other = open("b.sqlite");
        put(writer, "Alice", alice);
        put(other, "Alice", alice);
        ownersReadHooks.beforeRead = () => {
          ownersReadHooks.beforeRead = () => {};
          put(writer, "Bob", bob);
        };
        try {
          assert.deepEqual(
            [
              [...nativeRecordsOfRows(reader, [path]).owners()],
              [...nativeRecordsOfRows(other, [path]).owners()],
            ],
            [["Bob"], ["Alice"]],
          );
        } finally {
          ownersReadHooks.beforeRead = () => {};
          for (const db of [reader, writer, other]) db.close();
          await rm(dir, { recursive: true, force: true });
        }
      }
      // Saved through the save itself (prepared-save.ts) over a head whose
      // records the store holds: its checks refuse as the whole designs'
      // do, and the records it leaves are those of the whole next design.
      const heldRecords = () =>
        store.db
          .prepare(
            "SELECT kind, key, hash FROM shared_record_ids WHERE kind IN ('document','entity','link') AND hash IS NOT NULL",
          )
          .all()
          .map((r) => `${r.kind} ${r.key} ${r.hash}`)
          .sort();
      const recordsOfDesign = (documents) => {
        const first = new Map();
        for (const [kind, key, digest] of triples(
          indexRecords(indexArchitecture(documents)),
        ))
          if (!first.has(kind + key))
            first.set(kind + key, `${kind} ${key} ${digest}`);
        return [...first.values()].sort();
      };
      let keptSides = 0;
      for (const [at, [name, edited, saved]] of recordEdits().entries()) {
        const [head, next] = [edited, saved].map(inPathOrder);
        await saveStoreCheckpoint(store, `${name} head`, "local", head);
        // Every other save finds the store not holding the head's records
        // (another write since), and commits every record.
        if (at % 2)
          store.db.exec("DELETE FROM meta WHERE key = 'index_records'");
        const active = storeActiveRevisionId(store);
        const prepared = prepareSave(store, active, saved);
        const [before, after] = [head, next].map((d) => indexArchitecture(d));
        assert.deepEqual(
          [
            prepared.regression,
            [...prepared.removed].sort(),
            prepared.nameProblem,
          ],
          [
            planningIntegrityRegression(before, after),
            removedRecords(before, after).sort(),
            planRecordNameProblem(after.entities, next),
          ],
          `${name} (save)`,
        );
        if (prepared.regression) continue;
        await saveStorePreparedCheckpoint(
          store,
          name,
          "local",
          saved,
          prepared,
          active,
        );
        assert.deepEqual(
          heldRecords(),
          recordsOfDesign(next),
          `${name} (recorded)`,
        );
        // The saved revision's side, when kept from the index the save
        // prepared, is the one reading it from the rows makes.
        const savedId = storeActiveRevisionId(store);
        const kept = store.views.get(savedId);
        if (!kept) continue;
        keptSides++;
        store.views.clear();
        const sideOf = ({ resident, view }) => [
          resident,
          view.documents,
          view.warnings,
          [...view.entities()],
          [...view.edges()],
        ];
        assert.deepEqual(
          sideOf(kept),
          sideOf(storeRecordSide(store, savedId).side),
          `${name} (side)`,
        );
      }
      assert.ok(keptSides > 0, "a saved revision's side is kept");
      // Heading identities prepared from the documents other than the
      // native plan's, with the headings the plans link to found apart, are
      // those preparing every document gives. A linked heading moves to a
      // new document beside other text (a move candidate, linked or not):
      // its link kept in a plan the save leaves alone, dropped or added in
      // the same save; and a candidate an earlier save recorded as linked,
      // its link kept or dropped by a later save (its heading is gone from
      // the head: only the record of candidates names it); and a plan edit
      // once the only Markdown is gone, whose registry still reserves its
      // headings' identities. Through the save's own prepare.
      const registryPath = ".pymtheg-heading-identities.json";
      const linkedPlan = inPathOrder(viewFixtures().plan);
      const unlink = (documents) =>
        documents.map((d) => {
          if (d.path !== "architecture/plan.json") return d;
          const plan = JSON.parse(d.text);
          for (const item of plan.items)
            item.links = item.links.filter((l) => l.kind !== "supports");
          return { ...d, text: JSON.stringify(plan) };
        });
      const moved = (documents) =>
        inPathOrder([
          ...documents.filter((d) => d.path !== "REQ.md"),
          {
            path: "docs/REQ2.md",
            text: "# Requirements, again\n\n## Login\n\nUsers sign in.\n",
          },
        ]);
      const recorded = prepareHeadingIdentities(linkedPlan, moved(linkedPlan));
      const identified = prepareHeadingIdentities(linkedPlan, linkedPlan);
      const markdownGone = prepareHeadingIdentities(
        identified,
        identified.filter((d) => d.path !== "REQ.md"),
      );
      for (const [name, head, next, linked] of [
        ["link kept", linkedPlan, moved(linkedPlan), true],
        ["link dropped", linkedPlan, moved(unlink(linkedPlan)), false],
        ["link added", unlink(linkedPlan), moved(linkedPlan), true],
        [
          "recorded link kept",
          recorded,
          inPathOrder([...recorded, { path: "notes.md", text: "Notes" }]),
          true,
        ],
        ["recorded link dropped", recorded, unlink(recorded), false],
        ["Markdown gone", markdownGone, unlink(markdownGone), false],
      ]) {
        await saveStoreCheckpoint(store, name, "local", head);
        const active = storeActiveRevisionId(store);
        const { documents } = prepareDesignSave(
          store,
          active,
          head,
          next,
          signal,
        );
        assert.deepEqual(
          documents,
          prepareHeadingIdentities(head, next),
          `${name}: heading identities`,
        );
        const registry = documents.find((d) => d.path === registryPath);
        if (name === "Markdown gone") assert.match(registry.text, /REQ\.md/);
        assert.equal(
          /"linked": true/.test(registry?.text ?? ""),
          linked,
          `${name}: linked candidate`,
        );
      }
      // A revision saved with its documents out of path order (a note, then
      // two catalogues naming owners) holds records that order placed; a
      // later save compares with the head read back by path, so it commits
      // every record rather than changes over records the store lacks.
      const catalogueOf = (path, owner) => ({
        path,
        text: JSON.stringify({
          types: { [owner]: { number: 1, owner } },
          functions: [],
        }),
      });
      const design = (note) => [
        { path: "notes.md", text: note },
        catalogueOf("z.json", "zed"),
        catalogueOf("a.json", "ay"),
      ];
      await saveStoreCheckpoint(store, "Imports", "local", design("Notes"));
      const [headRecords, nextRecords] = ["Notes", "Edited notes"].map((note) =>
        indexRecords(indexArchitecture(inPathOrder(design(note)))),
      );
      const { snapshot } = store.db
        .prepare(
          "SELECT snapshot FROM checkpoints WHERE id = (SELECT value FROM meta WHERE key = 'active')",
        )
        .get();
      const committed = (delta) => {
        const copy = join(root, `delta-${delta}.sqlite`);
        store.db.exec(`VACUUM INTO '${copy}'`);
        const db = new DatabaseSync(copy);
        const history = createRecordedHistory(
          db,
          {
            origin: { machine: "m", actor: "a", author: "x" },
            now: () => "2026-12-08T00:00:00.000Z",
          },
          () => {},
        );
        const time = "2026-12-08T00:00:00.000Z";
        db.exec("BEGIN");
        if (delta)
          commitIndexChanges(
            history,
            recordChanges(headRecords, nextRecords),
            snapshot,
            () => triples(nextRecords),
            inPathOrder(design("")).map((d) => d.path),
            "next",
            "next",
            time,
          );
        else commitIndexRecords(history, nextRecords, "next", "next", time);
        db.exec("COMMIT");
        const held = db
          .prepare(
            "SELECT kind, key, hash FROM shared_record_ids WHERE kind IN ('document','entity','link') AND hash IS NOT NULL ORDER BY kind, key",
          )
          .all();
        db.close();
        return held;
      };
      assert.deepEqual(committed(true), committed(false));
      // Another process commits after a read checked that the rows hold its
      // revision, before the rows are read: the view and a planning reader
      // still answer their own revision.
      const plan = (title) => [
        planDocument("architecture/plan.json", [planRecord("R1", { title })]),
      ];
      await saveStoreCheckpoint(store, "Before", "local", plan("Before"));
      const saveAfter = () => {
        const child = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `const s=await import(process.argv[1]);const store=await s.openArchitectureStore(process.argv[2]);await s.saveStoreCheckpoint(store,"After","local",JSON.parse(process.argv[3]));s.closeArchitectureStore(store);`,
            new URL("../dist/architecture/store.js", import.meta.url).href,
            root,
            JSON.stringify(plan("After")),
          ],
          { encoding: "utf8" },
        );
        assert.equal(child.status, 0, child.stderr);
      };
      // The commit, at the boundary before the rows' first lookup by ID.
      let between;
      const prepare = store.db.prepare;
      store.db.prepare = function (sql) {
        const statement = prepare.call(this, sql);
        if (!/plan_records(?: WHERE id = \?|\.id = asked\.value)/.test(sql))
          return statement;
        const all = statement.all;
        statement.all = (...args) => {
          const commit = between;
          between = undefined;
          commit?.();
          return all.apply(statement, args);
        };
        return statement;
      };
      try {
        const held = await readStoreRowsView(store);
        const planning = planningRecordsFor(store, held);
        assert.equal(planning.get("plan:R1").name, "Before");
        between = saveAfter;
        assert.equal(held.entity("plan:R1").name, "Before");
        assert.equal(between, undefined, "the commit came between");
        assert.equal(planning.get("plan:R1").name, "Before");
        assert.equal(
          (await readStoreRowsView(store)).entity("plan:R1").name,
          "After",
        );
      } finally {
        delete store.db.prepare;
      }
      // A view of a revision the rows left, read while a save that reopens
      // it is in progress and again once that save rolls back, answers its
      // own revision both times.
      await saveStoreCheckpoint(store, "Before", "local", plan("Before"));
      const kept = await readStoreRowsView(store);
      assert.equal(kept.entity("plan:R1").name, "Before");
      const other = await openArchitectureStore(root);
      await saveStoreCheckpoint(other, "Second", "local", plan("Second"));
      closeArchitectureStore(other);
      await assert.rejects(
        saveStoreCheckpoint(
          store,
          "Reopen",
          "local",
          plan("Before"),
          undefined,
          undefined,
          {
            inTransaction: () => {
              assert.equal(kept.entity("plan:R1").name, "Before");
              throw Error("Rolled back");
            },
          },
        ),
        /Rolled back/,
      );
      assert.equal(kept.entity("plan:R1").name, "Before");
    } finally {
      closeArchitectureStore(store);
    }
  }));

test("a recovery draft survives restart and refuses a competing session", () =>
  inRoot(async (root, track) => {
    let first = await openArchitectureStore(root);
    const second = track(await openArchitectureStore(root));
    const draft = {
      kind: "document",
      baseRevision: "",
      label: "Draft",
      document: { path: "", text: "An unfinished decision" },
    };
    assert.equal((await saveStoreDraft(first, 0, draft)).version, 1);
    await assert.rejects(
      () => saveStoreDraft(second, 0, draft),
      /another session/,
    );
    closeArchitectureStore(first);
    first = track(await openArchitectureStore(root));
    assert.equal(
      readStoreDraft(first).draft.document.text,
      "An unfinished decision",
    );
    assert.equal((await saveStoreDraft(first, 1, null)).draft, null);
    // A store write under the write lock that does not commit its own
    // transaction is refused, never silently dropped or kept open.
    const { beginImmediate, withWriteLock } = await import(
      "../dist/storage/write-lock.js"
    );
    const probe = (n) =>
      first.db.exec(`INSERT INTO meta VALUES('lock-probe-${n}','1')`);
    for (const [n, write] of [
      [1, () => probe(1)],
      [2, () => (beginImmediate(first.db), probe(2))],
    ]) {
      await assert.rejects(
        withWriteLock(first.db, write),
        /did not commit its own transaction/,
      );
      assert.equal(first.db.isTransaction, false);
      assert.equal(
        first.db
          .prepare("SELECT value FROM meta WHERE key=?")
          .get(`lock-probe-${n}`),
        undefined,
      );
    }
    // Each Studio tab keeps its own draft: tab B saves beside tab A, and
    // is only offered A's draft, which it can take over in one move.
    assert.equal(
      (await saveStoreDraft(first, 0, draft, undefined, "tabA")).version,
      1,
    );
    const b = readStoreDraft(second, "tabB");
    assert.deepEqual(
      [b.version, b.draft, b.elsewhere?.tab, b.elsewhere?.version],
      [0, null, "tabA", 1],
    );
    const other = { ...draft, label: "Tab B's own" };
    assert.equal(
      (await saveStoreDraft(second, 0, other, undefined, "tabB")).version,
      1,
    );
    // An own draft is never replaced by another's.
    await assert.rejects(
      () => adoptStoreDraft(second, "tabB", 1, "tabA", 1),
      /another session/,
    );
    await saveStoreDraft(second, 1, null, undefined, "tabB");
    const taken = await adoptStoreDraft(second, "tabB", 2, "tabA", 1);
    assert.equal(taken.draft.label, "Draft");
    assert.deepEqual(
      [
        readStoreDraft(first, "tabA").draft,
        readStoreDraft(first, "tabB").version,
      ],
      [null, 3],
    );
  }));

test("search is case-insensitive for Unicode and hides internal registry files", () =>
  inRoot(async (root, track) => {
    const store = track(await openArchitectureStore(root));
    const index = await saveStoreCheckpoint(store, "Docs", "test", [
      {
        path: "decision.md",
        text: "CAFÉ policy: retain résumé fields. Searchneedle.",
      },
      { path: "notes.md", text: "İ".repeat(100) + "Outcome" },
      ...Array.from({ length: 105 }, (_, i) => ({
        path: `.pymtheg-imported-${i}.json`,
        text: '{"searchneedle":"metadata"}',
      })),
    ]);
    for (const query of ["café", "RÉSUMÉ", "searchneedle"])
      assert.deepEqual(
        searchStore(store, index.id, query).map((d) => d.path),
        ["decision.md"],
        query,
      );
    assert.match(searchStore(store, index.id, "outcome")[0].snippet, /Outcome/);
    // A match whose stored text no longer has its hash is refused, not
    // shown; so is a revision missing a document row its save recorded.
    const later = await saveStoreCheckpoint(store, "Later", "test", [
      { path: "kept.md", text: "Kept text" },
      { path: "gone.md", text: "Gone text" },
    ]);
    // A small edit stores a row for each document it changed or removed,
    // not one for every document, and each revision still lists its own.
    const stored = () =>
      store.db.prepare("SELECT count(*) AS n FROM document_list_rows").get().n;
    const many = Array.from({ length: 100 }, (_, i) => ({
      path: `many/${i}.md`,
      text: `Part ${i}`,
    }));
    const base = await saveStoreCheckpoint(store, "Many", "test", many);
    const listed = storeDocumentHashes(store, base.id);
    const rows = stored();
    const small = await saveStoreCheckpoint(store, "Small edit", "test", [
      { path: "many/0.md", text: "Edited" },
      ...many.slice(1, -1),
    ]);
    assert.equal(stored() - rows, 2);
    assert.deepEqual(storeDocumentHashes(store, base.id), listed);
    const expected = new Map(listed).set("many/0.md", hash("Edited"));
    expected.delete("many/99.md");
    assert.deepEqual(storeDocumentHashes(store, small.id), expected);
    // Damage the first result between pages without changing its hash.
    await readStoreRevisionView(store, index.id);
    const first = searchStorePage(store, index.id, ".md", 0, 1);
    assert.equal(first.nextOffset, 1);
    store.db
      .prepare("UPDATE blobs SET text = ? WHERE hash = ?")
      .run(
        "CAFÉ policy: altered. Searchneedle.",
        hash("CAFÉ policy: retain résumé fields. Searchneedle."),
      );
    await assert.rejects(
      readStoreRevisionView(store, index.id),
      /Stored architecture document is corrupt/,
    );
    assert.throws(
      () => searchStorePage(store, index.id, ".md", first.nextOffset, 1),
      /Stored architecture document is corrupt/,
    );
    assert.throws(
      () => searchStore(store, index.id, "searchneedle"),
      /Stored architecture document is corrupt/,
    );
    store.db
      .prepare(
        "DELETE FROM document_list_rows WHERE path = 'gone.md' AND list = (SELECT base FROM document_lists WHERE revision = (SELECT snapshot FROM checkpoints WHERE id = ?))",
      )
      .run(later.id);
    assert.throws(
      () => searchStore(store, later.id, "kept"),
      /Stored architecture document identity mismatch/,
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
    // A disk that fills during the upgrade: the cause is reported, nothing
    // is changed, and the open below succeeds.
    const old = await readFile(database(root));
    db.exec("PRAGMA max_page_count=1");
    assert.throws(
      () => migrateSchema(db, storedVersionOnOpen(db)),
      /project volume is full\. Nothing was changed\./,
    );
    db.close();
    assert.deepEqual(await readFile(database(root)), old);
    const store = track(await openArchitectureStore(root));
    assert.equal(readStoreIndex(store).id, index.id);
    assert.equal(readStoreIndex(store).indexVersion, architectureIndexVersion);
    assert.equal(readStoreDraft(store).draft.baseRevision, index.id);
    // One that fills during a save; the saves below succeed.
    const { max_page_count: pages } = store.db
      .prepare("PRAGMA max_page_count")
      .get();
    store.db.exec("PRAGMA max_page_count=1");
    const held = readStoreDraft(store);
    const document = { path: "new.md", text: randomBytes(1e5).toString("hex") };
    await assert.rejects(
      () => saveStoreDraft(store, held.version, { ...held.draft, document }),
      /project volume is full\. The write that ran out of space was undone\./,
    );
    store.db.exec(`PRAGMA max_page_count=${pages}`);
    assert.deepEqual(readStoreDraft(store), held);
    assert.equal(
      readStoreDocument(store, index.id, "design.md").text,
      "Legacy design",
    );
    assert.notEqual(
      (await saveStoreCheckpoint(store, "New checkpoint", "legacy", [doc])).id,
      index.id,
    );
    assert.equal(storeRevisions(store).length, 2);
  }));

test("read-only browsing of an outdated database changes no bytes or permissions", () =>
  inRoot(async (root) => {
    let store = await openArchitectureStore(root);
    const docs = [{ path: "notes.md", text: "A retained decision" }],
      index = await saveStoreCheckpoint(store, "Legacy", "test", docs);
    closeArchitectureStore(store);
    const db = new DatabaseSync(database(root));
    db.prepare("UPDATE revisions SET index_json=?").run(
      JSON.stringify({ ...index, indexVersion: 3 }),
    );
    // Written before plan documents' facts were kept.
    db.exec("DROP TABLE plan_documents");
    db.close();
    await chmod(database(root), 0o444);
    await chmod(join(root, ".pymtheg/shared"), 0o555);
    const before = await readFile(database(root)),
      mode = (await stat(database(root))).mode;
    store = await openArchitectureStore(root, { readOnly: true });
    assert.equal(readStoreIndex(store).indexVersion, architectureIndexVersion);
    assert.equal((await readStoreRowsView(store)).id, index.id);
    assert.equal(searchStore(store, index.id, "retained").length, 1);
    await assert.rejects(
      () => saveStoreCheckpoint(store, "Write", "bad", docs),
      /read-only/,
    );
    closeArchitectureStore(store);
    const service = studio.createStudioService(root);
    try {
      assert.equal(
        (await queries.architectureOverview(service.architecture)).index.id,
        index.id,
      );
      assert.equal(
        (await architectureDocument(service.architecture, index.id, "notes.md"))
          .text,
        "A retained decision",
      );
    } finally {
      await studio.close(service);
    }
    assert.deepEqual(await readFile(database(root)), before);
    assert.equal((await stat(database(root))).mode, mode);
    // A writer killed after its transaction spilled to the file leaves a hot
    // journal; the next read-only open rolls it back instead of failing.
    await chmod(join(root, ".pymtheg/shared"), 0o700);
    await chmod(database(root), 0o600);
    const writer = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA cache_size=10');db.exec('BEGIN IMMEDIATE');db.exec("UPDATE checkpoints SET label='lost'");const put=db.prepare('INSERT INTO blobs(hash,text) VALUES(?,?)');for(let i=0;i<200;i++)put.run('spill'+i,'x'.repeat(4000));console.log('READY');setInterval(()=>{},1000);`,
        database(root),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const exited = new Promise((resolve) => writer.once("exit", resolve));
    await new Promise((resolve, reject) => {
      writer.stdout.on("data", (d) => String(d).includes("READY") && resolve());
      writer.once("exit", () => reject(Error("Writer exited before READY")));
    });
    writer.kill("SIGKILL");
    await exited;
    assert.ok((await stat(database(root) + "-journal")).size > 0);
    store = await openArchitectureStore(root, { readOnly: true });
    try {
      assert.equal(storeRevisions(store)[0].label, "Legacy");
    } finally {
      closeArchitectureStore(store);
    }
  }));

test("portable history round-trips versions and drafts; a corrupt archive changes nothing", async () =>
  inRoot(async (root, track) => {
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    const a = track(await openArchitectureStore(join(root, "a")));
    const v1 = await saveStoreCheckpoint(a, "First", "origin", [
        { path: "note.md", text: "Original" },
      ]),
      v2 = await saveStoreCheckpoint(a, "Second", "origin", [
        { path: "note.md", text: "Original" },
        { path: "new.md", text: "New decision" },
      ]);
    // A long document: a one-line edit stores a small part of it, and both
    // versions read, search and travel in the archive whole.
    const lines = Array.from({ length: 6000 }, (_, i) => `- item ${i}: kept`);
    const long = lines.join("\n");
    lines[2000] = "- item 2000: changed";
    const edited = lines.join("\n");
    const v3 = await saveStoreCheckpoint(a, "Long", "origin", [
      { path: "long.md", text: long },
    ]);
    const before = storeStorageStats(a).uniqueBytes;
    const v4 = await saveStoreCheckpoint(a, "Edit", "origin", [
      { path: "long.md", text: edited },
    ]);
    assert.ok(storeStorageStats(a).uniqueBytes - before < long.length / 4);
    assert.equal(readStoreDocument(a, v4.id, "long.md").text, edited);
    assert.deepEqual(
      searchStore(a, v4.id, "2000: CHANGED").map((d) => d.path),
      ["long.md"],
    );
    await saveStoreDraft(a, 0, {
      kind: "plan",
      baseRevision: v1.id,
      item: { ...newPlanItem("Draft"), title: "Unfinished", owner: "design" },
    });
    const archive = exportStoreHistory(a);
    const source = join(root, "a");
    await writeFile(
      join(source, ".pymtheg/settings.json"),
      JSON.stringify({ version: 1, scenarios: {}, history: { softBytes: 1 } }),
    );
    const estimate = await compactHistory(source, false, signal);
    assert.ok(estimate.reclaimedBytes > 0);
    const compacted = await compactHistory(source, true, signal);
    assert.equal(compacted.reclaimedBytes, estimate.reclaimedBytes);
    assert.deepEqual(estimate.projection, {
      retainedBytes: summedRetainedBytes(a.db, storedVersion(a.db, 0)),
      softBytes: 1,
      hardBytes: null,
    });
    assert.deepEqual(exportStoreHistory(a), archive);
    const b = track(await openArchitectureStore(join(root, "b")));
    const corrupt = structuredClone(archive);
    corrupt.blobs[0].text += "corrupt";
    await assert.rejects(() => importStoreHistory(b, corrupt), /hash/);
    assert.equal(storeRevisions(b).length, 0);
    await importStoreHistory(b, archive);
    assert.deepEqual(storeRevisions(b), storeRevisions(a));
    assert.equal(readStoreIndex(b).id, v4.id);
    assert.equal(readStoreDocument(b, v1.id, "note.md").text, "Original");
    assert.equal(readStoreDocument(b, v2.id, "new.md").text, "New decision");
    assert.equal(readStoreDocument(b, v4.id, "long.md").text, edited);
    assert.equal(readStoreDraft(b).draft.item.title, "Unfinished");
    assert.deepEqual(exportStoreHistory(b), archive);
    const local = await saveStoreCheckpoint(b, "Local newer work", "local", [
      { path: "l.md", text: "Keep" },
    ]);
    await importStoreHistory(b, archive);
    assert.equal(
      readStoreIndex(b).id,
      local.id,
      "importing again keeps newer local work",
    );
    // The quota's kept total is the full sum after saves, an export and an
    // import, and after rows deleted, changed and added directly; a store
    // whose trigger is gone sums until a writable open keeps it again.
    const kept = (store) => {
      const version = storedVersion(store.db, 7);
      const total = keptRetainedBytes(store.db, version);
      assert.notEqual(total, undefined);
      assert.equal(total, summedRetainedBytes(store.db, version));
    };
    kept(a);
    kept(b);
    a.db.exec(
      "BEGIN IMMEDIATE; DELETE FROM recorded_changes WHERE rowid = (SELECT min(rowid) FROM recorded_changes); UPDATE checkpoints SET label = label || ' renamed' WHERE rowid = (SELECT min(rowid) FROM checkpoints); INSERT INTO checkpoint_reviews SELECT id, id FROM checkpoints LIMIT 1; COMMIT;",
    );
    kept(a);
    b.db.exec("DROP TRIGGER retained_blobs_insert");
    assert.equal(keptRetainedBytes(b.db, storedVersion(b.db, 7)), undefined);
    const reopened = track(await openArchitectureStore(join(root, "b")));
    kept(reopened);
    const project = join(root, "b");
    const pinned = await pruneHistory(project, 1, undefined, signal);
    assert.equal(pinned.revisions, 0, "draft pins first revision");
    assert.equal(pinned.protection.id, v1.id);
    assert.deepEqual(pinned.protection.reasons, ["recovery draft"]);
    const recovery = readStoreDraft(b);
    await saveStoreDraft(b, recovery.version, {
      ...recovery.draft,
      baseRevision: v4.id,
    });
    await writeFile(
      join(project, ".pymtheg/settings.json"),
      JSON.stringify({
        version: 1,
        scenarios: {},
        history: { hardBytes: "1 MB" },
      }),
    );
    const preview = await pruneHistory(project, 1, undefined, signal);
    assert.ok(preview.revisions > 0);
    assert.deepEqual(preview.boundary, {
      newestRemoved: { id: v3.id, label: "Long" },
      oldestKept: { id: v4.id, label: "Edit" },
    });
    assert.equal(readStoreDocument(b, v1.id, "note.md").text, "Original");
    const applied = await pruneHistory(project, 1, preview.token, signal);
    assert.equal(preview.reclaimableBytes, applied.reclaimedBytes);
    assert.deepEqual(preview.projection, {
      retainedBytes: summedRetainedBytes(b.db, storedVersion(b.db, 0)),
      softBytes: 800000,
      hardBytes: 1000000,
    });
    assert.equal(
      readStoreDocument(b, v4.id, "long.md").text,
      edited,
      "draft base stays readable",
    );
    assert.equal(storeActiveRevisionId(b), local.id);
    await assert.rejects(
      pruneHistory(project, 1, preview.token, signal),
      /preview token/,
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
    const preview = await imports.previewArchitectureHistory(
      app.imports,
      archiveOf([catalogue], old.id),
      signal,
    );
    await imports.commitArchitectureHistory(app.imports, preview.token, signal);
    assert.equal(
      (await queries.architectureOverview(app.architecture)).index.id,
      old.id,
    );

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
    // A revision's records page read while it is the head (from its rows)
    // is the one read of it once it is not (a side made from its stored
    // documents, nothing indexed whole).
    const recordsOfReviewed = () =>
      architectureRecordsPage(
        app.architecture,
        reviewed.id,
        {},
        {
          offset: 0,
          limit: 100,
        },
      );
    const asHead = await recordsOfReviewed();
    const findings = await queries.architectureWork(
      app.architecture,
      app.sources,
      reviewed.id,
    );
    const named = await edits.nameArchitectureVersion(
      app.architecture,
      reviewed.id,
      "Ready for API review",
      signal,
    );
    assert.notEqual(named.id, reviewed.id);
    assert.equal(
      named.snapshotHash,
      (await queries.architectureOverview(app.architecture, reviewed.id)).index
        .snapshotHash,
    );
    assert.deepEqual(await recordsOfReviewed(), asHead);
    const diff = await queries.compareArchitecture(
      app.architecture,
      named.id,
      reviewed.id,
    );
    assert.deepEqual([diff.changed, diff.added, diff.removed], [[], [], []]);
    const afterNaming = await queries.architectureWork(
      app.architecture,
      app.sources,
      named.id,
    );
    assert.deepEqual(afterNaming, findings);
    assert.ok(
      !afterNaming.some((i) => i.kind === "stale-evidence"),
      "naming a version does not stale linked evidence",
    );
    await assert.rejects(
      edits.nameArchitectureVersion(
        app.architecture,
        reviewed.id,
        "Stale name",
        signal,
      ),
      /current architecture changed/,
    );
    const overview = await queries.architectureOverview(app.architecture);
    assert.equal(overview.index.id, named.id);
    // The summary overview (`summary=1`) is the whole one with counts in
    // place of the records, for the active revision and an older one.
    for (const revision of [undefined, reviewed.id]) {
      const { index, ...whole } = await queries.architectureOverview(
        app.architecture,
        revision,
      );
      assert.deepEqual(
        await queries.architectureOverview(app.architecture, revision, true),
        {
          ...whole,
          index: { ...index, entities: [], edges: [] },
          summary: overviewSummary(index),
        },
        `summary of ${revision ?? "the active revision"}`,
      );
    }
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
        imports.previewArchitectureHistory(
          app.imports,
          archiveOf(documents),
          signal,
        ),
        error,
      );
    }
    assert.deepEqual(await studio.exportArchitectureHistory(app), before);

    // A planning save takes its head's plan pages unread, so it checks them
    // before it writes: a page whose stored text is not what its hash says
    // refuses the save, and nothing is committed. Read without current
    // facts, such a page is refused, never reported as invalid JSON.
    const page = (n, ids) =>
      planDocument(
        `architecture/plan/0000${n}.json`,
        ids.map((id) => planRecord(id, { title: "Record " + id })),
      );
    let paged = await edits.editArchitectureDocument(
      app.architecture,
      (await queries.architectureOverview(app.architecture)).activeRevision,
      page(1, ["P0"]).path,
      page(
        1,
        Array.from({ length: 1000 }, (_, i) => "P" + i),
      ).text,
      "Page 1",
      signal,
    );
    paged = await edits.editArchitectureDocument(
      app.architecture,
      paged.id,
      page(2, ["Q1"]).path,
      page(2, ["Q1"]).text,
      "Page 2",
      signal,
    );
    const edit = async (title) => {
      const q1 = await queries.architectureRecord(
        app.architecture,
        paged.id,
        "plan:Q1",
      );
      return studio.savePlanItem(
        app,
        paged.id,
        { ...q1.data, title },
        title,
        signal,
        { document: q1.entity.document, originalId: "Q1" },
      );
    };
    // The native plan, chunked: a save leaves it unread but for its check.
    const plan = planDocument(
      "architecture/plan.json",
      Array.from({ length: 1000 }, (_, i) =>
        planRecord("N" + i, { title: "Record N" + i }),
      ),
    );
    paged = await edits.editArchitectureDocument(
      app.architecture,
      paged.id,
      plan.path,
      plan.text,
      "Plan",
      signal,
    );
    paged = await edit("Saved");
    {
      // A document save reads the text of a note it leaves alone only to
      // check it, however many steps ask about it; damaged, it refuses.
      const put = async (path, text) =>
        (paged = await edits.editArchitectureDocument(
          app.architecture,
          paged.id,
          path,
          text,
          "Notes",
          signal,
        ));
      await put("notes/kept.md", "# Kept\n\nAs it was.\n");
      await put("notes/edited.md", "# Edited\n\nOnce.\n");
      const { get } = StatementSync.prototype;
      let reads = 0;
      StatementSync.prototype.get = function (...values) {
        if (values.includes("notes/kept.md") && /b\.text/.test(this.sourceSQL))
          reads++;
        return get.apply(this, values);
      };
      try {
        await put("notes/edited.md", "# Edited\n\nTwice.\n");
      } finally {
        StatementSync.prototype.get = get;
      }
      assert.equal(reads, 0);
      // Refused saves (too much heading metadata) keep nothing of their
      // drafts, and what was kept for the head stays.
      const { residentCache } = await app.architecture.architectureStore;
      const cached = () => [
        [...residentCache.previous.keys()],
        residentCache.used.size,
        residentCache.hashes.size,
      ];
      const beforeRefusals = cached();
      for (const mark of ["\u0001", "\u0002"])
        await assert.rejects(
          put("notes/edited.md", `# ${mark.repeat(1_500_000)}\n`),
          /Heading identity history exceeds/,
        );
      assert.deepEqual(cached(), beforeRefusals);
      const db = new DatabaseSync(database(root));
      const kept = "(SELECT hash FROM documents WHERE path='notes/kept.md')";
      const { text } = db
        .prepare(`SELECT text FROM blobs WHERE hash IN ${kept}`)
        .get();
      const store = db.prepare(`UPDATE blobs SET text=? WHERE hash IN ${kept}`);
      store.run("# Kept\n\nDamaged.\n");
      await assert.rejects(put("notes/edited.md", "# Edited\n"), /corrupt/);
      store.run(text);
      db.close();
    }
    {
      // The active revision's stored document rows not being those its save
      // recorded refuse a comparison, as a read of its index refuses them:
      // in a Studio that has read its whole index (kept), and in one that
      // has read nothing with every row gone.
      const db = new DatabaseSync(database(root));
      const { snapshot } = db
        .prepare("SELECT snapshot FROM checkpoints WHERE id=?")
        .get(paged.id);
      const lists =
        "(SELECT base FROM document_lists WHERE revision=?1 UNION SELECT changes FROM document_lists WHERE revision=?1)";
      const rows = db
        .prepare(`SELECT * FROM document_list_rows WHERE list IN ${lists}`)
        .all(snapshot);
      const held = db
        .prepare("SELECT path FROM documents WHERE revision=? ORDER BY path")
        .get(snapshot).path;
      const refused = async (damage) => {
        const other = studio.createStudioService(root);
        try {
          if (damage === "one")
            await queries.architectureOverview(other.architecture);
          db.prepare(
            damage === "one"
              ? `DELETE FROM document_list_rows WHERE list IN ${lists} AND path=?2`
              : `DELETE FROM document_list_rows WHERE list IN ${lists}`,
          ).run(snapshot, ...(damage === "one" ? [held] : []));
          await assert.rejects(
            queries.compareArchitecture(other.architecture, paged.id, paged.id),
            /identity mismatch/,
            damage,
          );
        } finally {
          await studio.close(other);
        }
      };
      await refused("one");
      await refused("all");
      const columns = Object.keys(rows[0]);
      const put = db.prepare(
        `INSERT INTO document_list_rows (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
      );
      for (const row of rows) put.run(...columns.map((c) => row[c]));
      db.close();
    }
    const db = new DatabaseSync(database(root));
    const state = () => [
      db.prepare("SELECT value FROM meta WHERE key='active'").get().value,
      db.prepare("SELECT count(*) AS n FROM recorded_changes").get().n,
    ];
    const snapshot = db
      .prepare("SELECT snapshot FROM checkpoints WHERE id=?")
      .get(paged.id).snapshot;
    // A chunk list that is not a list of chunk keys (here the string "@",
    // with a chunk "@" holding the plan's exact text) is refused as a read
    // refuses it, before anything is committed.
    const { hash: planHash } = db
      .prepare("SELECT hash FROM documents WHERE revision=? AND path=?")
      .get(snapshot, plan.path);
    const planParts = db
      .prepare("SELECT parts FROM blobs WHERE hash=?")
      .get(planHash).parts;
    const chunkOf = db.prepare("SELECT text FROM blob_chunks WHERE hash=?");
    const chunkText = (key) =>
      unpackText(chunkOf.get(key).text, 16 * 1024 * 1024);
    db.prepare("INSERT INTO blob_chunks VALUES('@',?)").run(
      JSON.parse(planParts).map(chunkText).join(""),
    );
    const setParts = db.prepare("UPDATE blobs SET parts=? WHERE hash=?");
    setParts.run('"@"', planHash);
    const unchanged = state();
    await assert.rejects(edit("Refused"));
    assert.deepEqual(state(), unchanged);
    setParts.run(planParts, planHash);
    const { hash: pageHash } = db
      .prepare("SELECT hash FROM documents WHERE revision=? AND path=?")
      .get(snapshot, page(1, []).path);
    const { parts } = db
      .prepare("SELECT parts FROM blobs WHERE hash=?")
      .get(pageHash);
    // The page is chunked: its check hashes the stored chunks.
    assert.ok(parts);
    const firstChunk = JSON.parse(parts)[0];
    const changedChunk = chunkText(firstChunk).replaceAll("Record", "Rekord");
    assert.notEqual(changedChunk, chunkText(firstChunk));
    db.prepare("UPDATE blob_chunks SET text = ? WHERE hash=?").run(
      packedText(changedChunk),
      firstChunk,
    );
    const was = state();
    await assert.rejects(edit("Refused"), /corrupt/);
    assert.deepEqual(state(), was);
    db.exec("UPDATE plan_documents SET hash = 'stale'");
    db.close();
    const reader = await openArchitectureStore(root, { readOnly: true });
    try {
      await assert.rejects(readStoreRowsView(reader), /corrupt/);
    } finally {
      closeArchitectureStore(reader);
    }
  }));
