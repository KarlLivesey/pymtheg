// SPDX-License-Identifier: MIT
// Indexing architecture documents: the records, references, warnings and
// impact a user sees for a given set of documents.
import test from "node:test";
import assert from "node:assert/strict";
import {
  indexArchitecture,
  indexResident,
  compareArchitecture,
  affectedEntities,
  architectureDetail,
  architectureImpact,
} from "../dist/architecture/model.js";
import {
  newPlanItem,
  resolveArchitectureTarget,
} from "../dist/architecture/planning.js";
import { architectureHeadings } from "../dist/architecture/headings.js";
import { fieldChanges, changedText } from "../dist/architecture/diff.js";
import {
  newlyBrokenAuthoredLinks,
  openArchitectureWork,
  projectEvidenceSnapshot,
} from "../dist/architecture/work.js";
import {
  planningIntegrityRegression,
  removedRecords,
} from "../dist/architecture/planning-integrity.js";
import { decodeUtf8 } from "../dist/shared/text.js";
import { indexView } from "../dist/architecture/view.js";
import {
  assertViewMatchesIndex,
  changedPaths,
  crafted,
  recordEdits,
  sortedChanges,
  viewFixtures,
} from "./view-fixtures.mjs";
import { overlayView } from "../dist/architecture/overlay-view.js";
import {
  mergeNative,
  nativeRecordsOfDocuments,
} from "../dist/architecture/native-records.js";
import {
  affectedRecords,
  indexRecordChanges,
} from "../dist/architecture/record-changes.js";
import { planRecordNameProblem } from "../dist/architecture/design-text.js";
import {
  commitIndexChanges,
  commitIndexRecords,
  createRecordedHistory,
  indexRecords,
  initializeRecordedHistory,
  receiptPiece,
  recordChanges,
  recordedChangeList,
  recordedChangeTexts,
  triples,
} from "../dist/storage/recorded-history.js";
import { DatabaseSync, constants } from "node:sqlite";
import { nativePlanDocuments } from "../dist/architecture/import-merge.js";
import { overviewSummary } from "../dist/studio/service-revision-index.js";

const json = (path, value) => ({ path, text: JSON.stringify(value) });
const catalogue = (name = "save") =>
  json("contracts/catalogue.json", {
    futureField: { must: "survive" },
    types: { Payload: { number: 1, owner: "data" } },
    functions: [
      {
        id: "data." + name,
        name,
        owner: "data",
        symbol: "F1",
        args: { value: "Payload" },
        returns: "Unit",
        status: "specified_not_implemented",
        edges: [],
      },
      {
        id: "app.run",
        name: "run",
        owner: "app",
        symbol: "F2",
        args: {},
        returns: "Unit",
        edges: [{ callee: "data." + name, kind: "await" }],
      },
    ],
  });
const types = (value) =>
  json("catalogue.json", { functions: [], types: value });
// Each edge as "from>to" and "from>Name" ("from>Name?" when unresolved).
const refs = (index) =>
  index.edges.flatMap((e) => [
    ...(e.to ? [`${e.from}>${e.to}`] : []),
    ...(e.targetName
      ? [`${e.from}>${e.targetName}${e.unresolved ? "?" : ""}`]
      : []),
  ]);

test("records keep unverified status, unknown fields and stable IDs across renames", () => {
  // The architecture view answers as the index does, on every view fixture.
  for (const [name, documents] of Object.entries(viewFixtures())) {
    const index = indexArchitecture(documents);
    assertViewMatchesIndex(indexView(index), index, name);
    // An index built without the native plan's records, with them read
    // where they are kept, answers records as the whole index does.
    const nativePaths = new Set(
      nativePlanDocuments(
        documents.map((d) => d.path),
        () => documents.find((d) => d.path === ".pymtheg-sources.json")?.text,
      ),
    );
    const held = nativeRecordsOfDocuments(documents, nativePaths);
    const resident = indexResident(documents, held);
    const overlay = overlayView(resident, held);
    // The records come from the overlay: the resident index holds none.
    assert.equal(
      resident.index.entities.filter(
        (e) => e.planning && nativePaths.has(e.document),
      ).length,
      0,
      name,
    );
    assert.ok(held.count() > 0, name);
    assertViewMatchesIndex(overlay, index, `${name} (overlay)`);
    assert.deepEqual(overlay.measurements, index.measurements, name);
    // Readers answer the same from the view as from the index.
    const view = indexView(index);
    const empty = indexArchitecture([{ path: "empty.md", text: "Nothing" }]);
    const targets = new Set([...index.entities].map((e) => e.id));
    assert.deepEqual(
      [
        openArchitectureWork(view, new Map(), documents),
        projectEvidenceSnapshot(view, targets),
        newlyBrokenAuthoredLinks(empty, view, documents),
        planningIntegrityRegression(empty, view),
        removedRecords(view, empty),
      ],
      [
        openArchitectureWork(index, new Map(), documents),
        projectEvidenceSnapshot(index, targets),
        newlyBrokenAuthoredLinks(empty, index, documents),
        planningIntegrityRegression(empty, index),
        removedRecords(index, empty),
      ],
      name,
    );
    const previous =
      documents.length > 1 ? indexArchitecture(documents.slice(0, -1)) : empty;
    const asked = (source) => [
      compareArchitecture(source, indexView(previous)),
      overviewSummary(source),
      ...index.entities.flatMap((e) => [
        affectedEntities(source, e.id),
        architectureImpact(source, e.id),
        resolveArchitectureTarget(
          Array.isArray(source.entities) ? source.entities : source.entities(),
          e.key,
        ),
      ]),
    ];
    assert.deepEqual(asked(view), asked(index), name);
  }
  // …and the fixtures hold what they are for.
  const shown = Object.fromEntries(
    Object.entries(viewFixtures()).map(([name, documents]) => [
      name,
      indexArchitecture(documents),
    ]),
  );
  const conflicts = (index) =>
    index.entities.filter((e) => e.conflictOf === "plan:R1").length;
  assert.deepEqual(
    [
      shown.plan.edges.some(
        (e) => e.from === "review:RV1" && e.to === "plan:R1",
      ),
      shown.plan.edges.some((e) => e.from === "plan:R3" && e.unresolved),
      conflicts(shown.repeated),
      conflicts(shown.imported),
      shown.paged.entities.filter((e) => e.id.startsWith("plan:")).length,
      shown.repeatedIndexed.entities.filter((e) => e.id === crafted).length,
      // The repeated ID's last record (the imported one) decides: its
      // broken link is not counted as authored.
      newlyBrokenAuthoredLinks(
        null,
        shown.repeatedIndexed,
        viewFixtures().repeatedIndexed,
      ).some((l) => l.id === crafted),
    ],
    [true, true, 2, 2, 7, 2, false],
  );
  // A save's changed records, found from the pages it changed, are those
  // the two whole indexes differ by. The native records of the pages it
  // left alone are read apart from those of the pages it changed, as a save
  // reads them (rows, and the changed pages' text).
  const side = (documents, changed) => {
    const paths = documents.map((d) => d.path);
    const nativePaths = nativePlanDocuments(
      paths,
      () => documents.find((d) => d.path === ".pymtheg-sources.json")?.text,
    );
    const part = (keep) =>
      nativeRecordsOfDocuments(
        documents,
        new Set(nativePaths.filter((p) => keep === changed.has(p))),
      );
    const native = mergeNative(
      { ...part(false), ids: undefined },
      part(true),
      paths,
    );
    const resident = indexResident(documents, native);
    return { view: overlayView(resident, native), resident, native };
  };
  const refused = new Set();
  // Each design's documents in the order a stored revision reads them.
  const inPathOrder = (documents) =>
    [...documents].sort((x, y) => (x.path < y.path ? -1 : 1));
  for (const [name, ...edit] of recordEdits()) {
    const [head, next] = edit.map(inPathOrder);
    const changed = changedPaths(head, next);
    const [headSide, nextSide] = [side(head, changed), side(next, changed)];
    assertViewMatchesIndex(nextSide.view, indexArchitecture(next), name);
    const [headRecords, nextRecords] = [head, next].map((d) =>
      indexRecords(indexArchitecture(d)),
    );
    const whole = recordChanges(headRecords, nextRecords);
    assert.ok(whole.changed.length + whole.gone.length > 0, name);
    const found = indexRecordChanges(headSide, nextSide, changed);
    // The save's checks over only the records it can have touched, looking
    // up the rest in the whole designs, refuse as the whole designs do.
    const affected = affectedRecords(headSide, nextSide, changed);
    const restricted = (side, records) =>
      indexView({ ...side.resident.index, ...records });
    const [was, now] = [
      restricted(headSide, affected.before),
      restricted(nextSide, affected.after),
    ];
    const [headIndex, nextIndex] = [head, next].map((d) =>
      indexArchitecture(d),
    );
    const checks = [
      planningIntegrityRegression(was, now, {
        before: headSide.view,
        after: nextSide.view,
      }),
      removedRecords(was, now).sort(),
      // As the save reads them: every record whose ID may be too long.
      planRecordNameProblem(
        nextSide.native
          .withLongId(83)
          .map((r) => ({ id: "plan:" + r.item.id, document: r.path })),
        next,
      ),
    ];
    assert.deepEqual(
      checks,
      [
        planningIntegrityRegression(headIndex, nextIndex),
        removedRecords(headIndex, nextIndex).sort(),
        planRecordNameProblem(nextIndex.entities, next),
      ],
      `${name}: checks`,
    );
    if (checks[0] || checks[2]) refused.add(name);
    assert.deepEqual(sortedChanges(found), sortedChanges(whole), name);
    // Committed as those changes over the head's records, the store holds
    // and records what a commit of every record does; when another write
    // touched the head's records since, every record is committed.
    const commitNext = (touched) => {
      const db = new DatabaseSync(":memory:");
      db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      initializeRecordedHistory(db);
      const history = createRecordedHistory(
        db,
        {
          origin: { machine: "m", actor: "a", author: "x" },
          now: () => "2026-12-08T00:00:00.000Z",
        },
        () => {
          if (refuseQuota) throw Error("quota refused");
        },
      );
      let refuseQuota = false;
      const inTransaction = (write) => {
        db.exec("BEGIN");
        write();
        db.exec("COMMIT");
      };
      const time = "2026-12-08T00:00:00.000Z";
      inTransaction(() =>
        commitIndexRecords(history, headRecords, "c1", "s1", time),
      );
      if (touched === undefined) {
        // A store from before receipts were kept in parts (version 8, no
        // parts table) reads as it did; once upgraded, a long receipt is
        // kept in parts and read whole, as JSON.stringify writes it; a part
        // missing is refused; a change deleted takes its parts with it.
        const old = new DatabaseSync(":memory:");
        old.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
        initializeRecordedHistory(old);
        const oldHistory = createRecordedHistory(
          old,
          {
            origin: { machine: "m", actor: "a", author: "x" },
            now: () => time,
          },
          () => {},
        );
        const write = (records, checkpoint) => {
          old.exec("BEGIN");
          commitIndexRecords(oldHistory, records, checkpoint, checkpoint, time);
          old.exec("COMMIT");
        };
        write(headRecords, "c1");
        old.exec(
          "DROP TRIGGER recorded_change_parts_gone; DROP TABLE recorded_change_parts; ALTER TABLE recorded_changes DROP COLUMN change_count; ALTER TABLE recorded_changes DROP COLUMN first_record; ALTER TABLE recorded_changes DROP COLUMN part_count",
        );
        const before = recordedChangeList(old);
        initializeRecordedHistory(old);
        receiptPiece.changes = 2;
        try {
          write([], "c2");
        } finally {
          receiptPiece.changes = 4096;
        }
        const parts = () =>
          old.prepare("SELECT count(*) AS n FROM recorded_change_parts").get()
            .n;
        assert.ok(parts() > 0);
        // Each change's count and first record, filled on the upgrade or
        // written with it, are its text's.
        const facts = old.prepare(
          "SELECT change_count AS count, first_record AS first FROM recorded_changes WHERE id = ?",
        );
        for (const [id, text] of recordedChangeTexts(old)) {
          assert.equal(text, JSON.stringify(JSON.parse(text)));
          const { changes } = JSON.parse(text);
          assert.deepEqual(
            { ...facts.get(id) },
            { count: changes.length, first: changes[0]?.record ?? null },
          );
        }
        assert.deepEqual(recordedChangeList(old).slice(0, 1), before);
        old.exec("BEGIN");
        old.exec("DELETE FROM recorded_change_parts WHERE part = 1");
        assert.throws(() => recordedChangeList(old), /damaged/);
        old.exec("ROLLBACK");
        old.exec("BEGIN");
        old.exec(
          "DELETE FROM recorded_change_parts WHERE part = (SELECT max(part) FROM recorded_change_parts)",
        );
        assert.throws(() => recordedChangeList(old), /damaged/);
        old.exec("ROLLBACK");
        old.exec("BEGIN");
        old.exec("DELETE FROM recorded_changes");
        assert.equal(parts(), 0);
        old.exec("ROLLBACK");
        old.close();
      }
      const triggers = () =>
        db
          .prepare(
            "SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'index_records_%'",
          )
          .get().n;
      const mark = () =>
        db.prepare("SELECT value FROM meta WHERE key = 'index_records'").get()
          ?.value;
      if (touched === false) {
        // A commit stopped part way, its error caught and its transaction
        // carried on, leaves the head's records unmarked (a later save then
        // writes every record) and the next commit makes any trigger it
        // could not make again: stopped by the quota, by a trigger it may
        // not drop, or by one it may not make again.
        assert.ok(mark());
        const refused = [
          () => (refuseQuota = true),
          () =>
            db.setAuthorizer((action, name) =>
              action === constants.SQLITE_DROP_TRIGGER &&
              name === "index_records_update"
                ? constants.SQLITE_DENY
                : constants.SQLITE_OK,
            ),
          () =>
            db.setAuthorizer((action, name) =>
              action === constants.SQLITE_CREATE_TRIGGER &&
              name === "index_records_update"
                ? constants.SQLITE_DENY
                : constants.SQLITE_OK,
            ),
        ];
        for (const refuse of refused) {
          db.exec("BEGIN");
          refuse();
          assert.throws(() =>
            commitIndexRecords(history, ["entity", "new", "x"], "c", "s", time),
          );
          refuseQuota = false;
          db.setAuthorizer(null);
          assert.equal(mark(), undefined);
          commitIndexRecords(history, headRecords, "c1", "s1", time);
          assert.deepEqual([triggers(), !!mark()], [3, true]);
          db.exec("ROLLBACK");
        }
      }
      if (touched) db.exec("UPDATE shared_record_ids SET hash = hash");
      if (touched) {
        // A commit refused part way, after it set the mark's triggers
        // aside, leaves them in place, before its rollback and after.
        db.exec(
          "CREATE TEMP TRIGGER refuse BEFORE INSERT ON shared_record_ids BEGIN SELECT RAISE(ABORT, 'refused'); END",
        );
        db.exec("BEGIN");
        assert.throws(
          () =>
            commitIndexRecords(history, ["entity", "new", "x"], "c", "s", time),
          /refused/,
        );
        assert.equal(triggers(), 3);
        db.exec("ROLLBACK");
        db.exec("DROP TRIGGER refuse");
        assert.equal(triggers(), 3);
      }
      let full = false;
      inTransaction(() =>
        touched === undefined
          ? commitIndexRecords(history, nextRecords, "c2", "s2", time)
          : commitIndexChanges(
              history,
              found,
              "s1",
              () => ((full = true), triples(nextRecords)),
              next.map((d) => d.path),
              "c2",
              "s2",
              time,
            ),
      );
      const named = new Map(
        db
          .prepare("SELECT id, kind, key, hash FROM shared_record_ids")
          .all()
          .map((r) => [r.id, `${r.kind} ${r.key} ${r.hash}`]),
      );
      const last = db
        .prepare("SELECT body FROM recorded_changes ORDER BY sequence DESC")
        .get();
      return {
        full,
        held: [...named.values()].sort(),
        recorded: JSON.parse(last.body)
          .changes.map((c) => `${named.get(c.record)} ${c.before} ${c.after}`)
          .sort(),
      };
    };
    const expected = commitNext(undefined);
    for (const touched of [false, true])
      assert.deepEqual(
        commitNext(touched),
        { ...expected, full: touched },
        `${name}: committed as changes${touched ? " after another write" : ""}`,
      );
  }
  // …and the edits break the rules they are there for.
  assert.deepEqual(
    [
      "conflict comes",
      "record ID renamed",
      "parent loop",
      "self link",
      "too long an ID elsewhere",
    ].filter((name) => !refused.has(name)),
    [],
  );
  const doc = catalogue(),
    before = indexArchitecture([doc, { path: "removed.md", text: "Gone" }]);
  assert.equal(
    before.entities.find((e) => e.id === "function:F1").status,
    "specified_not_implemented",
  );
  assert.equal(architectureDetail(doc, []).futureField.must, "survive");
  assert.equal(
    before.edges.find((e) => e.from === "function:F2" && e.to === "function:F1")
      .binding,
    "missing",
  );
  const after = indexArchitecture([catalogue("write")]),
    diff = compareArchitecture(after, before);
  assert.deepEqual(diff.renamed, [
    { id: "function:F1", before: "data.save", after: "data.write" },
  ]);
  assert.deepEqual(diff.removedDocuments, ["removed.md"]);
  assert.deepEqual(affectedEntities(after, "function:F1"), ["function:F2"]);
});

test("conflicting catalogues, exact numbers, a BOM and invalid plans stay visible with warnings", () => {
  const conflicts = indexArchitecture([
    catalogue(),
    { ...catalogue("oldSave"), path: "archive/catalogue.json" },
  ]);
  assert.equal(
    conflicts.entities.filter((e) => e.kind === "function" && e.conflictOf)
      .length,
    4,
  );
  // Revisions keeping their stable IDs: one summary warning, and each
  // revision's calls and type references resolve within that revision.
  assert.ok(
    !conflicts.warnings.some((w) => w.includes("Conflicting identity")),
  );
  assert.ok(
    conflicts.warnings.some((w) =>
      w.includes("defined once in each of several documents"),
    ),
  );
  const byId = new Map(conflicts.entities.map((e) => [e.id, e]));
  const inside = conflicts.edges.filter((e) => e.kind !== "contains");
  assert.ok(inside.some((e) => e.kind === "await"));
  for (const edge of inside.filter(
    (e) => byId.get(e.from)?.kind === "function",
  ))
    assert.equal(
      byId.get(edge.to)?.document,
      byId.get(edge.from).document,
      JSON.stringify(edge),
    );
  // A revision's stale call to a function only an earlier revision defines
  // stays unresolved, with a warning naming that revision.
  const stale = catalogue();
  const staleValue = JSON.parse(stale.text);
  staleValue.functions[1].edges.push({ callee: "data.oldSave" });
  const revised = indexArchitecture([
    { path: stale.path, text: JSON.stringify(staleValue) },
    { ...catalogue("oldSave"), path: "archive/catalogue.json" },
  ]);
  assert.equal(
    revised.edges.find(
      (e) => e.targetName === "data.oldSave" && e.document === stale.path,
    ).unresolved,
    true,
  );
  assert.ok(
    revised.warnings.some((w) =>
      w.includes("found only in another revision (archive/catalogue.json)"),
    ),
    revised.warnings.join("\n"),
  );

  const numeric = {
    path: "numeric.json",
    text: '{"types":{},"functions":[{"id":"s.use","name":"use","owner":"s","big":9223372036854775807,"ratio":0.10000000000000001,"zero":-0,"huge":1e999}]}',
  };
  const record = architectureDetail(numeric, ["functions", 0]);
  assert.deepEqual(
    [record.big, record.ratio, record.zero, record.huge],
    ["9223372036854775807", "0.10000000000000001", "-0", "1e999"].map(
      ($exactNumber) => ({ $exactNumber }),
    ),
  );
  assert.ok(
    indexArchitecture([numeric]).warnings.some((w) =>
      w.includes("4 numeric literals"),
    ),
  );

  const bom =
    '﻿{"types":{},"functions":[{"id":"service.run","name":"run","owner":"service"}]}';
  assert.equal(decodeUtf8(new TextEncoder().encode(bom), "bom.json"), bom);
  assert.throws(
    () => decodeUtf8(new Uint8Array([0xff, 0xfe]), "bad.json"),
    /not valid UTF-8/,
  );
  assert.ok(
    indexArchitecture([{ path: "bom.json", text: bom }]).entities.some(
      (e) => e.key === "service.run",
    ),
  );

  const plan = json("plan.json", {
    schema: "pymtheg.plan/v1",
    items: [
      {
        ...newPlanItem("BAD"),
        title: "Invalid",
        kind: "task",
        status: "in_progress",
        owner: "review",
        // An absent `links` takes its default: not one of the problems.
        links: undefined,
      },
    ],
  });
  const message = indexArchitecture([plan]).warnings.join(" ");
  assert.doesNotMatch(message, /items\.0\.links/);
  for (const field of ["kind", "status"])
    assert.match(message, new RegExp(`items\\.0\\.${field}`));
});

test("type references follow declared types and never invent ones from names or examples", () => {
  const generic = json("catalogue.json", {
    types: { Row: { fields: { id: "String" } } },
    functions: [
      {
        id: "list",
        name: "list",
        owner: "storage",
        returns: "Page<Row>",
        args: { start: "Opt<Row>" },
      },
    ],
  });
  const declared =
    "Generics are closed: `Opt<T>` has None/Some(T); `Page<T>` contains items.\n";
  const cases = [
    {
      name: "enum cases are not references; payloads and fields are",
      docs: [
        types({
          Choice: { kind: "enum", fields: "Missing | Present(Receipt)" },
          Missing: { kind: "record", fields: { reason: "String" } },
          Receipt: { kind: "record", fields: { ok: "Bool" } },
          Consumer: { kind: "record", fields: { failure: "Missing" } },
        }),
      ],
      has: ["type:Choice>Receipt", "type:Consumer>Missing"],
      not: ["type:Choice>Missing", "type:Choice>Present"],
    },
    {
      name: "unsupported enum payload syntax is a coverage gap",
      docs: [types({ Choice: { kind: "enum", fields: "Case({ x: Data })" } })],
      not: ["type:Choice>Case"],
      warning: /unsupported enum payload syntax/,
    },
    {
      name: "documented generics resolve",
      docs: [generic, { path: "README.md", text: declared }],
      has: ["function:list>Page", "function:list>Opt"],
    },
    {
      name: "generic uses and fenced examples are not declarations",
      docs: [
        generic,
        { path: "a.md", text: "Use `Page<Row>` here." },
        { path: "b.md", text: "```\n" + declared + "```" },
      ],
      has: ["function:list>Page?"],
    },
    {
      name: "error alternatives are data, not type references",
      docs: [
        json("catalogue.json", {
          types: { Digest: { fields: { value: "String" } } },
          functions: [
            {
              id: "send",
              name: "send",
              owner: "api",
              args: { input: "Digest" },
              returns: "Receipt",
              errors: ["QuotaExceeded"],
              allowedErrors: ["Unavailable"],
            },
          ],
        }),
      ],
      has: ["function:send>Digest", "function:send>Receipt?"],
      not: ["function:send>QuotaExceeded", "function:send>Unavailable"],
      warning: /coverage is incomplete/,
    },
  ];
  for (const c of cases) {
    const index = indexArchitecture(c.docs),
      edges = refs(index);
    for (const edge of c.has ?? [])
      assert.ok(edges.includes(edge), `${c.name}: ${edge}`);
    for (const edge of c.not ?? [])
      for (const form of [edge, edge + "?"])
        assert.ok(!edges.includes(form), `${c.name}: ${form}`);
    if (c.warning)
      assert.ok(
        index.warnings.some((w) => c.warning.test(w)),
        c.name,
      );
  }
});

test("type impact separates direct, transitive and planning consumers", () => {
  const index = indexArchitecture([
    json("catalogue.json", {
      types: {
        Digest: { number: 12, rustPath: "pg::Digest", fields: "" },
        Envelope: { number: 13, fields: { digest: "Option<pg::Digest>" } },
        Unrelated: { number: 14, fields: { Digest: "String" } },
      },
      functions: [
        { id: "hash", name: "hash", owner: "d", args: {}, returns: "Digest" },
        { id: "send", name: "send", owner: "d", args: { box: "Envelope" } },
        { id: "flow", name: "flow", owner: "a", args: {}, calls: ["hash"] },
        { id: "f", name: "f", owner: "x", args: { x: "Missing<Digest>" } },
      ],
    }),
    json("plan.json", {
      schema: "pymtheg.plan/v1",
      items: [
        {
          ...newPlanItem("R1"),
          title: "Review digest",
          links: [{ kind: "depends-on", target: "type:12" }],
        },
      ],
    }),
  ]);
  const impact = architectureImpact(index, "type:12");
  assert.deepEqual(
    new Set(impact.direct),
    new Set(["type:13", "function:hash", "function:f"]),
  );
  assert.deepEqual(
    new Set(impact.transitive),
    new Set(["function:send", "function:flow"]),
  );
  assert.deepEqual(impact.planning, ["plan:R1"]);
  assert.ok(
    !refs(index).includes("type:14>type:12"),
    "field names are not types",
  );
  assert.ok(refs(index).includes("function:f>Missing?"));
  assert.ok(index.warnings.some((w) => w.includes("coverage is incomplete")));
});

test("Markdown headings and catalogue sections become linkable records", () => {
  const requirements = {
    path: "requirements.md",
    text: "# Requirements\n\n## R03 Durable plans\nKeep accepted data.\n\n```md\n# R99 Fake\n```\n## R04 Review\nReview each change.\n",
  };
  const index = indexArchitecture([
    requirements,
    json("catalogue.json", {
      functions: [{ id: "service.handle", name: "handle", owner: "service" }],
      types: { Missing: { number: 7 } },
      // A route's callee is a function: a type of the same name is none.
      publicRoutes: {
        Get: { callees: ["service.handle"] },
        ingest: { callees: ["Missing"] },
      },
      // A command invokes the function of its key; with none, the edge
      // stays unresolved and never points at the command itself.
      replicatedCommands: { "service.handle": {}, sync: {} },
      reviewFindings: [
        { id: "Audit-1", targets: ["R03"], status: "open" },
        // A review's target may be any record: a function and a profile
        // both named service.handle are ambiguous, never the function.
        { id: "Audit-2", targets: ["service.handle"] },
      ],
      profiles: { pure: { signature: "sync" }, "service.handle": {} },
      releaseState: "unpublished",
    }),
  ]);
  assert.ok(!index.entities.some((e) => e.key === "R99"));
  const target = resolveArchitectureTarget(index.entities, "R03");
  const heading = index.entities.find((e) => e.id === target.id);
  assert.equal(heading.kind, "heading");
  assert.match(
    architectureDetail(requirements, heading.pointer),
    /Keep accepted/,
  );
  assert.equal(resolveArchitectureTarget(index.entities, "nonsense").ok, false);
  for (const kind of ["route", "profile", "release"])
    assert.ok(
      index.entities.some((e) => e.kind === kind),
      kind,
    );
  const edges = refs(index);
  assert.ok(edges.includes(`${heading.id}>document:requirements.md`));
  assert.ok(edges.includes("route:publicRoutes:Get>function:service.handle"));
  assert.ok(edges.includes("command:service.handle>function:service.handle"));
  const invokes = index.edges.find((e) => e.from === "command:sync");
  assert.deepEqual(
    [invokes.kind, invokes.to, invokes.unresolved],
    ["invokes", "unresolved:sync", true],
  );
  const audit = index.edges.find((e) => e.from === "review:Audit-2");
  assert.deepEqual(
    [audit.kind, audit.to, audit.unresolved],
    ["concerns", "unresolved:service.handle", true],
  );
  const ingest = index.edges.find(
    (e) => e.from === "route:publicRoutes:ingest",
  );
  assert.deepEqual(
    [ingest.kind, ingest.to, ingest.unresolved],
    ["calls", "unresolved:Missing", true],
  );
  assert.ok(edges.includes(`review:Audit-1>${heading.id}`));
});

test("heading scopes, fences, anchors and requirement keys", () => {
  const scoped = architectureHeadings(
    "## Parent\n### Child\nContent\n````md\n# Fake\n```\n# Still fake\n````\n## Sibling\nOther",
  );
  assert.deepEqual(
    scoped.map((h) => h.title),
    ["Parent", "Child", "Sibling"],
  );
  assert.match(scoped[0].text, /Content/);
  assert.doesNotMatch(scoped[0].text, /Other/);
  const keyed = architectureHeadings(
    '<a id="api-contract"></a>\n## API result\n## R03 Keep writes {#durability}\n### R03-SESSION-ATTEMPT Session\n## NFR-7 Latency\n',
  );
  assert.deepEqual(
    keyed.slice(1).map((h) => [h.title, h.key]),
    [
      ["R03 Keep writes", "R03"],
      ["R03-SESSION-ATTEMPT Session", "R03-SESSION-ATTEMPT"],
      ["NFR-7 Latency", "NFR-7"],
    ],
  );
  assert.deepEqual(
    keyed.slice(0, 2).map((h) => h.anchor),
    ["api-contract", "durability"],
  );
});

test("revision comparisons name changed fields and the edited text region", () => {
  assert.deepEqual(
    fieldChanges(
      { args: { input: "Nat" }, obsolete: true },
      { args: { input: "Int" }, returns: "Unit" },
    ).changes.map((x) => x.path),
    ["/args/input", "/obsolete", "/returns"],
  );
  const diff = changedText("start\nsame\nold\nend", "start\nsame\nnew\nend");
  assert.match(diff.before, /old/);
  assert.match(diff.after, /new/);
  assert.equal(
    fieldChanges({ v: "a".repeat(7000) }, { v: "b".repeat(7000) }).changes[0]
      .truncated,
    true,
  );
});

test("open work reports missing criteria, unscoped evidence and one reminder per changed target", () => {
  const contract = (returns) =>
    json("api.json", {
      types: {},
      functions: [{ id: "f", name: "f", owner: "a", args: {}, returns }],
    });
  const prior = indexArchitecture([contract("Unit")]),
    history = new Map([[prior.id, prior]]);
  const reviewed = {
    ...newPlanItem("Review"),
    title: "Review API",
    owner: "a",
    status: "reviewed",
    acceptance: "Expected result",
    evidence: "Review report",
    evidenceRevision: prior.id,
    links: [
      { kind: "supports", target: "function:f" },
      { kind: "tests", target: "function:f" },
    ],
  };
  const plans = (items) =>
    json("plan.json", { schema: "pymtheg.plan/v1", items });
  const stable = indexArchitecture([contract("Unit"), plans([reviewed])]);
  assert.deepEqual(openArchitectureWork(stable, history), []);
  const changed = indexArchitecture([
    contract("String"),
    plans([
      reviewed,
      { ...newPlanItem("R2"), title: "Incomplete", owner: "a" },
      { ...reviewed, id: "unscoped", links: [] },
      // Open until an accepted decision satisfies it.
      {
        ...newPlanItem("Q1"),
        kind: "question",
        title: "Which store?",
        owner: "a",
      },
      {
        ...newPlanItem("Q2"),
        kind: "question",
        title: "Which format?",
        owner: "a",
      },
      {
        ...newPlanItem("D2"),
        kind: "decision",
        title: "JSON",
        owner: "a",
        status: "accepted",
        links: [{ kind: "satisfies", target: "plan:Q2" }],
      },
    ]),
  ]);
  const issues = openArchitectureWork(changed, history)
    .filter((i) => i.id.startsWith("plan:"))
    .map((i) => `${i.id} ${i.kind}`);
  assert.deepEqual(issues.sort(), [
    "plan:Q1 open-question",
    "plan:R2 missing-criteria",
    "plan:Review stale-evidence",
    "plan:unscoped unscoped-evidence",
  ]);
  // What the target's calls resolve to is part of what was reviewed: a
  // callee removed stales the evidence, the caller's own text unchanged.
  const caller = (withCallee) =>
    json("api.json", {
      types: {},
      functions: [
        {
          id: "f",
          name: "f",
          owner: "a",
          args: {},
          returns: "Unit",
          calls: ["g"],
        },
        ...(withCallee
          ? [{ id: "g", name: "g", owner: "a", args: {}, returns: "Unit" }]
          : []),
      ],
    });
  const calling = indexArchitecture([caller(true)]);
  const snapshots = new Map([
    [calling.id, projectEvidenceSnapshot(calling, new Set(["function:f"]))],
  ]);
  // A link review reads the same comparison: the reviewed target changed.
  const evidence = plans([
    { ...reviewed, evidenceRevision: calling.id },
    {
      ...newPlanItem("Link"),
      title: "Uses f",
      owner: "a",
      acceptance: "Calls through f",
      links: [{ kind: "depends-on", target: "function:f" }],
      linkReviewRevision: calling.id,
    },
  ]);
  const flagged = (catalogue) =>
    openArchitectureWork(indexArchitecture([catalogue, evidence]), snapshots)
      .filter((i) => i.kind === "stale-evidence" || i.kind === "changed-target")
      .map((i) => `${i.id} ${i.kind}`);
  assert.deepEqual(flagged(caller(true)), []);
  assert.deepEqual(flagged(caller(false)), [
    "plan:Review stale-evidence",
    "plan:Link changed-target",
  ]);
});
