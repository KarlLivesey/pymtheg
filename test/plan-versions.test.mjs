// SPDX-License-Identifier: MIT
import { composedHooks } from "../dist/architecture/design-composed.js";
import { inWords } from "../dist/architecture/design-belongs.js";
import { mergeList } from "../dist/architecture/design-lists.js";
import { describe, test as nodeTest } from "node:test";

import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { packedText, unpackText } from "../dist/storage/packed-text.js";
import {
  chmod,
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { copyFileSync, existsSync, renameSync } from "node:fs";
import {
  forgetKeptAnswers,
  keptAnswerHooks,
} from "../dist/architecture/plan-status-memo.js";
import { statusCarryHooks } from "../dist/architecture/plan-status-carry.js";
import { storagePath } from "../dist/storage/local.js";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import {
  codeLinkHistory,
  createCodeLink,
  createRequirement,
  removeCodeLink,
} from "../dist/architecture/code-links.js";
import {
  changePlanVersion,
  planItemDetail,
  planQuestionAnswers,
  planCodeStatuses,
  planItemsWithCodeAt,
  plannedAtPath,
  plannedParts,
  plannedAtPaths,
  planItemsWithCodeAtPaths,
  plannedPartsInVersion,
  plannedUnplaced,
  planVersionConnections,
  planVersionStatus,
  planReadHooks,
  requirePlanSnapshot,
  saveRecords,
} from "../dist/architecture/plan-versions-store.js";
import { removePlanRecord } from "../dist/architecture/plan-remove.js";
import { staleConflict } from "../dist/architecture/plan-versions.js";
import { driftHooks, planDrift } from "../dist/architecture/plan-drift.js";
import { progressContext } from "../dist/architecture/plan-progress.js";
import { planRecordsReader } from "../dist/architecture/plan-records-read.js";
import {
  changeReview,
  reviewStatus,
} from "../dist/architecture/review-gate-store.js";
import { reviewAnswer } from "../dist/mcp/plan-reviews.js";
import { keepDesign } from "../dist/architecture/design-load.js";
import { designFilesReport } from "../dist/architecture/design-report.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { authoredDocuments } from "../dist/architecture/work.js";
import {
  mergeArchitectureImport,
  registryDocument,
  sourceRegistry,
} from "../dist/architecture/import-merge.js";
import { editPlanned } from "../dist/studio/code-graph-planning.js";
import { driftTitles } from "../dist/architecture/drift-titles.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import { planShownStates } from "../dist/architecture/plan-shown-state.js";
import { answerPlan, closePlan } from "../dist/studio/plan-reader.js";
import { codeAttentionHooks } from "../dist/studio/code-attention.js";
import { executeGraph } from "../dist/graph/commands.js";
import {
  askSchema,
  conversation,
  isFor,
} from "../dist/architecture/question.js";
import {
  answerQuestion,
  askQuestion,
  takeAnswers,
  takeBackAnswer,
  withdrawQuestion,
  writeToQuestion,
} from "../dist/architecture/questions-change.js";
import {
  listQuestions,
  readQuestion,
} from "../dist/architecture/questions-read.js";
import {
  discardDrafts,
  draftOf,
  shareDraft,
} from "../dist/architecture/questions-drafts.js";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { whyOf } from "../dist/architecture/questions-why.js";
import { lookedAt } from "../dist/architecture/questions-seen.js";
import { heardFrom, noNews } from "../dist/architecture/questions-news.js";
import { tellingNews } from "../dist/mcp/news.js";
import { loosened, together } from "../dist/architecture/question-together.js";
import { otherCheckouts } from "../dist/shared/git-folders.js";
import { planBuildOrder, readyOrder } from "../dist/architecture/plan-next.js";
import { happened } from "../dist/architecture/happened.js";
import { changesToMain } from "../dist/shared/git-changes.js";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import {
  startVersion as startVersionRows,
  versionEntry,
} from "../dist/architecture/plan-versions-table.js";
import {
  closeArchitectureStore,
  loadSaveHooks,
  openArchitectureStore,
  readStoreDocument,
  readStoreIndex,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeDocumentPaths,
  storeCodeLinkRows,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";
import {
  designChange,
  exportDesignData,
} from "../dist/architecture/store-design.js";
import { recordedChangeList } from "../dist/storage/recorded-history.js";
import {
  readArchitectureJson,
  withKnownJson,
} from "../dist/architecture/json.js";
import {
  connectionsInto,
  factsRule,
  planRecord,
  planRecordsPage,
  planRowsFresh,
} from "../dist/architecture/plan-rows.js";
import { nativeRecordsOfRows } from "../dist/architecture/native-rows.js";
import { planVisits } from "../dist/architecture/model-documents.js";
import { storeNativePlan } from "../dist/architecture/plan-pages.js";
import {
  fileDigest,
  readManifest,
} from "../dist/architecture/design-folder.js";
import { changedNextText, fullNext } from "../dist/architecture/design-next.js";
import { mapDigests } from "../dist/architecture/design-folder.js";
import { hash, hashPartsOf } from "../dist/shared/identity.js";
import { settledKey, statKey } from "../dist/shared/file-stat.js";
import { writtenStat } from "../dist/architecture/design-held-save.js";
import {
  dirty,
  holdFolder,
  setMeta,
} from "../dist/architecture/design-marks.js";
import {
  withDesignLock,
  designLockWaited,
} from "../dist/architecture/design-lock.js";
import { withRequestScope } from "../dist/architecture/request-scope.js";
import { AsyncResource } from "node:async_hooks";
import { errorMessage } from "../dist/shared/error-message.js";
import {
  designText,
  designTextHash,
  parseDesignText,
  readDesignText,
} from "../dist/architecture/design-text.js";
import { loadDesignText } from "../dist/architecture/design-load.js";
import { storeDesignContent } from "../dist/architecture/design-next.js";
import { loadDesignTextForRead } from "../dist/architecture/design-read.js";
import { checkDesignText } from "../dist/architecture/design-refuse.js";
import { saveDesignText } from "../dist/architecture/design-save.js";

import {
  scanDesignFolder,
  stateDigest,
  streamedDigest,
} from "../dist/architecture/design-folder.js";
import { startStudio } from "../dist/studio/server.js";
import {
  closeHistory,
  loadRun,
  runHistory,
  saveRun,
} from "../dist/storage/run-history.js";
import {
  pym,
  writer,
  goSource,
  rustSource,
  tsSource,
  project,
} from "./code-links-fixture.ts";

// The tests share no state (each copies its own project), so they run at
// once: the file takes as long as its slowest test, not their sum.
const cases = [];
const test = (...args) => cases.push(args);
/** The folder digest a store holds. */
const heldDigest = (store) =>
  store.db.prepare("SELECT value FROM meta WHERE key='design-text'").get()
    .value;

test("plan versions: built comes from code links; finish needs every item built, dropped or carried", async () => {
  const root = await project();
  const options = { root, writer };
  const app = join(root, "ts", "app.ts");
  const states = (s) => s.version.items.map((i) => [i.item, i.state]);
  try {
    // One call on a project with no plan: start v1, creating its records
    // with notes and a planned connection.
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        {
          item: "R1",
          title: "Start",
          note: "Starts the count.",
          kind: "function",
          group: "core",
        },
        { item: "R2", title: "Later" },
        {
          item: "R3",
          title: "Not needed",
          connections: [{ kind: "depends-on", to: "R1" }],
        },
      ],
    });
    const r1 = await planItemDetail({ ...options, item: "R1" });
    // A plan names a code kind directly; R2 and R3 keep the default kind.
    assert.deepEqual([r1.note, r1.kind], ["Starts the count.", "function"]);
    // Structure: R2 is part of R1, R1 says where it will live; a parent
    // that would make a record part of itself is refused.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "R1", location: { path: "ts/app.ts", symbol: "start" } },
        { item: "R2", parent: "R1" },
      ],
    });
    const structured = await planItemDetail({ ...options, item: "R1" });
    assert.deepEqual(structured.location, {
      path: "ts/app.ts",
      symbol: "start",
    });
    assert.deepEqual(
      structured.connections.filter((c) => c.kind === "part-of"),
      [{ direction: "in", kind: "part-of", target: "plan:R2" }],
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "R1", parent: "R2" }],
      }),
      /part of itself/,
    );
    // Made of parts (clauses), a record not yet built names the parts it
    // still waits on.
    const waiting = (await planVersionStatus(options)).version.items.find(
      (i) => i.item === "R1",
    );
    assert.deepEqual(
      [waiting.state, waiting.missingParts, waiting.missingPartsTotal],
      [
        "planned",
        [
          {
            item: "R2",
            title: waiting.missingParts?.[0]?.title,
            state: "planned",
          },
        ],
        1,
      ],
    );
    // A connection to itself is refused, naming the record and the kind, and
    // nothing in the batch is saved; an exact duplicate stays a no-op.
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [
          { item: "R3", title: "Renamed" },
          { item: "R2", connections: [{ kind: "depends-on", to: "R2" }] },
        ],
      }),
      (error) =>
        error.code === "invalid-input" &&
        /R2 cannot have a depends-on connection to itself/.test(error.message),
    );
    assert.equal(
      (await planItemDetail({ ...options, item: "R3" })).title,
      "Not needed",
    );
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R3", connections: [{ kind: "depends-on", to: "R1" }] }],
    });
    assert.equal(
      (await planItemDetail({ ...options, item: "R3" })).connections.filter(
        (c) => c.kind === "depends-on" && c.direction === "out",
      ).length,
      1,
    );
    // null removes the parent; R1's progress is then its own code again.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", parent: null }],
    });
    assert.deepEqual(
      (await planItemDetail({ ...options, item: "R1" })).connections.filter(
        (c) => c.kind === "part-of",
      ),
      [],
    );
    // The CLI writes one record's fields and connections; removing a
    // connection it does not have is refused.
    const add = (...args) => pym(root, "plan", "add", "R3", ...args);
    assert.equal(
      (
        await add(
          "--kind",
          "function",
          "--acceptance",
          "Counts once.",
          "--owner",
          "core-team",
          "--connect",
          "calls:R2",
        )
      ).code,
      0,
    );
    const r3 = await planItemDetail({ ...options, item: "R3" });
    assert.deepEqual(
      [r3.kind, r3.acceptance, r3.owner, r3.connections.map((c) => c.kind)],
      ["function", "Counts once.", "core-team", ["depends-on", "calls"]],
    );
    assert.equal((await add("--disconnect", "calls:R2")).code, 0);
    assert.notEqual((await add("--disconnect", "calls:R2")).code, 0);
    assert.deepEqual(
      (await planItemDetail({ ...options, item: "R3" })).connections.map(
        (c) => c.kind,
      ),
      ["depends-on"],
    );
    await assert.rejects(
      changePlanVersion({ ...options, action: "finish", next: { id: "v2" } }),
      { code: "unfinished-items", items: ["R1", "R2", "R3"] },
    );
    // R3 explicitly needs R1. Taking R1 out of scope does not meet that
    // need, or make a cycle. A change of state invalidates later pages.
    const nextOrder = () =>
      planBuildOrder({ ...options, includeOrderDigest: true });
    const initialOrder = await nextOrder();
    let previous = initialOrder;
    for (const [action, state] of [
      ["disable", "disabled"],
      ["carry", "carried"],
      ["drop", "dropped"],
    ]) {
      await changePlanVersion({ ...options, action, item: "R1" });
      const order = await nextOrder();
      assert.notEqual(order.orderDigest, previous.orderDigest);
      assert.deepEqual(
        [order.ready, order.cycles, order.items.map((i) => [i.item, i.ready])],
        [
          1,
          [],
          [
            ["R2", true],
            ["R3", false],
          ],
        ],
      );
      assert.deepEqual(order.items[1].waitsFor, [
        {
          item: "R1",
          title: "Start",
          because: "depends-on",
          outOfScope: state,
        },
      ]);
      previous = order;
    }
    await changePlanVersion({ ...options, action: "replan", item: "R1" });
    assert.deepEqual(await nextOrder(), initialOrder);
    // An optional item switched off (disable) is shown with its record but
    // neither counted nor blocking finish; selected again, it counts.
    const statusPage = async (...args) =>
      JSON.parse(
        (await pym(root, "plan", "status", "--json", "--no-sync", ...args))
          .stdout,
      );
    const first = await statusPage("--limit", "2");
    const counted = first.version.progress.total;
    assert.equal(first.version.nextOffset, 2);
    const more = [
      "--offset",
      String(first.version.nextOffset),
      "--snapshot",
      first.snapshot,
    ];
    const last = await statusPage(...more);
    assert.equal(last.version.nextOffset, null);
    assert.deepEqual(
      [...first.version.items, ...last.version.items].map((row) => row.item),
      ["R1", "R2", "R3"],
    );
    assert.equal((await pym(root, "plan", "disable", "R3")).code, 0);
    assert.equal((await statusPage(...more)).error.code, "version-changed");
    const remaining = await statusPage("--all", "--to-build");
    assert.deepEqual(
      remaining.version.items.map((row) => row.item),
      ["R1", "R2"],
    );
    const off = (await planVersionStatus(options)).version;
    assert.deepEqual(
      [
        off.progress.total,
        off.progress.disabled,
        off.toBuild.includes("R3"),
        off.items.find((i) => i.item === "R3")?.state,
      ],
      [counted - 1, 1, false, "disabled"],
    );
    await assert.rejects(
      changePlanVersion({ ...options, action: "finish", next: { id: "v2" } }),
      { code: "unfinished-items", items: ["R1", "R2"] },
    );
    assert.equal((await pym(root, "plan", "select", "R3")).code, 0);
    assert.equal(
      (await planVersionStatus(options)).version.progress.total,
      counted,
    );
    // A disabled part is not waited on, as a dropped one is not: a
    // component whose only other part is accepted settles once its optional
    // part is disabled.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "C9", title: "Composite", kind: "component" },
        {
          item: "A9",
          title: "Required, settled",
          kind: "decision",
          status: "accepted",
          parent: "C9",
        },
        { item: "F9", title: "Optional", kind: "function", parent: "C9" },
      ],
    });
    assert.ok(
      (await planVersionStatus(options)).version.toBuild.includes("C9"),
    );
    assert.equal((await pym(root, "plan", "disable", "F9")).code, 0);
    const settled = (await planVersionStatus(options)).version;
    assert.deepEqual(
      [
        settled.toBuild.includes("C9"),
        settled.items.find((i) => i.item === "C9")?.state,
      ],
      [false, "accepted"],
    );
    // requires parts (set from the CLI): a direct code link no longer builds
    // C9; it waits on its live parts, never the disabled F9. Cleared, the
    // link builds it again.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "P9", title: "Clause", kind: "function", parent: "C9" }],
    });
    const requires = (value) =>
      pym(root, "plan", "add", "C9", "--requires", value);
    assert.equal((await requires("parts")).code, 0);
    const ownLink = await createCodeLink({
      ...options,
      record: "C9",
      selector: "start",
    });
    const c9 = async () =>
      (await planVersionStatus(options)).version.items.find(
        (i) => i.item === "C9",
      );
    const strict = await c9();
    assert.deepEqual(
      [strict.state, strict.requires, strict.missingParts?.map((p) => p.item)],
      ["planned", "parts", ["P9"]],
    );
    assert.equal((await requires("none")).code, 0);
    assert.equal((await c9()).state, "built");
    await removeCodeLink({ ...options, link: ownLink.link.id });
    for (const id of ["F9", "P9", "A9", "C9"])
      assert.equal((await pym(root, "plan", "remove", id)).code, 0, id);
    await createCodeLink({ ...options, record: "R1", selector: "start" });
    // A code item's status is read from its code (R1 is a function); a
    // progress status written on it is refused.
    assert.equal(
      (await planItemDetail({ ...options, item: "R1" })).status,
      "built",
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "R1", status: "implemented" }],
      }),
      /built when its code is linked/,
    );
    // Editing a record already in the open version is not new work: R1
    // stays built.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R1", acceptance: "Starts once." }],
    });
    assert.deepEqual(
      states(await planVersionStatus(options)).find(([item]) => item === "R1"),
      ["R1", "built"],
    );
    await changePlanVersion({ ...options, action: "drop", item: "R3" });
    // A clause of R1 dropped in v1 (C1): R1 planned again later does not wait on it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "C1", title: "Dropped clause", parent: "R1" }],
    });
    await changePlanVersion({ ...options, action: "drop", item: "C1" });
    const v1 = await changePlanVersion({
      ...options,
      action: "carry",
      item: "R2",
    });
    assert.deepEqual(states(v1), [
      ["R1", "built"],
      ["R2", "carried"],
      ["R3", "dropped"],
      ["C1", "dropped"],
    ]);
    assert.deepEqual(
      v1.version.groups.map((g) => [g.group, g.progress.built]),
      [
        ["core", 1],
        ["", 0],
      ],
    );
    // A finish keeps what it records as built, so it reads only a current
    // graph: with a file changed since the last index (read without a
    // sync), it is refused and nothing changes.
    const extra = join(root, "ts", "extra.ts");
    await writeFile(extra, "export const extra = 1;\n");
    await assert.rejects(
      changePlanVersion({
        ...options,
        noSync: true,
        action: "finish",
        next: { id: "v2" },
      }),
      { code: "graph-not-current" },
    );
    assert.equal(
      (await planVersionStatus({ ...options, noSync: true })).version.id,
      "v1",
    );
    await rm(extra);
    // A failed file that holds none of the built entries' code does not
    // stop a finish; the answer still names it.
    const broken = join(root, "ts", "broken.ts");
    await writeFile(broken, "export function (\n");
    const v2 = await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v2" },
    });
    assert.equal(v2.version.id, "v2");
    assert.ok(
      v2.graph.failedFiles.some((file) => file.path === "ts/broken.ts"),
      JSON.stringify(v2.graph),
    );
    await rm(broken);
    assert.deepEqual(states(v2), [["R2", "planned"]]);
    // A refused change saves nothing: the record it would create is absent.
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "start",
        id: "v9",
        items: [{ item: "R99", title: "Refused" }],
      }),
      { code: "version-open" },
    );
    await assert.rejects(planItemDetail({ ...options, item: "R99" }), {
      code: "item-not-found",
    });
    // Nor does it leave the design marked as being written (here a start
    // with no records, as `plan start` sends it): the next write would
    // otherwise compare the whole store with the folder.
    await assert.rejects(
      changePlanVersion({ ...options, action: "start", id: "v9" }),
      { code: "version-open" },
    );
    {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(
        join(root, ".pymtheg/shared/architecture.sqlite"),
        { readOnly: true },
      );
      const dirty = db
        .prepare("SELECT value FROM meta WHERE key = 'design-text-dirty'")
        .get();
      db.close();
      assert.equal(dirty, undefined);
    }
    // A refused command writes no file: with the design folder gone (the
    // local store kept), a refused start leaves it gone.
    {
      const { renameSync } = await import("node:fs");
      const design = join(root, ".pymtheg/design");
      const aside = join(root, ".pymtheg/design-aside");
      renameSync(design, aside);
      try {
        await assert.rejects(
          changePlanVersion({ ...options, action: "start", id: "v9" }),
          { code: "version-open" },
        );
        assert.equal(existsSync(design), false);
      } finally {
        renameSync(aside, design);
      }
    }
    // plan remove deletes a record nothing depends on, and refuses one that
    // another record connects to or a finished version holds.
    const removeRefused = async (item, reason) => {
      const r = await pym(root, "plan", "remove", item, "--json");
      assert.equal(r.code, 3);
      assert.equal(JSON.parse(r.stdout).error.code, "record-in-use");
      assert.match(JSON.parse(r.stdout).error.message, reason);
      await planItemDetail({ ...options, item });
    };
    await removeRefused("R1", /used by plan:R3/);
    await removeRefused("R3", /finished version v1/);
    assert.equal(
      (await pym(root, "plan", "add", "R5", "--title", "Typo")).code,
      0,
    );
    assert.equal((await pym(root, "plan", "remove", "R5")).code, 0);
    await assert.rejects(planItemDetail({ ...options, item: "R5" }), {
      code: "item-not-found",
    });
    assert.deepEqual(states(await planVersionStatus(options)), [
      ["R2", "planned"],
    ]);
    // v1 keeps its own shape: a note changed in v2 reads as it was in v1.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", note: "Later, in v2." }],
    });
    const r2 = await planItemDetail({ ...options, item: "R2" });
    assert.deepEqual(
      [
        (await planItemDetail({ ...options, item: "R2", version: "v1" })).note,
        r2.note,
      ],
      ["", "Later, in v2."],
    );
    // Each save that changed R2 is in its history, newest first.
    assert.deepEqual(
      [r2.changes[0].change, r2.changes.at(-1).change],
      ["changed", "added"],
    );
    // A built item planned again is built only once its linked code changes.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R1" }],
    });
    const again = await planVersionStatus(options);
    assert.deepEqual(states(again), [
      ["R2", "planned"],
      ["R1", "planned"],
    ]);
    // It waits on its code, not on C1, a part dropped in v1 and not planned
    // in v2 (the built rule does not count it either).
    assert.equal(again.version.items[1].missingParts, undefined);
    assert.equal((await nextOrder()).total, 2);
    await writeFile(app, tsSource.replace("n + 1", "n + 2"));
    assert.deepEqual(states(await planVersionStatus(options))[1], [
      "R1",
      "built",
    ]);
    assert.deepEqual(
      (await nextOrder()).items.map((i) => i.item),
      ["R2"],
    );
    // History: the finished version keeps what it built, dropped and carried.
    const history = await planVersionStatus({ ...options, version: "v1" });
    assert.equal(history.version.status, "finished");
    assert.deepEqual(states(history), [
      ["R1", "built"],
      ["R2", "carried"],
      ["R3", "dropped"],
      ["C1", "dropped"],
    ]);
    assert.equal(history.version.items[0].links.length, 1);
    // Drift: code connections the plan lacks, planned ones the code lacks.
    await createCodeLink({ ...options, record: "R2", selector: "inner" });
    assert.equal((await nextOrder()).total, 0);
    await createCodeLink({ ...options, record: "R3", selector: "ts/app.ts:4" });
    const drift = await planDrift(options);
    // R2's call into R1 is not in the plan (its parent was removed);
    // R3 depends on R1 with no code connection: a dependency need not be a
    // code connection, so it is unconfirmed, never offered for removal.
    assert.deepEqual(
      drift.unplanned.map((d) => [d.from, d.to, d.kinds]),
      [["plan:R2", "plan:R1", ["calls"]]],
    );
    assert.deepEqual(drift.missing, [], JSON.stringify(drift));
    assert.deepEqual(
      drift.unconfirmed.map((d) => [d.from, d.to, d.kind, d.notByCode]),
      [["plan:R3", "plan:R1", "depends-on", true]],
    );
    // CLI: status text, finish, and a refused finish (exit 1, items named).
    assert.match(
      (await pym(root, "plan", "status")).stdout,
      /^Version v2 \(open\): 2 of 2 built/,
    );
    const finished = await pym(root, "plan", "finish", "v3");
    assert.equal(finished.code, 0);
    // The finish names what it left open: the drift above and R1's link.
    assert.match(
      finished.stdout,
      /^Left open: 1 code connection not in the plan, 1 planned connection the code cannot confirm, 1 code link changed since review\./m,
    );
    // R1's link still reads "changed" from v2; planned again, it is not
    // built until its code changes again.
    assert.equal((await pym(root, "plan", "add", "R3", "R1")).code, 0);
    const refused = await pym(root, "plan", "finish", "v4", "--json");
    assert.equal(refused.code, 1);
    assert.deepEqual(JSON.parse(refused.stdout).error.items, ["R3", "R1"]);
    // A linked type holds its methods (graph ownership links): Repo's Load
    // calls Save, and a new Repo method makes the type's item built.
    for (const [id, selector] of [
      ["R4", "Repo"],
      ["R5", "Save"],
    ]) {
      await createRequirement({ ...options, id, title: id });
      await createCodeLink({ ...options, record: id, selector });
    }
    assert.ok(
      (await planDrift(options)).unplanned.some(
        (d) => d.from === "plan:R4" && d.to === "plan:R5",
      ),
    );
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R4" }],
    });
    const r4 = async () =>
      (await planVersionStatus(options)).version.items.find(
        (i) => i.item === "R4",
      ).state;
    assert.equal(await r4(), "planned");
    await writeFile(
      join(root, "gopkg", "store.go"),
      goSource + "\nfunc (r *Repo) Count() int { return 0 }\n",
    );
    assert.equal(await r4(), "built");
    // A Rust impl belongs to its type too: editing a method in `impl Index`
    // makes the item linked to the struct built.
    await createRequirement({ ...options, id: "R6", title: "R6" });
    await createCodeLink({
      ...options,
      record: "R6",
      selector: "rs/src/lib.rs:1",
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R6" }],
    });
    const r6 = async () =>
      (await planVersionStatus(options)).version.items.find(
        (i) => i.item === "R6",
      ).state;
    assert.equal(await r6(), "planned");
    await writeFile(
      join(root, "rs", "src", "lib.rs"),
      rustSource.replace("k * 2", "k * 3"),
    );
    assert.equal(await r6(), "built");
    // Two records linking the same symbol both own its connections: R7
    // shares R1's `start`, which R2's `inner` calls, so R7 depends-on R2 holds.
    await createRequirement({ ...options, id: "R7", title: "Shared start" });
    await createCodeLink({ ...options, record: "R7", selector: "start" });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R7", connections: [{ kind: "depends-on", to: "R2" }] }],
    });
    assert.deepEqual(
      (await planDrift(options)).unconfirmed.map((d) => [d.from, d.to]),
      [["plan:R3", "plan:R1"]],
    );
    // An unresolved link leaves a planned connection unconfirmed only when
    // it could be that connection: `sink.flush()` cannot reach `start`,
    // `host.start(1)` can, and the reason names it. That one caller is known
    // to hand over another `start` rules this one out for none: `sink` may be it.
    // `held.run()` shows `One.run` as possible only: that builds nothing.
    await writeFile(
      join(root, "ts", "report.ts"),
      "declare const sink: any;\nexport function report() { sink.flush(); }\nexport function relay(host: any) { host.start(1); }\nclass Known { start(n: number) { void n; } }\nrelay(new Known());\nrelay(sink);\nclass One { run() {} }\nclass Two { run() {} }\nfunction same<T>(x: T) { return x; }\nexport function asks(pick: boolean) { const held = same(pick ? new One() : new Two()); held.run(); }\n",
    );
    for (const [id, selector] of [
      ["R8", "report"],
      ["R9", "relay"],
      ["R10", "asks"],
      ["R11", "One.run"],
    ]) {
      await createRequirement({ ...options, id, title: id });
      await createCodeLink({ ...options, record: id, selector });
    }
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        ["R8", "R1"],
        ["R9", "R1"],
        ["R10", "R11"],
      ].map(([item, to]) => ({ item, connections: [{ kind: "calls", to }] })),
    });
    const gaps = await planDrift(options);
    assert.deepEqual(
      [
        gaps.missing.map((d) => [d.from, d.to, d.kind]),
        gaps.unconfirmed.map((d) => [d.from, d.to, d.reason]),
      ],
      [
        [["plan:R8", "plan:R1", "calls"]],
        [
          [
            "plan:R3",
            "plan:R1",
            "no code connects them, and a dependency need not be a code connection",
          ],
          [
            "plan:R9",
            "plan:R1",
            "an unresolved calls to host.start in ts/report.ts",
          ],
          [
            "plan:R10",
            "plan:R11",
            "an unresolved calls to held.run in ts/report.ts",
          ],
        ],
      ],
    );
    // CLI, as MCP: a decision settled by its status; records that connect
    // to each other created in one step; every version listed.
    const decision = await pym(
      root,
      "plan",
      "add",
      "D9",
      "--title",
      "Keep counts",
      "--kind",
      "decision",
      "--status",
      "accepted",
      "--json",
    );
    assert.equal(decision.code, 0, decision.stdout + decision.stderr);
    assert.equal(
      JSON.parse(decision.stdout).version.items.find((i) => i.item === "D9")
        .state,
      "accepted",
    );
    const records = join(root, "records.json");
    await writeFile(
      records,
      JSON.stringify([
        {
          item: "F1",
          title: "Front",
          connections: [{ kind: "calls", to: "F2" }],
        },
        { item: "F2", title: "Back" },
      ]),
    );
    const both = await pym(root, "plan", "add", "--file", records);
    assert.equal(both.code, 0, both.stdout + both.stderr);
    const versions = JSON.parse(
      (await pym(root, "plan", "versions", "--json")).stdout,
    );
    assert.deepEqual(
      versions.versions.map((v) => [v.id, v.status]),
      [
        ["v3", "open"],
        ["v2", "finished"],
        ["v1", "finished"],
      ],
    );
    // Planned code that is deleted shows in the open version, whether or
    // not its record is in that version (R5 never was).
    await rm(join(root, "gopkg", "store.go"));
    const gone = (await planVersionStatus(options)).version;
    assert.deepEqual(
      [gone.missingCode.map((m) => m.item), gone.missingCodeTotal],
      [["R4", "R5"], 2],
    );
    // A version in an earlier release's one-file form, loaded, then changed:
    // the folder keeps only the version's files as made now.
    const designDir = join(root, ".pymtheg/design"),
      v3Folder = join(designDir, "versions/v3");
    const { record: v3Record, ...v3Version } = JSON.parse(
      await readFile(join(v3Folder, "version.json"), "utf8"),
    );
    const v3Entries = await Promise.all(
      (await readdir(join(v3Folder, "entries"))).map(async (name) =>
        (await readFile(join(v3Folder, "entries", name), "utf8")).trim(),
      ),
    );
    const reader = await openArchitectureStore(root, { readOnly: true });
    const v3Hash = reader.db
      .prepare("SELECT hash FROM shared_record_ids WHERE id=?")
      .get(v3Record).hash;
    closeArchitectureStore(reader);
    await writeFile(
      join(designDir, "versions/v3.jsonl"),
      [
        JSON.stringify({
          ...v3Version,
          record: { id: v3Record, hash: v3Hash },
        }),
        ...v3Entries,
      ].join("\n") + "\n",
    );
    await rm(v3Folder, { recursive: true });
    assert.equal(await loadDesignText(root), "rebuilt");
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "L1", title: "Legacy" }],
    });
    assert.ok(!existsSync(join(designDir, "versions/v3.jsonl")));
    // An added record renamed, then removed, then the folder is checked.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "T1", title: "Temporary" }],
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "T2", renameFrom: "T1" }],
    });
    await removePlanRecord({ ...options, item: "T2" });
    // A record renamed and kept: the ID it left is added to it, and the
    // store's text and the folder's file give its fields in one order.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "T3", title: "Kept" }],
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "T4", renameFrom: "T3" }],
    });
    // A version of many entries, its entries changed one at a time (each
    // save makes only the entry files that changed): one changed, one
    // added, one removed (dropped, then its record removed). The version is
    // finished below, its rest carried.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: Array.from({ length: 300 }, (_, i) => ({
        item: `M${i}`,
        title: `Many ${i}`,
      })),
    });
    await changePlanVersion({
      ...options,
      action: "drop",
      item: "M7",
      reason: "Not needed",
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "M300", title: "One more" }],
    });
    await changePlanVersion({
      ...options,
      action: "drop",
      item: "M8",
      reason: "Gone",
    });
    await removePlanRecord({ ...options, item: "M8" });
    // The folder, after a save, as a full rewrite of the store gives it.
    const asFullRewrite = async (label) => {
      const now = await openArchitectureStore(root, { readOnly: true });
      try {
        assert.deepEqual(
          await readDesignText(root),
          designText(storeDesignContent(now)),
          label,
        );
      } finally {
        closeArchitectureStore(now);
      }
    };
    // An entry whose record is called "version", beside its version's own
    // file: only that file is the version's.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "version", title: "Called version" }],
    });
    await changePlanVersion({
      ...options,
      action: "drop",
      item: "M12",
      reason: "Not now",
    });
    await asFullRewrite("an entry called version");
    // A version renamed (its row alone; its entries keep the old ID) and
    // back: the files under the name it left go with it.
    for (const [from, to] of [
      ["v2", "v2-renamed"],
      ["v2-renamed", "v2"],
    ]) {
      const renaming = await openArchitectureStore(root, { writer });
      try {
        renaming.db
          .prepare("UPDATE plan_versions SET id = ? WHERE id = ?")
          .run(to, from);
        await saveDesignText(renaming);
      } finally {
        closeArchitectureStore(renaming);
      }
      await asFullRewrite(`version ${from} renamed ${to}`);
    }
    // A folder held while entries were tracked only by their version (an
    // earlier release's form "2"): an entry changed then, its change not
    // recorded one by one, is made with every other at the next save.
    {
      const older = await openArchitectureStore(root, { writer });
      try {
        older.db.exec(
          "UPDATE plan_version_entries SET reason = 'Older' WHERE version = 'v3' AND item = 'M11'",
        );
        older.db.exec(
          "DELETE FROM design_text_changes WHERE id LIKE 'row:entry:%'",
        );
        older.db.exec(
          "UPDATE meta SET value = '2' WHERE key = 'design-text-tracked'",
        );
        assert.equal(await saveDesignText(older), "written");
      } finally {
        closeArchitectureStore(older);
      }
    }
    // Every write left the committed design text whole: a file per record,
    // version, link and change, reading back exactly as the store holds it.
    const text = await readDesignText(root);
    for (const path of ["plan/records/R1.json", "versions/v1/version.json"])
      assert.ok(text.has(path), path);
    const store = await openArchitectureStore(root, { readOnly: true });
    try {
      const held = storeDesignContent(store);
      assert.ok(held.design.codeLinks.length && held.design.changes.length);
      assert.equal(
        [...text.keys()].filter((p) => p.startsWith("links/")).length,
        held.design.codeLinks.length,
      );
      assert.deepEqual(parseDesignText(text), held);
      // Byte for byte what a full rewrite of the store's design gives,
      // though each write wrote only the files it changed; and the digest
      // and manifest each write changed by its files alone are the whole
      // folder's.
      assert.deepEqual(text, designText(held));
      // What the changes since the folder was held make is what a full
      // remake makes.
      const made = changedNextText(
        store,
        mapDigests(new Map([...text].map(([p, t]) => [p, fileDigest(t)]))),
        store.db
          .prepare("SELECT value FROM meta WHERE key='design-text-plan'")
          .get()?.value,
        [],
      );
      assert.deepEqual(made.digests, fullNext(store).digests);
      assert.ok(
        !text.has("plan/records/T1.json") && !text.has("plan/records/T2.json"),
      );
      assert.equal(heldDigest(store), designTextHash(text));
      assert.deepEqual(
        new Map([...readManifest(store.db)].map(([p, e]) => [p, e.digest])),
        new Map([...text].map(([p, t]) => [p, fileDigest(t)])),
      );
    } finally {
      closeArchitectureStore(store);
    }
    // A save through another connection (a CLI save while Studio is open)
    // is seen by one that read the manifest before it; one that leaves the
    // manifest's mark as it was (a writer of an older release) has the next
    // save check the manifest in full. The digest is kept in the sorted
    // form every release computes, so an older Studio still running after
    // an upgrade reads a folder changed outside as changed and loads it;
    // and a load such a release left part way (its loading mark set, the
    // store's digest not yet) is finished, not refused or written over.
    const open = await openArchitectureStore(root);
    const mark = (key, value) =>
      open.db
        .prepare(
          "INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(key, value);
    const sortedDigest = (text) =>
      hashPartsOf(
        [...text]
          .map(([p, t]) => [p, fileDigest(t)])
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .flat(),
      );
    try {
      const before = readManifest(open.db),
        manifestMark = open.db
          .prepare("SELECT value FROM meta WHERE key='design-text-manifest'")
          .get().value;
      const saveR2 = (note) =>
        changePlanVersion({
          ...options,
          action: "plan",
          items: [{ item: "R2", note }],
        });
      await saveR2("Seen");
      mark("design-text-manifest", manifestMark);
      assert.notEqual(
        readManifest(open.db).get("plan/records/R2.json").digest,
        before.get("plan/records/R2.json").digest,
      );
      await saveR2("Seen again");
      let now = await readDesignText(root);
      assert.ok(now.get("plan/records/R2.json").includes("Seen again"));
      assert.equal(heldDigest(open), sortedDigest(now));
      const r2 = join(root, ".pymtheg/design/plan/records/R2.json");
      await writeFile(
        r2,
        (await readFile(r2, "utf8")).replace("Seen again", "Edited outside"),
      );
      now = await readDesignText(root);
      mark("design-text", "a store changed since");
      mark("design-text-loading", sortedDigest(now));
      assert.equal(await loadDesignText(root), "rebuilt");
      assert.equal(heldDigest(open), sortedDigest(now));
      assert.equal(
        open.db
          .prepare("SELECT 1 FROM meta WHERE key='design-text-loading'")
          .get(),
        undefined,
      );
      // A further edit of a record's file outside, on a store whose head is
      // that full load, is loaded from that file alone on a read
      // (design-contained-edit.ts), storing what a full load of the folder
      // stores: of two copies of the project edited alike, one read and one
      // loaded in full store the same. A links change is loaded in full
      // either way.
      const { containedEdits } = await import(
        "../dist/architecture/design-contained-edit.js"
      );
      const { DatabaseSync } = await import("node:sqlite");
      const stored = (at) => {
        const db = new DatabaseSync(storagePath(at, "planning"), {
          readOnly: true,
        });
        try {
          const all = (sql, ...args) =>
            db
              .prepare(sql)
              .all(...args)
              .map((row) => JSON.stringify(row));
          const head = db
            .prepare("SELECT value FROM meta WHERE key='active'")
            .get().value;
          return {
            documents: all(
              "SELECT d.path, d.hash FROM documents d JOIN checkpoints c ON c.snapshot = d.revision WHERE c.id = ? ORDER BY d.path",
              head,
            ),
            rows: all("SELECT * FROM plan_records ORDER BY document, position"),
            links: all(
              "SELECT * FROM plan_record_links ORDER BY document, position, ordinal",
            ),
            history: all(
              "SELECT seq, document, id, change, body FROM plan_record_history ORDER BY seq",
            ),
            manifest: all(
              "SELECT path, digest FROM design_text_files ORDER BY path",
            ),
            meta: db
              .prepare("SELECT key, value FROM meta ORDER BY key")
              .all()
              .filter((m) => m.key !== "active")
              .map((m) => [m.key, m.value === head ? "head" : m.value]),
          };
        } finally {
          db.close();
        }
      };
      const readCopy = await mkdtemp(join(tmpdir(), "pym-contained-")),
        fullCopy = await mkdtemp(join(tmpdir(), "pym-contained-"));
      const editBoth = async (change) => {
        for (const at of [readCopy, fullCopy]) {
          const file = join(at, ".pymtheg/design/plan/records/R2.json");
          const record = JSON.parse(await readFile(file, "utf8"));
          await writeFile(file, JSON.stringify(change(record), null, 2) + "\n");
        }
      };
      try {
        for (const [change, fromFile] of [
          [(r) => ({ ...r, title: "Retitled outside" }), 1],
          [
            (r) => ({
              ...r,
              links: [{ kind: "depends-on", target: "plan:R1" }],
            }),
            0,
          ],
        ]) {
          for (const at of [readCopy, fullCopy]) {
            await rm(at, { recursive: true, force: true });
            await cp(root, at, { recursive: true });
          }
          await editBoth(change);
          const before = containedEdits();
          assert.equal(
            await loadDesignText(readCopy, undefined, false),
            "rebuilt",
          );
          assert.equal(containedEdits(), before + fromFile);
          assert.equal(await loadDesignText(fullCopy), "rebuilt");
          assert.equal(containedEdits(), before + fromFile);
          assert.deepEqual(stored(readCopy), stored(fullCopy));
        }
      } finally {
        await rm(readCopy, { recursive: true, force: true });
        await rm(fullCopy, { recursive: true, force: true });
      }
    } finally {
      closeArchitectureStore(open);
    }
    // A save keeps the stat key of each design file older than the racy
    // window, so later checks need not read it again; a key recorded within
    // the window of a file's modification is not kept, so an edit made in
    // the same clock tick is read (`settledKey`). Whether a file the save
    // wrote is past the window when the save records it depends on how long
    // the save took, so a written file keeps no key or its own.
    const designRoot = join(root, ".pymtheg/design");
    const earlier = new Date("2020-01-01T00:00:00Z");
    for (const path of text.keys())
      await utimes(join(designRoot, path), earlier, earlier);
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", note: "Keyed" }],
    });
    assert.deepEqual(
      [
        settledKey("key", 5_000_000_000n, 6_000_000_000n),
        settledKey("key", 3_000_000_000n, 6_000_000_000n),
      ],
      ["", "key"],
    );
    const keyed = await openArchitectureStore(root, { readOnly: true });
    try {
      const rows = keyed.db
        .prepare("SELECT path, stat FROM design_text_files")
        .all();
      const written = async (path) =>
        (await stat(join(designRoot, path))).mtimeMs > earlier.getTime();
      assert.ok(await written("plan/records/R2.json"));
      for (const { path, stat: key } of rows) {
        const own = statKey(
          await stat(join(designRoot, path), { bigint: true }),
        );
        if (await written(path)) assert.ok(key === "" || key === own, path);
        else assert.equal(key, own, path);
      }
      // The window is taken when a written file is checked: one checked
      // within it keeps no key though the manifest is recorded later (a
      // slow save), so an edit made in the tick of the write is read.
      const r2 = "plan/records/R2.json",
        r2Stat = await stat(join(designRoot, r2), { bigint: true }),
        r2Digest = fileDigest(await readFile(join(designRoot, r2), "utf8"));
      const checkedAfter = async (ns) =>
        (await writtenStat(root, r2, r2Digest, r2Stat.mtimeNs + ns)).stat;
      const racy = await checkedAfter(1_000_000_000n);
      assert.deepEqual(
        [
          racy,
          settledKey(racy, r2Stat.mtimeNs, r2Stat.mtimeNs + 3_000_000_000n),
          await checkedAfter(3_000_000_000n),
        ],
        ["", "", statKey(r2Stat)],
      );
    } finally {
      closeArchitectureStore(keyed);
    }
    // A read takes a file whose stat key the manifest holds from the
    // manifest, unread; a same-size edit with a new modification time is
    // read, and loaded.
    const r2File = join(designRoot, "plan/records/R2.json"),
      r2Text = await readFile(r2File, "utf8");
    // Older than the racy window: a write's check keeps its stat key.
    await utimes(r2File, earlier, earlier);
    assert.equal(await loadDesignText(root), "current");
    assert.ok(r2Text.includes("Keyed"));
    // The read's own check, with the file keyed: taken from the manifest.
    const manifestKey = async () => {
      const s = await openArchitectureStore(root, { readOnly: true });
      try {
        return s.db
          .prepare("SELECT stat FROM design_text_files WHERE path=?")
          .get("plan/records/R2.json").stat;
      } finally {
        closeArchitectureStore(s);
      }
    };
    assert.deepEqual(
      [
        (await manifestKey()) !== "",
        await loadDesignText(root, undefined, false),
      ],
      [true, "current"],
    );
    await writeFile(r2File, r2Text.replace("Keyed", "Keyes"));
    const edited = new Date("2030-01-01T00:00:00Z");
    await utimes(r2File, edited, edited);
    assert.equal(await loadDesignText(root, undefined, false), "rebuilt");
    assert.equal(
      (await planItemDetail({ ...options, item: "R2" })).note,
      "Keyes",
    );
    // Files given new times and inodes but not new text (a checkout, copy or
    // restore): a read leaves the store as it is (it may be a read-only or
    // backup open), and the next write's check keeps their new keys.
    const later = new Date("2021-01-01T00:00:00Z");
    for (const path of text.keys())
      await utimes(join(designRoot, path), later, later);
    const keysMatch = async () => {
      const store = await openArchitectureStore(root, { readOnly: true });
      try {
        for (const { path, stat: key } of store.db
          .prepare("SELECT path, stat FROM design_text_files WHERE stat<>''")
          .all()) {
          const now = await stat(join(designRoot, path), { bigint: true });
          if (key !== `${now.size}:${now.mtimeNs}:${now.ctimeNs}:${now.ino}`)
            return path;
        }
        return true;
      } finally {
        closeArchitectureStore(store);
      }
    };
    await planVersionStatus(options);
    assert.notEqual(await keysMatch(), true);
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R2", note: "Keyed again" }],
    });
    assert.equal(await keysMatch(), true);
    // A clone has the folder but no database: its first command loads it,
    // with the same versions, links and link history.
    const clone = await mkdtemp(join(tmpdir(), "pym-code-links-clone-"));
    const local = [".pymtheg/shared", ".pymtheg/rebuildable"].map((p) =>
      join(root, p),
    );
    await cp(root, clone, {
      recursive: true,
      filter: (path) => !local.some((p) => path.startsWith(p)),
    });
    const cloned = { root: clone, writer };
    const designAt = async (at) => {
      const s = await openArchitectureStore(at, { readOnly: true });
      try {
        return storeDesignContent(s);
      } finally {
        closeArchitectureStore(s);
      }
    };
    try {
      assert.deepEqual(
        (await codeLinkHistory(cloned)).entries,
        (await codeLinkHistory(options)).entries,
      );
      assert.deepEqual(await designAt(clone), await designAt(root));
      // The design's changes are read without the index commits: the same
      // as every recorded change filtered.
      const held = await openArchitectureStore(root, { readOnly: true });
      try {
        const design = exportDesignData(held.db),
          ids = new Set(design.records.map((r) => r.id)),
          all = recordedChangeList(held.db);
        assert.ok(design.changes.length && design.changes.length < all.length);
        assert.deepEqual(
          design.changes,
          all.filter((c) => designChange(c, ids)),
        );
      } finally {
        closeArchitectureStore(held);
      }
      // The clone lacks the checkpoint finished v1 ended on; its rows keep
      // their records' titles.
      const titles = async (o) =>
        (
          await planVersionStatus({ ...o, noSync: true, version: "v1" })
        ).version.items.map((i) => [i.item, i.title]);
      assert.deepEqual(await titles(cloned), await titles(options));
      assert.ok((await titles(cloned)).every(([, title]) => title));
      // A pull that changes a record is loaded by the next command.
      const r2 = join(clone, ".pymtheg/design/plan/records/R2.json");
      const edit = async (title) => {
        const record = JSON.parse(await readFile(r2, "utf8"));
        await writeFile(
          r2,
          JSON.stringify({ ...record, title }, null, 2) + "\n",
        );
      };
      await edit("Pulled title");
      await codeLinkHistory(cloned);
      const titleOf = async () =>
        JSON.parse(
          (await designAt(clone)).documents.find(
            (d) => d.path === "architecture/plan.json",
          ).text,
        ).items.find((i) => i.id === "R2").title;
      assert.equal(await titleOf(), "Pulled title");
      // A loaded record holding a number JavaScript cannot keep exactly is
      // read with that number's literal, as any plan document is.
      const pulled = await readFile(r2, "utf8");
      await writeFile(
        r2,
        JSON.stringify({ ...JSON.parse(pulled), budget: 0 }, null, 2).replace(
          '"budget": 0',
          '"budget": 12345678901234567890',
        ),
      );
      await codeLinkHistory(cloned);
      const exactAt = await openArchitectureStore(clone, { readOnly: true });
      try {
        const row = exactAt.db
          .prepare(
            "SELECT r.exact, d.exact_numbers FROM plan_records r JOIN plan_documents d ON d.document = r.document WHERE r.id = 'R2'",
          )
          .get();
        assert.equal(row.exact_numbers, 1);
        assert.equal(
          JSON.parse(row.exact).budget.$exactNumber,
          "12345678901234567000",
        );
      } finally {
        closeArchitectureStore(exactAt);
      }
      await writeFile(r2, pulled);
      await codeLinkHistory(cloned);
      // A save's plan values are its own: a read outside its async context,
      // even while it runs, parses the text afresh.
      const value = JSON.parse(pulled),
        text = JSON.stringify(value);
      let release;
      const saving = new Promise((resolve) => (release = resolve));
      const inside = withKnownJson([[text, value]], async () => {
        const read = readArchitectureJson(text).value;
        await saving;
        return read;
      });
      const outside = readArchitectureJson(text).value;
      release();
      assert.equal(await inside, value);
      assert.notEqual(outside, value);
      assert.deepEqual(outside, value);
      // A read that meets a write under way waits for it: a file edited
      // outside before that write ends is loaded, not taken as the write's.
      const during = await openArchitectureStore(clone, { writer });
      // Started as another request would: outside the writer's hold.
      const read = AsyncResource.bind(() =>
        loadDesignTextForRead(clone, writer),
      );
      let reading;
      try {
        await withDesignLock(clone, async () => {
          await setMeta(during, { [dirty]: "1" });
          reading = read();
          await edit("Edited during a write");
          await setMeta(during, { [dirty]: null });
        });
      } finally {
        closeArchitectureStore(during);
      }
      assert.equal(await reading, "rebuilt");
      assert.equal(await titleOf(), "Edited during a write");
      await edit("Pulled title");
      await codeLinkHistory(cloned);
      // A merge left Git's conflict markers in a record: reported, not loaded.
      const merged = await readFile(r2, "utf8");
      await writeFile(
        r2,
        `<<<<<<< HEAD\n${merged}=======\n${merged.replace("Pulled title", "Theirs")}>>>>>>> topic\n`,
      );
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /merge conflicts in \.pymtheg\/design\/: plan\/records\/R2\.json.*two different new records, give one of them another ID/,
      );
      assert.equal(await titleOf(), "Pulled title");
      await writeFile(r2, merged);
      // A merge resolved by dropping R2's line from plan/order: refused
      // naming the file, and R2.json is kept.
      const order = join(clone, ".pymtheg/design/plan/order");
      const lines = await readFile(order, "utf8");
      await writeFile(order, lines.replace(/^R2\n/m, ""));
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /plan\/records\/R2\.json is not in plan\/order/,
      );
      assert.equal(await readFile(r2, "utf8"), merged);
      await writeFile(order, lines);
      // R2.json respelled r2.json where the old spelling still opens it (a
      // file system that ignores case, as macOS does by default; here its
      // path is opened as r2.json): refused as any rename the order lacks.
      const respelled = join(clone, ".pymtheg/design/plan/records/r2.json");
      const fs = createRequire(import.meta.url)("node:fs");
      const { lstatSync, readFileSync } = fs;
      const spelled = (path) =>
        String(path)
          .replaceAll("\\", "/")
          .endsWith("/.pymtheg/design/plan/records/R2.json")
          ? respelled
          : path;
      fs.lstatSync = (path, ...rest) => lstatSync(spelled(path), ...rest);
      fs.readFileSync = (path, ...rest) => readFileSync(spelled(path), ...rest);
      syncBuiltinESMExports();
      await rename(r2, respelled);
      try {
        await assert.rejects(
          () => codeLinkHistory(cloned),
          /plan\/records\/r2\.json is not in plan\/order/,
        );
      } finally {
        Object.assign(fs, { lstatSync, readFileSync });
        syncBuiltinESMExports();
        await rename(respelled, r2);
      }
      // A file that is not the design's is never read (so never removed);
      // an invalid value, an oversized file or the loss of the last
      // document is refused and nothing is loaded.
      const design = join(clone, ".pymtheg/design");
      await writeFile(join(design, "notes.md"), "notes\n");
      assert.ok(!(await readDesignText(clone)).has("notes.md"));
      const v1 = join(design, "versions/v1/version.json");
      const header = await readFile(v1, "utf8");
      await writeFile(
        v1,
        header.replace(/"status": "\w+"/, '"status": "opne"'),
      );
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /invalid status for "v1"/,
      );
      await writeFile(v1, header);
      // A record file without a field the schema defaults (`links`) takes
      // the default; a record that is really invalid is refused by its file
      // name, never read as an empty plan, and no write runs on it.
      const r2Text = await readFile(r2, "utf8");
      const unlinked = JSON.parse(r2Text);
      delete unlinked.links;
      await writeFile(r2, JSON.stringify(unlinked, null, 2) + "\n");
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R2" })).title,
        "Pulled title",
      );
      // A store an earlier release left holding this folder, its plan read
      // as no plan (no rows, under that release's rules), reads the records
      // after the upgrade: the folder is loaded again once.
      const older = await openArchitectureStore(clone, { writer });
      older.db.exec(
        "DELETE FROM plan_records; DELETE FROM plan_record_links; UPDATE meta SET value = '5' WHERE key = 'plan_rows_rule'; DELETE FROM meta WHERE key = 'design-text-rule'",
      );
      closeArchitectureStore(older);
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R2" })).title,
        "Pulled title",
      );
      const upgraded = await openArchitectureStore(clone, { readOnly: true });
      assert.equal(
        upgraded.db
          .prepare("SELECT value FROM meta WHERE key = 'design-text-rule'")
          .get()?.value,
        "2",
      );
      closeArchitectureStore(upgraded);
      // The default is not a change: a write to R1 beside it saves, and the
      // next read finds no conflict.
      await changePlanVersion({
        ...cloned,
        action: "plan",
        items: [{ item: "R1", title: "Edited beside" }],
      });
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R1" })).title,
        "Edited beside",
      );
      // A version entry file without its `reason`, and a document naming the
      // plan schema with one invalid record, are refused by name too, by a
      // command and by doctor's check.
      const entryPath = [...(await readDesignText(clone)).keys()].find((p) =>
        /^versions\/[^/]+\/entries\//.test(p),
      );
      const entryFile = join(design, entryPath),
        entryText = await readFile(entryFile, "utf8");
      const unreasoned = JSON.parse(entryText);
      delete unreasoned.reason;
      await writeFile(entryFile, JSON.stringify(unreasoned) + "\n");
      await assert.rejects(
        () => planItemDetail({ ...cloned, item: "R1" }),
        new RegExp(
          `${entryPath.replace(/[.%]/g, "\\$&")} is not valid: reason`,
        ),
      );
      await writeFile(entryFile, entryText);
      const extra = join(design, "documents/extra-plan.json");
      await mkdir(join(design, "documents"), { recursive: true });
      await writeFile(
        extra,
        JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            { ...newPlanItem("X1"), title: "Valid" },
            { ...newPlanItem("X99"), title: "Invalid", status: "done" },
          ],
        }),
      );
      for (const run of [
        () => planItemDetail({ ...cloned, item: "R1" }),
        async () => checkDesignText(clone),
      ])
        await assert.rejects(
          run,
          /documents\/extra-plan\.json is not a valid plan: record X99, status/,
        );
      await rm(extra);
      // A store an earlier release loaded (no rule mark) whose folder has a
      // record file not in the form this release writes (minified): the
      // next read loads the folder as a store holding none would, checks it
      // as that load does, and never writes the folder. A valid plan
      // document added since loads; an invalid one is refused by name.
      // Its fields in another order too: the store holds what it would
      // from the file in its own form.
      const r2Own = await readFile(r2, "utf8");
      await writeFile(
        r2,
        JSON.stringify(
          Object.fromEntries(
            Object.entries(JSON.parse(await readFile(r2))).reverse(),
          ),
        ),
      );
      await planItemDetail({ ...cloned, item: "R2" });
      // Held so, the minified file is not a write of the store's: a later
      // change to the folder loads, never a conflict.
      const r1 = join(design, "plan/records/R1.json");
      await writeFile(
        r1,
        JSON.stringify(
          { ...JSON.parse(await readFile(r1, "utf8")), title: "Pulled one" },
          null,
          2,
        ) + "\n",
      );
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R1" })).title,
        "Pulled one",
      );
      // A save writes only what it changes: an edit of R1 leaves the
      // minified R2 as the folder holds it, byte for byte, and the next
      // check finds the folder held (nothing to load). A later edit of R1
      // made outside still loads.
      const minified = await readFile(r2, "utf8");
      await changePlanVersion({
        ...cloned,
        action: "plan",
        items: [{ item: "R1", title: "Saved beside" }],
      });
      assert.equal(await readFile(r2, "utf8"), minified);
      assert.equal(await loadDesignText(clone), "current");
      await writeFile(
        r1,
        JSON.stringify(
          { ...JSON.parse(await readFile(r1, "utf8")), title: "Pulled two" },
          null,
          2,
        ) + "\n",
      );
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R1" })).title,
        "Pulled two",
      );
      assert.equal(await readFile(r2, "utf8"), minified);
      // What the reload stored of R2 is its own form, not its file's.
      {
        const held = await openArchitectureStore(clone, { readOnly: true });
        try {
          assert.equal(
            designText(storeDesignContent(held)).get("plan/records/R2.json"),
            r2Own,
          );
        } finally {
          closeArchitectureStore(held);
        }
      }
      const ruleMark = async () => {
        const s = await openArchitectureStore(clone, { readOnly: true });
        try {
          return s.db
            .prepare("SELECT value FROM meta WHERE key = 'design-text-rule'")
            .get()?.value;
        } finally {
          closeArchitectureStore(s);
        }
      };
      const asEarlier = async () => {
        const s = await openArchitectureStore(clone, { writer });
        try {
          await holdFolder(
            s,
            readManifest(s.db),
            scanDesignFolder(clone, new Map(), true),
            [],
          );
          s.db.exec("DELETE FROM meta WHERE key = 'design-text-rule'");
        } finally {
          closeArchitectureStore(s);
        }
      };
      const xPlan = (status) =>
        JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            { ...newPlanItem("X1"), title: "Valid" },
            { ...newPlanItem("X99"), title: "Second", status },
          ],
        });
      await asEarlier();
      await writeFile(extra, xPlan("proposed"));
      assert.equal(
        (await planItemDetail({ ...cloned, item: "X1" })).title,
        "Valid",
      );
      assert.equal(await ruleMark(), "2");
      await writeFile(extra, xPlan("done"));
      await asEarlier();
      const heldBefore = await readDesignText(clone);
      await assert.rejects(
        () => planItemDetail({ ...cloned, item: "X1" }),
        /extra-plan\.json is not a valid plan: record X99, status/,
      );
      assert.deepEqual(await readDesignText(clone), heldBefore);
      assert.equal(await ruleMark(), undefined);
      // A plan document that does not parse (a trailing comma) is refused
      // with its line and column, by a command and by doctor's check.
      await writeFile(
        extra,
        '{\n  "schema": "pymtheg.plan/v1",\n  "items": [],\n}\n',
      );
      for (const run of [
        () => planItemDetail({ ...cloned, item: "R1" }),
        async () => checkDesignText(clone),
        // As doctor shows it.
        async () => {
          try {
            checkDesignText(clone);
          } catch (error) {
            throw Error(errorMessage(error), { cause: error });
          }
        },
      ])
        await assert.rejects(
          run,
          /extra-plan\.json is not valid JSON at line 4, column 1/,
        );
      await rm(extra);
      // Record files without the plan's own document are refused by its
      // name, never read as no plan.
      const planHeader = join(design, "plan/document.json"),
        headerAside = join(clone, "document-aside.json");
      await writeFile(join(design, "documents/readme.md"), "# Readme\n");
      await rename(planHeader, headerAside);
      for (const run of [
        () => planItemDetail({ ...cloned, item: "R1" }),
        async () => checkDesignText(clone),
      ])
        await assert.rejects(run, /plan\/document\.json is missing/);
      await rename(headerAside, planHeader);
      await rm(join(design, "documents/readme.md"));
      await writeFile(
        r2,
        JSON.stringify({ ...unlinked, status: "done" }, null, 2) + "\n",
      );
      const folderBefore = await readDesignText(clone);
      for (const run of [
        () => planItemDetail({ ...cloned, item: "R1" }),
        () => changePlanVersion({ ...cloned, action: "drop", item: "R1" }),
      ])
        await assert.rejects(run, /plan\/records\/R2\.json .*status/);
      assert.deepEqual(await readDesignText(clone), folderBefore);
      await writeFile(r2, r2Text);
      // Fixed in the folder, the next command loads it, under this rule.
      assert.equal(
        (await planItemDetail({ ...cloned, item: "R2" })).title,
        "Pulled title",
      );
      assert.equal(await ruleMark(), "2");
      await mkdir(join(design, "documents"), { recursive: true });
      const big = join(design, "documents/big.md");
      await writeFile(big, Buffer.alloc(16 * 1024 * 1024 + 1, 0x78));
      // With a second fault later in path order (a link, which a check by
      // the manifest leaves to a walk in order), the first is refused.
      const link = join(design, "plan/records/zz-link.json");
      await symlink(r2, link);
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /larger than the 16 MiB limit/,
      );
      await rm(big);
      // Read whole with no store (each file opened once), the link is
      // refused as a walk refuses it.
      const store = join(clone, ".pymtheg/shared/architecture.sqlite");
      await rename(store, store + "-aside");
      try {
        await assert.rejects(
          () => codeLinkHistory(cloned),
          /zz-link\.json must be a regular file/,
        );
      } finally {
        await rename(store + "-aside", store);
      }
      await rm(link);
      // A new record file too large is refused by the check, before the
      // design lock (here unreadable) is taken.
      const large = join(design, "plan/records/zz.json");
      await writeFile(large, Buffer.alloc(16 * 1024 * 1024 + 1, 0x78));
      const lock = join(clone, ".pymtheg/shared/design.lock");
      await chmod(lock, 0);
      try {
        await assert.rejects(
          () => codeLinkHistory(cloned),
          /zz\.json is larger than the 16 MiB limit/,
        );
      } finally {
        await chmod(lock, 0o644);
        await rm(large);
      }
      const aside = ["plan", "documents"].map((p) => [
        join(design, p),
        join(clone, p + "-aside"),
      ]);
      for (const [from, to] of aside) await rename(from, to);
      await assert.rejects(
        () => codeLinkHistory(cloned),
        /last design document was removed/,
      );
      for (const [from, to] of aside) await rename(to, from);
      assert.equal(await titleOf(), "Pulled title");
      // The database and the folder changed different files: both are kept.
      const direct = await openArchitectureStore(clone, { writer });
      const [linked] = storeCodeLinkRows(direct);
      await writeStoreCodeLink(
        direct,
        JSON.stringify(["plan:R2", "local-only"]),
        JSON.parse(linked.body),
      );
      closeArchitectureStore(direct);
      await edit("Pulled again");
      await codeLinkHistory(cloned);
      assert.equal(await titleOf(), "Pulled again");
      const together = await openArchitectureStore(clone, { readOnly: true });
      assert.ok(
        storeCodeLinkRows(together).some(({ key }) =>
          key.includes("local-only"),
        ),
      );
      closeArchitectureStore(together);
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
    // CLI finish --rest carries every item left into the next version, in
    // the same change; another value is refused before anything is saved.
    const badRest = await pym(root, "plan", "finish", "v4", "--rest", "keep");
    assert.equal(badRest.code, 3);
    const rested = await pym(
      root,
      "plan",
      "finish",
      "v4",
      "--rest",
      "carry",
      "--reason",
      "Next round",
    );
    assert.equal(rested.code, 0, rested.stdout + rested.stderr);
    // The finish changed every entry of a version of hundreds, a save of
    // their files alone: the folder is still a full rewrite's.
    {
      const finished = await openArchitectureStore(root, { readOnly: true });
      try {
        assert.deepEqual(
          await readDesignText(root),
          designText(storeDesignContent(finished)),
        );
      } finally {
        closeArchitectureStore(finished);
      }
    }
    const v3 = (await planVersionStatus({ ...options, version: "v3" })).version;
    assert.equal(v3.status, "finished");
    assert.ok(
      v3.items.every((i) =>
        ["built", "accepted", "dropped", "carried"].includes(i.state),
      ),
    );
    assert.deepEqual(
      v3.items
        .filter((i) => ["R3", "R1"].includes(i.item))
        .map((i) => [i.item, i.state, i.reason]),
      [
        ["R3", "carried", "Next round"],
        ["R1", "carried", "Next round"],
      ],
    );
    // CLI history: the whole history moves to another checkout through a
    // file and merges there; the same file again adds nothing, and an
    // existing file is never overwritten.
    const moved = await mkdtemp(join(tmpdir(), "pym-history-moved-"));
    const target = await mkdtemp(join(tmpdir(), "pym-history-target-"));
    try {
      const archive = join(moved, "history.json");
      const out = await pym(root, "history", "export", archive, "--json");
      assert.equal(out.code, 0, out.stdout + out.stderr);
      assert.equal(JSON.parse(out.stdout).planVersions, 4);
      const again = await pym(root, "history", "export", archive);
      assert.equal(again.code, 3);
      assert.match(again.stderr, /already exists; choose a new file/);
      const preview = await pym(
        target,
        "history",
        "inspect",
        archive,
        "--json",
      );
      assert.equal(preview.code, 0, preview.stdout + preview.stderr);
      const inspected = JSON.parse(preview.stdout);
      // Compare a different active checkpoint in the same history before import.
      const earlier = JSON.parse(await readFile(archive, "utf8"));
      const prior = earlier.snapshots.find(
        (s) => s.contentHash !== inspected.contentHash,
      );
      earlier.active = earlier.revisions.find(
        (r) => r.snapshot === prior.id,
      ).id;
      const baseline = join(moved, "earlier.json");
      await writeFile(baseline, JSON.stringify(earlier));
      const compared = await pym(
        target,
        "history",
        "compare",
        baseline,
        archive,
        "--json",
      );
      assert.equal(compared.code, 1, compared.stdout + compared.stderr);
      const diff = JSON.parse(compared.stdout);
      assert.equal(diff.before.contentHash, prior.contentHash);
      assert.equal(diff.after.contentHash, inspected.contentHash);
      assert.ok(diff.changes.length > 0);
      const handoff = await pym(
        target,
        "handoff",
        "compare",
        root,
        ".",
        "--json",
      );
      assert.equal(handoff.code, 1, handoff.stdout + handoff.stderr);
      assert.ok(
        JSON.parse(handoff.stdout).designFiles.changes.some(
          (c) =>
            c.change === "removed" &&
            c.path === ".pymtheg/design/plan/records/R1.json",
        ),
      );
      const manifest = join(moved, "handoff.jsonl");
      const written = await pym(root, "handoff", "manifest", ".", manifest);
      assert.equal(written.code, 0, written.stderr);
      const checked = await pym(
        target,
        "handoff",
        "check",
        manifest,
        ".",
        "--json",
      );
      assert.equal(checked.code, 1, checked.stdout + checked.stderr);
      assert.deepEqual(JSON.parse(checked.stdout), {
        ...JSON.parse(handoff.stdout),
        command: "check",
      });
      assert.deepEqual(await readdir(target), []);
      const into = await pym(target, "history", "import", archive, "--json");
      assert.equal(into.code, 0, into.stdout + into.stderr);
      assert.deepEqual(JSON.parse(into.stdout).design, {
        planVersions: 4,
        codeLinks: (await designAt(root)).design.codeLinks.length,
        recordedChanges: (await designAt(root)).design.changes.length,
      });
      const versionsAt = async (at) =>
        JSON.parse((await pym(at, "plan", "versions", "--json")).stdout)
          .versions;
      assert.deepEqual(await versionsAt(target), await versionsAt(root));
      // A fresh checkout reloads the archive to the same design: the same
      // current checkpoint, record IDs and document hashes, and the same
      // shared design files (the handoff when the design folder is not
      // committed).
      const designOf = async (at) => {
        const store = await openArchitectureStore(at, { readOnly: true });
        try {
          const head = readStoreIndex(store);
          return {
            checkpoint: head.id,
            records: head.entities.map((e) => e.id).sort(),
            documents: head.documents.map((d) => [d.path, d.hash]).sort(),
          };
        } finally {
          closeArchitectureStore(store);
        }
      };
      const restored = await designOf(target);
      assert.deepEqual(restored, await designOf(root));
      assert.equal(inspected.active, restored.checkpoint);
      assert.deepEqual(
        inspected.documents.map((d) => [d.path, d.hash]).sort(),
        restored.documents,
      );
      const filesOf = async (at) => {
        const top = join(at, ".pymtheg/design");
        const paths = (
          await readdir(top, { recursive: true, withFileTypes: true })
        )
          .filter((e) => e.isFile())
          .map((e) => join(e.parentPath, e.name).slice(top.length + 1))
          .sort();
        return Promise.all(
          paths.map(async (p) => [p, await readFile(join(top, p), "utf8")]),
        );
      };
      assert.deepEqual(await filesOf(target), await filesOf(root));
      assert.deepEqual(
        (await codeLinkHistory({ root: target, writer })).entries,
        (await codeLinkHistory(options)).entries,
      );
      const twice = await pym(target, "history", "import", archive, "--json");
      // Only the checkpoints the project lacked are counted as imported.
      assert.deepEqual(
        [
          JSON.parse(into.stdout).importedRevisions > 0,
          JSON.parse(twice.stdout).importedRevisions,
        ],
        [true, 0],
      );
      assert.deepEqual(JSON.parse(twice.stdout).design, {
        planVersions: 0,
        codeLinks: 0,
        recordedChanges: 0,
      });
      await writeFile(join(moved, "notes.txt"), "not an archive\n");
      const missing = await pym(target, "history", "import", "missing.json");
      assert.equal(missing.code, 3);
      assert.match(
        missing.stderr,
        /^History error: missing\.json: not found$/m,
      );
      const garbage = await pym(
        target,
        "history",
        "import",
        join(moved, "notes.txt"),
      );
      assert.match(garbage.stderr, /is not a history archive \(not JSON\)/);
    } finally {
      await rm(moved, { recursive: true, force: true });
      await rm(target, { recursive: true, force: true });
    }
    // A save checks on disk only the files it writes: one changed outside
    // since the folder was held is kept, and the save is refused.
    const direct = await openArchitectureStore(root, { writer });
    try {
      const { id } = await writeStoreCodeLink(direct, "outside-check", {
        record: "R1",
      });
      const file = join(root, `.pymtheg/design/links/${id}.json`);
      await writeFile(file, "outside\n");
      assert.equal(await saveDesignText(direct), "changed-outside");
      assert.equal(await readFile(file, "utf8"), "outside\n");
      // Written over, as the store holds it, for what follows.
      await saveDesignText(direct, true);
      // So is one changed once the save has looked at all its files: each is
      // looked at again right before it is replaced.
      await writeStoreCodeLink(direct, "outside-check", {
        record: "R1",
        note: "again",
      });
      const fs = createRequire(import.meta.url)("node:fs");
      const { lstatSync, readFileSync, writeFileSync } = fs;
      fs.writeFileSync = (path, ...rest) => {
        writeFileSync(path, ...rest);
        if (String(path).endsWith(".tmp"))
          writeFileSync(file, "outside, late\n");
      };
      syncBuiltinESMExports();
      try {
        assert.equal(await saveDesignText(direct), "changed-outside");
      } finally {
        fs.writeFileSync = writeFileSync;
        syncBuiltinESMExports();
      }
      assert.equal(await readFile(file, "utf8"), "outside, late\n");
      assert.ok(!(await readdir(dirname(file))).some((n) => /tmp$/.test(n)));
      await saveDesignText(direct, true);
      // A save that removes one record file and writes another, with the
      // file it removes edited outside while it checks the other: the edit
      // is kept and the save refused, as an edit to a written file is.
      const now = storeActiveRevisionId(direct);
      const docs = storeDocumentPaths(direct, now).map((path) =>
        readStoreDocument(direct, now, path),
      );
      const planDoc = docs.find((d) => d.path === "architecture/plan.json");
      const items = JSON.parse(planDoc.text).items;
      const ids = items.map((i) => i.id).sort();
      const [first, last] = [ids[0], ids.at(-1)];
      const plan = JSON.parse(planDoc.text);
      plan.items = items
        .filter((i) => i.id !== first)
        .map((i) => (i.id === last ? { ...i, title: i.title + " again" } : i));
      await saveStoreCheckpoint(
        direct,
        "Race",
        "local",
        docs.map((d) =>
          d === planDoc ? { ...d, text: JSON.stringify(plan, null, 2) } : d,
        ),
      );
      const records = join(root, ".pymtheg/design/plan/records");
      const removedFile = join(records, `${first}.json`),
        checkedFile = join(records, `${last}.json`);
      let edited = false;
      fs.lstatSync = (path, ...rest) => {
        if (!edited && String(path) === checkedFile) {
          edited = true;
          const record = JSON.parse(readFileSync(removedFile, "utf8"));
          writeFileSync(
            removedFile,
            JSON.stringify({ ...record, title: "Outside edit" }, null, 2),
          );
        }
        return lstatSync(path, ...rest);
      };
      syncBuiltinESMExports();
      try {
        assert.equal(await saveDesignText(direct), "changed-outside");
      } finally {
        fs.lstatSync = lstatSync;
        syncBuiltinESMExports();
      }
      assert.ok(edited);
      assert.match(await readFile(removedFile, "utf8"), /Outside edit/);
      // Documents named past U+FFFF beside ones just below it (the store
      // orders paths by bytes, the folder check by code units), one with a
      // fenced conflict-marker example: the folder as written is current.
      await saveDesignText(direct, true);
      const head = storeActiveRevisionId(direct);
      const documents = storeDocumentPaths(direct, head).map((path) =>
        readStoreDocument(direct, head, path),
      );
      await saveStoreCheckpoint(direct, "Astral", "local", [
        ...documents,
        {
          path: "notes/\u{10000}.md",
          text: "# One\n\n```\n<<<<<<< ours\n=======\n>>>>>>> theirs\n```\n",
        },
        { path: "notes/\uE000.md", text: "# Two\n" },
      ]);
      await saveDesignText(direct);
      assert.equal(await loadDesignText(root), "current");
    } finally {
      closeArchitectureStore(direct);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plan versions have no entry limit: 10,001 items page from the store", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await createRequirement({ ...options, id: "R1", title: "Start" });
    const store = await openArchitectureStore(root, { writer });
    try {
      const items = Array.from({ length: 10001 }, (_, i) => ({
        item: "N" + i,
        group: i % 2 ? "odd" : "even",
      }));
      startVersionRows(store, { id: "v1", startedFrom: "" }, items, () => []);
    } finally {
      closeArchitectureStore(store);
    }
    const page = await planVersionStatus({
      ...options,
      offset: 10000,
      limit: 5,
    });
    assert.equal(page.version.itemsTotal, 10001);
    assert.deepEqual(
      page.version.items.map((i) => i.item),
      ["N10000"],
    );
    assert.equal(page.version.nextOffset, null);
    assert.equal(page.version.toBuildTotal, 10001);
    assert.deepEqual(
      page.version.groups.map((g) => [g.group, g.progress.total]),
      [
        ["even", 5001],
        ["odd", 5000],
      ],
    );
    // A plan past the 16 MiB a document holds is refused plainly, and
    // nothing is saved.
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: Array.from({ length: 175 }, (_, i) => ({
          item: "Big" + i,
          title: "Big",
          note: "x".repeat(99999),
        })),
      }),
      /would make architecture\/plan\.json 16\.\d MiB; a design document holds at most 16 MiB, and the plan keeps all its records in one document\. Nothing was saved\./,
    );
    assert.equal(
      (await planVersionStatus({ ...options, limit: 1 })).version.itemsTotal,
      10001,
    );
    // A plan past 1,000 records is kept in pages of at most 1,000: plan.json
    // is split when a change takes it past one page (skipping a page path an
    // imported document holds), and a later change rewrites only the page
    // holding the record.
    const importing = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(importing);
      const documents = storeDocumentPaths(importing, head).map((path) =>
        readStoreDocument(importing, head, path),
      );
      const imported = {
        path: "architecture/plan/00001.json",
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [{ ...newPlanItem("I1"), title: "Imported" }],
        }),
      };
      const registry = sourceRegistry(documents);
      registry.sources.push({
        id: "folder:elsewhere",
        label: "elsewhere",
        kind: "folder",
        documents: [{ path: imported.path, baselineHash: "x" }],
      });
      await saveStoreCheckpoint(importing, "Imported page path", "test", [
        ...documents.filter((d) => d.path !== registryDocument(registry).path),
        imported,
        registryDocument(registry),
      ]);
    } finally {
      closeArchitectureStore(importing);
    }
    await changePlanVersion({
      ...options,
      action: "plan",
      items: Array.from({ length: 1000 }, (_, i) => ({
        item: "P" + i,
        title: "Page " + i,
      })),
    });
    const pages = async () => {
      const s = await openArchitectureStore(root, { readOnly: true });
      try {
        const index = readStoreIndex(s);
        return index.documents
          .filter((d) => d.path.startsWith("architecture/plan"))
          .map((d) => [
            d.path,
            d.hash,
            JSON.parse(readStoreDocument(s, index.id, d.path).text).items
              .length,
          ]);
      } finally {
        closeArchitectureStore(s);
      }
    };
    const split = await pages();
    assert.deepEqual(
      split.map(([path, , count]) => [path, count]),
      [
        ["architecture/plan/00001.json", 1],
        ["architecture/plan/00002.json", 1000],
        ["architecture/plan/00003.json", 1],
      ],
    );
    // The design folder keeps a paged plan as one plan, a file per record:
    // an edit rewrites only its record's file.
    const folder = join(root, ".pymtheg/design");
    const inode = async (id) =>
      (await stat(join(folder, `plan/records/${id}.json`))).ino;
    const [p0, p998] = [await inode("P0"), await inode("P998")];
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "P998", note: "Edited" }],
    });
    assert.deepEqual(
      [(await inode("P0")) === p0, (await inode("P998")) === p998],
      [true, false],
    );
    const edited = await pages();
    assert.deepEqual(
      [edited[1][1] !== split[1][1], edited[2][1] === split[2][1]],
      [true, true],
    );
    assert.equal(
      (await planItemDetail({ ...options, item: "P998" })).note,
      "Edited",
    );
    // A Studio new record goes on the last page, as the plan store's own.
    const app = studio.createStudioService(root);
    try {
      const s = await openArchitectureStore(root, { readOnly: true });
      const head = storeActiveRevisionId(s);
      closeArchitectureStore(s);
      await studio.savePlanItem(
        app,
        head,
        { ...newPlanItem("S1"), title: "From Studio" },
        "New record",
        new AbortController().signal,
      );
    } finally {
      await studio.close(app);
    }
    assert.deepEqual(
      (await pages()).map(([path, , count]) => [path, count]),
      [
        ["architecture/plan/00001.json", 1],
        ["architecture/plan/00002.json", 1000],
        ["architecture/plan/00003.json", 2],
      ],
    );
    assert.equal(
      (await planItemDetail({ ...options, item: "P0" })).title,
      "Page 0",
    );
    const order = (await readFile(join(folder, "plan/order"), "utf8"))
      .split("\n")
      .filter(Boolean);
    assert.deepEqual(
      [
        order.length,
        order.at(-1),
        existsSync(join(folder, "documents/architecture/plan/00002.json")),
        existsSync(join(folder, "documents/architecture/plan/00001.json")),
      ],
      [1002, "S1", false, true],
    );
    // The order and record a save added at the end wrote are a full
    // re-make's, byte for byte.
    {
      const s = await openArchitectureStore(root, { readOnly: true });
      try {
        const whole = fullNext(s);
        const files = ["plan/order", "plan/records/S1.json"];
        assert.deepEqual(
          await Promise.all(
            files.map((f) => readFile(join(folder, f), "utf8")),
          ),
          files.map((f) => whole.textOf(f)),
        );
        // The index visits of the pages' records: each page's kept total
        // (current for every page), summed, is their visits one at a time.
        const head = storeActiveRevisionId(s);
        const paths = storeNativePlan(s, head);
        const each = s.db.prepare(
          "SELECT COALESCE(exact, body) AS body FROM plan_records WHERE document = ?",
        );
        let one = 0;
        for (const path of paths)
          for (const row of each.all(path))
            one += planVisits(JSON.parse(row.body));
        assert.deepEqual(
          [
            s.db
              .prepare(
                "SELECT count(*) AS n FROM plan_visits AS v JOIN plan_documents AS f ON f.document = v.document AND f.hash = v.hash AND f.rule = ? WHERE v.document IN (SELECT value FROM json_each(?))",
              )
              .get(factsRule, JSON.stringify(paths)).n,
            nativeRecordsOfRows(s.db, paths).visits(),
          ],
          [paths.length, one],
        );
      } finally {
        closeArchitectureStore(s);
      }
    }
    // A clone loads the folder into pages again, beside the imported page.
    const clone = await mkdtemp(join(tmpdir(), "pym-paged-clone-"));
    try {
      const local = [".pymtheg/shared", ".pymtheg/rebuildable"].map((p) =>
        join(root, p),
      );
      await cp(root, clone, {
        recursive: true,
        filter: (path) => !local.some((p) => path.startsWith(p)),
      });
      assert.equal(
        (await planItemDetail({ root: clone, writer, item: "P998" })).note,
        "Edited",
      );
      const s = await openArchitectureStore(clone, { readOnly: true });
      try {
        assert.deepEqual(
          storeDocumentPaths(s).filter((p) =>
            p.startsWith("architecture/plan"),
          ),
          [
            "architecture/plan/00001.json",
            "architecture/plan/00002.json",
            "architecture/plan/00003.json",
          ],
        );
      } finally {
        closeArchitectureStore(s);
      }
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
    // A private import at a page path stays its own through a reload of
    // the folder: the pages loaded leave its path to it.
    const privately = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(privately);
      const documents = storeDocumentPaths(privately, head).map((path) =>
        readStoreDocument(privately, head, path),
      );
      const registry = sourceRegistry(documents);
      for (const source of registry.sources)
        if (source.id === "folder:elsewhere") source.private = true;
      await saveStoreCheckpoint(privately, "Private import", "test", [
        ...documents.filter((d) => d.path !== registryDocument(registry).path),
        registryDocument(registry),
      ]);
    } finally {
      closeArchitectureStore(privately);
    }
    // A write publishes the store's design to the folder.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "P2", note: "Published" }],
    });
    const p1 = join(folder, "plan/records/P1.json");
    await writeFile(
      p1,
      JSON.stringify(
        { ...JSON.parse(await readFile(p1, "utf8")), title: "Pulled" },
        null,
        2,
      ) + "\n",
    );
    assert.equal(
      (await planItemDetail({ ...options, item: "P1" })).title,
      "Pulled",
    );
    const reloaded = await openArchitectureStore(root, { readOnly: true });
    try {
      const head = storeActiveRevisionId(reloaded);
      assert.deepEqual(
        [
          storeDocumentPaths(reloaded, head).filter((p) =>
            p.startsWith("architecture/plan"),
          ),
          JSON.parse(
            readStoreDocument(reloaded, head, "architecture/plan/00001.json")
              .text,
          ).items.map((i) => i.id),
        ],
        [
          [
            "architecture/plan/00001.json",
            "architecture/plan/00002.json",
            "architecture/plan/00003.json",
          ],
          ["I1"],
        ],
      );
    } finally {
      closeArchitectureStore(reloaded);
    }
    // A record ID too long to name its file is refused on pages as in
    // plan.json, before anything is saved.
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "é".repeat(42), title: "Long" }],
      }),
      /too long to name a design file/,
    );
    // One judge reads the whole version: a satisfies chain far longer than
    // a chunk of entries (each record satisfies the next) is judged once
    // along its length, not again from its start in each chunk.
    const chain = 3600;
    await changePlanVersion({
      ...options,
      action: "plan",
      items: Array.from({ length: chain }, (_, i) => ({
        item: "S" + i,
        title: "Step " + i,
        ...(i + 1 < chain
          ? { connections: [{ kind: "satisfies", to: "S" + (i + 1) }] }
          : {}),
      })),
    });
    const chained = await planVersionStatus({ ...options, limit: 1 });
    assert.equal(chained.version.itemsTotal >= 10001 + chain, true);
    // A chain planned the other way (each record satisfies the one before,
    // the last an accepted decision) is judged depth first from its start,
    // past the chunk it starts in (how deep a chain may be is asked of the
    // judge itself, below); and a satisfier whose ID holds a NUL counts.
    const accepted = async () =>
      (await planVersionStatus({ ...options, limit: 1 })).version.progress
        .accepted;
    const acceptedBefore = await accepted();
    const back = 600;
    await changePlanVersion({
      ...options,
      action: "plan",
      items: Array.from({ length: back }, (_, i) => ({
        item: "B" + i,
        title: "Back " + i,
        ...(i + 1 < back ? {} : { kind: "decision", status: "accepted" }),
        ...(i > 0
          ? { connections: [{ kind: "satisfies", to: "B" + (i - 1) }] }
          : {}),
      })),
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "Q1", title: "Asked" },
        {
          item: "D\u0000suffix",
          title: "Settled",
          kind: "decision",
          status: "accepted",
          connections: [{ kind: "satisfies", to: "Q1" }],
        },
      ],
    });
    assert.equal((await accepted()) - acceptedBefore, back + 2);
    // The judge itself, of chains far deeper than the call stack: from an
    // accepted decision at the end of one, and asked of every record along
    // one, reading each at most twice.
    {
      const length = 100_000;
      const judging = (satisfier) => {
        const read = { count: 0 };
        const judge = progressContext(
          {
            record: (id) =>
              id === length - 1
                ? { kind: "decision", status: "accepted" }
                : { kind: "requirement", status: "draft" },
            satisfiersOf: (id) => satisfier(id),
            partsOf: () => [],
          },
          () => [],
          () => (read.count++, undefined),
        );
        return { judge, read };
      };
      const deep = judging((id) => [id + 1]);
      assert.deepEqual(
        [deep.judge.state(0), deep.read.count],
        ["accepted", length],
      );
      const along = judging((id) => (id ? [id - 1] : []));
      for (let id = 0; id < length - 1; id++)
        assert.equal(along.judge.state(id), "planned");
      assert.ok(along.read.count <= 2 * length, String(along.read.count));
    }
    // A change reads only the pages it touches: records on pages it names
    // nothing on are left unread and as they were, a parent loop through
    // them is still refused, and a rename reaches records on other pages.
    const recordOf = async (id) => {
      const s = await openArchitectureStore(root, { readOnly: true });
      try {
        const head = storeActiveRevisionId(s);
        for (const path of storeDocumentPaths(s, head))
          if (path.startsWith("architecture/plan/"))
            for (const item of JSON.parse(readStoreDocument(s, head, path).text)
              .items)
              if (item.id === id) return { ...item, path };
      } finally {
        closeArchitectureStore(s);
      }
    };
    // A change over a head one of whose untouched pages no longer holds the
    // text its hash names is refused, nothing saved, as reading it would be.
    {
      const [kept, edited] = [
        (await recordOf("S100")).path,
        (await recordOf("S3500")).path,
      ];
      assert.notEqual(kept, edited);
      const s = await openArchitectureStore(root, { writer });
      const head = storeActiveRevisionId(s);
      const held = s.db
        .prepare(
          "SELECT hash FROM documents WHERE revision = (SELECT snapshot FROM checkpoints WHERE id = ?) AND path = ?",
        )
        .get(head, kept).hash;
      const parts = s.db
        .prepare("SELECT parts FROM blobs WHERE hash = ?")
        .get(held)?.parts;
      // The text, or its first chunk, one character longer (and back).
      const [table, key] = parts
        ? ["blob_chunks", JSON.parse(parts)[0]]
        : ["blobs", held];
      const original = s.db
        .prepare(`SELECT text FROM ${table} WHERE hash = ?`)
        .get(key).text;
      const update = s.db.prepare(
        `UPDATE ${table} SET text = ? WHERE hash = ?`,
      );
      const changed = packedText(unpackText(original, 16 * 1024 * 1024) + " ");
      update.run(changed, key);
      try {
        await assert.rejects(
          changePlanVersion({
            ...options,
            action: "plan",
            items: [{ item: "S3500", note: "Over a corrupt page" }],
          }),
          /Stored architecture document is corrupt/,
        );
        assert.equal(storeActiveRevisionId(s), head);
        // So is one whose stored chunk list is not JSON, refused as a read
        // of it is.
        update.run(original, key);
        const setParts = s.db.prepare(
          "UPDATE blobs SET parts = ? WHERE hash = ?",
        );
        // A document edit of another page, as Studio or MCP makes it.
        const page = JSON.parse(readStoreDocument(s, head, edited).text);
        page.items[0].title += " (edited)";
        // The folder current first, so the edit reads the head's documents
        // as a save does, not as a load of the folder does.
        assert.notEqual(await loadDesignText(root), undefined);
        setParts.run("[", held);
        const app = studio.createStudioService(root);
        try {
          await assert.rejects(
            edits.editArchitectureDocument(
              app.architecture,
              head,
              edited,
              JSON.stringify(page, null, 2),
              "Over a corrupt page",
              new AbortController().signal,
            ),
            /Unexpected end of JSON input/,
          );
          assert.equal(storeActiveRevisionId(s), head);
        } finally {
          await studio.close(app);
          setParts.run(parts ?? null, held);
        }
      } finally {
        update.run(original, key);
        closeArchitectureStore(s);
      }
    }
    const beforeEdit = await pages();
    const middle = await planItemDetail({ ...options, item: "S1500" });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "S1500", note: "Middle", expectedHash: middle.contentHash },
        { item: "N1", title: "New", parent: "S1500" },
        { item: "S100", parent: "S2500" },
        { item: "S2500", parent: "S3500" },
      ],
    });
    const afterEdit = await pages();
    const touched = new Set(
      await Promise.all(
        ["S1500", "N1", "S100", "S2500"].map(
          async (id) => (await recordOf(id)).path,
        ),
      ),
    );
    assert.deepEqual(
      afterEdit.filter(([path]) => !touched.has(path)),
      beforeEdit.filter(([path]) => !touched.has(path)),
    );
    assert.deepEqual(
      [
        (await recordOf("S1500")).detail,
        (await recordOf("N1")).parent,
        afterEdit.length,
      ],
      ["Middle", "plan:S1500", beforeEdit.length],
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "S3500", parent: "S100" }],
      }),
      (error) =>
        /part of itself/.test(error.message) &&
        assert.deepEqual(error.items, ["S100", "S2500", "S3500"]) === undefined,
    );
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "S1500b", renameFrom: "S1500" }],
    });
    assert.deepEqual(
      [
        (await recordOf("N1")).parent,
        (await recordOf("S1499")).links.map((l) => l.target),
        (await recordOf("S1500")) === undefined,
      ],
      ["plan:S1500b", ["plan:S1500b"], true],
    );
    // A page the rows could not read as a plan (its schema spelt with an
    // escaped slash, the same JSON) is read with the whole plan, so its
    // records are found; a page that is not a valid plan refuses a change
    // elsewhere, as reading the whole plan does.
    const rewritePage = async (path, edit) => {
      const s = await openArchitectureStore(root, { writer });
      try {
        const head = storeActiveRevisionId(s);
        const documents = storeDocumentPaths(s, head).map((p) =>
          readStoreDocument(s, head, p),
        );
        await saveStoreCheckpoint(
          s,
          "Page rewritten",
          "test",
          documents.map((d) =>
            d.path === path ? { path, text: edit(d.text) } : d,
          ),
        );
      } finally {
        closeArchitectureStore(s);
      }
    };
    await rewritePage((await recordOf("S1200")).path, (text) =>
      text.replace('"pymtheg.plan/v1"', '"pymtheg.plan\\/v1"'),
    );
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "S1200", note: "Escaped page" }],
    });
    assert.equal((await recordOf("S1200")).detail, "Escaped page");
    // A store an earlier version wrote keeps no page facts: the plan is
    // read whole.
    {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(
        join(root, ".pymtheg/shared/architecture.sqlite"),
      );
      db.exec("DROP TABLE plan_documents");
      db.close();
    }
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "S1201", note: "No facts" }],
    });
    assert.equal((await recordOf("S1201")).detail, "No facts");
    await rewritePage((await recordOf("S2600")).path, (text) =>
      text.replace('"items": [', '"items": [{ "id": 5 },'),
    );
    await assert.rejects(
      changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "S100", note: "Refused" }],
      }),
      /not a supported plan document/,
    );
    // A read checks the design folder file by file, in the order of the
    // paths (a folder's name sorts as the name and "/"), keeping no entry
    // per file: its digest is the one a whole scan gives, here with a
    // folder whose name a file's name extends.
    const documents = join(root, ".pymtheg/design/documents");
    await mkdir(join(documents, "a"), { recursive: true });
    await writeFile(join(documents, "a/x.md"), "x");
    await writeFile(join(documents, "a-b.md"), "y");
    assert.equal(
      streamedDigest(root, () => undefined).digest,
      stateDigest(scanDesignFolder(root, new Map(), false)),
    );
    // A folder keeping its plan whole in one document (not in record files)
    // is loaded, and an edit of it later is loaded too, not taken for one
    // of the store's own.
    const whole = await project();
    try {
      const planFile = join(
        whole,
        ".pymtheg/design/documents/architecture/plan.json",
      );
      const planWith = (title) =>
        JSON.stringify(
          {
            schema: "pymtheg.plan/v1",
            items: [{ ...newPlanItem("W1"), title }],
          },
          null,
          2,
        );
      await mkdir(join(planFile, ".."), { recursive: true });
      await writeFile(planFile, planWith("Whole"));
      const at = { root: whole, writer };
      assert.equal(
        (await planItemDetail({ ...at, item: "W1" })).title,
        "Whole",
      );
      await writeFile(planFile, planWith("Whole, edited"));
      assert.equal(
        (await planItemDetail({ ...at, item: "W1" })).title,
        "Whole, edited",
      );
    } finally {
      await rm(whole, { recursive: true, force: true });
    }
    // A pulled folder sharing an import that this store keeps private under
    // the same source (claiming its own document only): the loaded plan has
    // the import's page as its own, which the folder does not.
    const pulled = await project();
    try {
      const at = { root: pulled, writer };
      await createRequirement({ ...at, id: "R1", title: "Start" });
      await changePlanVersion({ ...at, action: "start", id: "v1" });
      let documents;
      const registered = async (change) => {
        const s = await openArchitectureStore(pulled, { writer });
        try {
          const head = storeActiveRevisionId(s);
          documents = storeDocumentPaths(s, head).map((path) =>
            readStoreDocument(s, head, path),
          );
          const registry = sourceRegistry(documents);
          const extra = change(registry);
          await saveStoreCheckpoint(s, "Sources", "test", [
            ...documents.filter(
              (d) => d.path !== registryDocument(registry).path,
            ),
            ...extra,
            registryDocument(registry),
          ]);
        } finally {
          closeArchitectureStore(s);
        }
      };
      await registered((registry) => {
        registry.sources.push({
          id: "folder:shared",
          label: "shared",
          kind: "folder",
          documents: [
            { path: "architecture/plan/00001.json", baselineHash: "x" },
          ],
        });
        // The plan's own fields on the imported page too, as a page of
        // the plan has them.
        const plan = JSON.parse(
          documents.find((d) => d.path === "architecture/plan.json").text,
        );
        return [
          {
            path: "architecture/plan/00001.json",
            text: JSON.stringify({
              ...plan,
              items: [{ ...newPlanItem("I1"), title: "Imported" }],
            }),
          },
        ];
      });
      await changePlanVersion({
        ...at,
        action: "plan",
        items: Array.from({ length: 1000 }, (_, i) => ({
          item: "P" + i,
          title: "Page " + i,
        })),
      });
      const design = join(pulled, ".pymtheg/design");
      const shared = join(pulled, "design-shared");
      await cp(design, shared, { recursive: true });
      await registered((registry) => {
        const source = registry.sources.find((s) => s.id === "folder:shared");
        source.private = true;
        source.documents = [{ path: "local.md", baselineHash: "x" }];
        return [{ path: "local.md", text: "Kept here" }];
      });
      // Written to the folder by a write, then the shared folder pulled.
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "R1", note: "Here" }],
      });
      await rm(design, { recursive: true, force: true });
      await cp(shared, design, { recursive: true });
      await planItemDetail({ ...at, item: "P0" });
      // Loaded beside the private source, the folder's plan is not the
      // store's: no plan key is held, so the next save makes it whole.
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(storagePath(pulled, "planning"), {
        readOnly: true,
      });
      try {
        assert.equal(
          db
            .prepare("SELECT value FROM meta WHERE key = 'design-text-plan'")
            .get(),
          undefined,
        );
      } finally {
        db.close();
      }
    } finally {
      await rm(pulled, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plan versions: a decision or risk is done when settled; a requirement when what satisfies it is built", async () => {
  const root = await project();
  const options = { root, writer };
  const states = async () =>
    Object.fromEntries(
      (await planVersionStatus(options)).version.items.map((i) => [
        i.item,
        i.state,
      ]),
    );
  try {
    // A first save that stops before its first file leaves the folder as init
    // made it: the next command writes them all the same.
    {
      const first = root + "-first",
        design = join(first, ".pymtheg/design");
      await cp(root, first, { recursive: true });
      await mkdir(design, { recursive: true });
      await chmod(design, 0o500);
      assert.equal((await pym(first, "plan", "start", "v1")).code, 3);
      await chmod(design, 0o700);
      await pym(first, "plan", "status");
      assert.match(
        await readFile(join(design, "versions/v1/version.json"), "utf8"),
        /"open"/,
      );
      await rm(first, { recursive: true });
    }
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "Q1", title: "Where does the count start?", kind: "question" },
        {
          item: "D1",
          title: "Count from one",
          kind: "decision",
          connections: [{ kind: "satisfies", to: "Q1" }],
        },
        { item: "K1", title: "Overflow", kind: "risk" },
        { item: "A1", title: "Counter user", kind: "actor" },
        // Replaced by D1: not to be built, so it does not hold finish back.
        {
          item: "D0",
          title: "Count from zero",
          kind: "decision",
          status: "superseded",
        },
        { item: "R1", title: "Starts the count" },
        { item: "C1", title: "Counter", kind: "component" },
        {
          item: "F1",
          title: "start()",
          kind: "function",
          parent: "C1",
          connections: [{ kind: "satisfies", to: "R1" }],
        },
      ],
    });
    assert.deepEqual(await states(), {
      Q1: "planned",
      D1: "planned",
      K1: "planned",
      A1: "planned",
      D0: "dropped",
      R1: "planned",
      C1: "planned",
      F1: "planned",
    });
    // What to build next: a record after those it waits for (an answer
    // before its question, a part before its whole), else version order.
    const order = await planBuildOrder(options);
    assert.deepEqual(
      [
        order.ready,
        order.items.map((i) => [
          i.item,
          i.ready,
          i.waitsFor.map((w) => `${w.item} ${w.because}`),
        ]),
      ],
      [
        4,
        [
          ["D1", true, []],
          ["Q1", false, ["D1 satisfied by"]],
          ["K1", true, []],
          ["A1", true, []],
          ["F1", true, []],
          ["R1", false, ["F1 satisfied by"]],
          ["C1", false, ["F1 part"]],
        ],
      ],
    );
    // The CLI pages the filtered order and keeps waits outside that list.
    const nextPage = async (...args) =>
      JSON.parse(
        (await pym(root, "plan", "next", "v1", "--json", "--no-sync", ...args))
          .stdout,
      );
    const waiting = await nextPage("--waiting", "--limit", "1");
    assert.deepEqual(
      [waiting.total, waiting.items[0], waiting.nextOffset],
      [3, order.items[1], 1],
    );
    const later = ["--offset", "1", "--snapshot", waiting.snapshot];
    assert.deepEqual(
      (await nextPage("--waiting", ...later)).items,
      order.items.slice(-2),
    );
    assert.equal(
      (await nextPage("--ready", ...later)).error.code,
      "version-changed",
    );
    const q1 = async () => {
      const d = await planItemDetail({ ...options, item: "Q1" });
      return [d.status, d.answeredBy];
    };
    assert.deepEqual(await q1(), ["open", []]);
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "D1", status: "accepted" },
        { item: "K1", status: "implemented" },
        { item: "A1", status: "accepted" },
      ],
    });
    await createCodeLink({ ...options, record: "F1", selector: "start" });
    // What the design alone settles is accepted, never built: built needs
    // code (R1 through F1's).
    assert.deepEqual(await states(), {
      Q1: "accepted",
      D1: "accepted",
      K1: "accepted",
      A1: "accepted",
      D0: "dropped",
      R1: "built",
      C1: "built",
      F1: "built",
    });
    // An accepted decision that satisfies a question answers it.
    assert.deepEqual(await q1(), ["answered", ["plan:D1"]]);
    // A different answer reopens the question. Restoring the agreed
    // wording restores acceptance, and reassignment alone leaves it intact.
    const editDecision = async (fields) => {
      await changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "D1", ...fields }],
      });
      return planItemDetail({ ...options, item: "D1" });
    };
    const agreed = await editDecision({ owner: "Team" });
    assert.equal(agreed.status, "accepted");
    const changedDecision = await editDecision({ note: "Except on reset" });
    assert.equal(changedDecision.previousDecision.revision, agreed.revision);
    assert.equal(changedDecision.status, "proposed");
    assert.deepEqual(await q1(), ["open", []]);
    assert.equal((await editDecision({ note: "" })).status, "accepted");
    assert.deepEqual(await q1(), ["answered", ["plan:D1"]]);
    const renamed = await editDecision({ title: "Start at one" });
    assert.equal(renamed.status, "proposed");
    // A recovered draft may echo the original status alongside new text.
    const revised = await editDecision({
      note: "Include resets",
      status: "accepted",
    });
    assert.equal(revised.status, "proposed");
    assert.deepEqual(revised.previousDecision, renamed.previousDecision);
    const acceptedAgain = await editDecision({
      status: "accepted",
      expectedHash: revised.contentHash,
    });
    assert.equal(acceptedAgain.previousDecision, undefined);
    assert.equal(acceptedAgain.status, "accepted");
    // R1 has no code of its own: status names what built it, F1 and its code.
    const r1 = (await planVersionStatus(options)).version.items.find(
      (i) => i.item === "R1",
    );
    assert.deepEqual(r1.builtThrough, [
      {
        item: "F1",
        title: "start()",
        links: [{ identity: "start", path: "ts/app.ts" }],
      },
    ]);
    // A component built through its parts shows built, not its recorded
    // "proposed".
    assert.equal(
      (await planItemDetail({ ...options, item: "C1" })).status,
      "built",
    );
    // Built by code wins over accepted: C1 stays built through F1's code
    // when an accepted decision also satisfies it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        {
          item: "D2",
          title: "Count in one component",
          kind: "decision",
          status: "accepted",
          connections: [{ kind: "satisfies", to: "C1" }],
        },
      ],
    });
    const withD2 = (await planVersionStatus(options)).version.items;
    assert.deepEqual(
      ["C1", "D2"].map((id) => withD2.find((i) => i.item === id).state),
      ["built", "accepted"],
    );
    const next = await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v2" },
    });
    assert.equal(next.version.id, "v2");
    // The finished version keeps each outcome: built by code, or accepted.
    const v1 = (await planVersionStatus({ ...options, version: "v1" })).version;
    assert.deepEqual(
      [v1.progress.built, v1.progress.accepted, v1.progress.dropped],
      [3, 5, 1],
    );
    // Records waiting for each other are a cycle, reported, never hidden;
    // one waiting behind the cycle is not part of it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "X1", title: "X1", connections: [{ kind: "calls", to: "X2" }] },
        { item: "X2", title: "X2", connections: [{ kind: "calls", to: "X1" }] },
        {
          item: "X3",
          title: "X3",
          connections: [{ kind: "depends-on", to: "X1" }],
        },
      ],
    });
    const stuck = await planBuildOrder(options);
    assert.deepEqual(
      [
        stuck.ready,
        stuck.items.map((i) => [i.item, i.cycle ?? null]),
        stuck.cycles,
      ],
      [
        0,
        [
          ["X1", ["X1", "X2"]],
          ["X2", ["X1", "X2"]],
          ["X3", null],
        ],
        [["X1", "X2"]],
      ],
    );
    // Two cycles joined by a record that only waits are two cycles; the
    // bridge waits for the cycle it needs, after it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        {
          item: "PA1",
          title: "PA1",
          connections: [{ kind: "calls", to: "PA2" }],
        },
        {
          item: "PA2",
          title: "PA2",
          connections: [
            { kind: "calls", to: "PA1" },
            { kind: "depends-on", to: "PM" },
          ],
        },
        {
          item: "PM",
          title: "PM",
          connections: [{ kind: "depends-on", to: "PB1" }],
        },
        {
          item: "PB1",
          title: "PB1",
          connections: [{ kind: "calls", to: "PB2" }],
        },
        {
          item: "PB2",
          title: "PB2",
          connections: [{ kind: "calls", to: "PB1" }],
        },
      ],
    });
    const bridged = await planBuildOrder(options);
    assert.deepEqual(
      [
        bridged.cycles,
        bridged.items.map((i) => [i.item, i.cycle ?? null]),
        bridged.items.find((i) => i.item === "PM").waitsFor.map((w) => w.item),
      ],
      [
        [
          ["X1", "X2"],
          ["PA1", "PA2"],
          ["PB1", "PB2"],
        ],
        [
          ["X1", ["X1", "X2"]],
          ["X2", ["X1", "X2"]],
          ["X3", null],
          ["PB1", ["PB1", "PB2"]],
          ["PB2", ["PB1", "PB2"]],
          ["PM", null],
          ["PA1", ["PA1", "PA2"]],
          ["PA2", ["PA1", "PA2"]],
        ],
        ["PB1"],
      ],
    );
    // A record defined twice in the native plan waits as the definition
    // its record is read from (the first) says: the second's link is not.
    const twice = await project();
    try {
      const at = { root: twice, writer };
      await changePlanVersion({
        ...at,
        action: "start",
        id: "v1",
        items: [
          { item: "A", title: "A" },
          { item: "B", title: "B" },
        ],
      });
      const store = await openArchitectureStore(twice, { writer });
      try {
        const head = storeActiveRevisionId(store);
        await saveStoreCheckpoint(store, "Repeated A", "test", [
          ...storeDocumentPaths(store, head)
            .filter((path) => !path.startsWith("architecture/plan"))
            .map((path) => readStoreDocument(store, head, path)),
          {
            path: "architecture/plan.json",
            text: JSON.stringify({
              schema: "pymtheg.plan/v1",
              items: [
                { ...newPlanItem("A"), title: "A" },
                { ...newPlanItem("B"), title: "B" },
                {
                  ...newPlanItem("A"),
                  title: "A again",
                  links: [{ kind: "depends-on", target: "plan:B" }],
                },
              ],
            }),
          },
        ]);
      } finally {
        closeArchitectureStore(store);
      }
      assert.deepEqual(
        (await planBuildOrder(at)).items.map((i) => [
          i.item,
          i.waitsFor.map((w) => w.item),
        ]),
        [
          ["A", []],
          ["B", []],
        ],
      );
      // A save landing after the plan is opened and before it is read is
      // in the answer, labelled with its revision.
      const hooked = await realpath(twice);
      planReadHooks.set(hooked, async () => {
        planReadHooks.delete(hooked);
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [{ item: "N9", title: "Later" }],
        });
      });
      let late;
      try {
        late = await planBuildOrder(at);
      } finally {
        planReadHooks.delete(hooked);
      }
      assert.ok(late.items.some((i) => i.item === "N9"));
      assert.equal(late.revision, (await planBuildOrder(at)).revision);
      // So is every other plan read (the version status here).
      planReadHooks.set(hooked, async () => {
        planReadHooks.delete(hooked);
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [{ item: "N8", title: "Later still" }],
        });
      });
      let status;
      try {
        status = await planVersionStatus(at);
      } finally {
        planReadHooks.delete(hooked);
      }
      const settled = await planVersionStatus(at);
      assert.equal(
        status.version.progress.total,
        settled.version.progress.total,
      );
      assert.notEqual(status.revision, late.revision);
      assert.equal(status.revision, settled.revision);
      // Answers asked for a revision are that revision's or none.
      const asked = (revision) => planQuestionAnswers({ ...at, revision });
      assert.equal(await asked(late.revision), undefined);
      assert.ok((await asked(settled.revision)) instanceof Map);
      // The first code link, committed after the read found none and before
      // its transaction: read with the code, not as planned with no links.
      planReadHooks.set(hooked, async () => {
        planReadHooks.delete(hooked);
        await createCodeLink({ ...at, record: "B", selector: "start" });
      });
      let atCode;
      try {
        atCode = await planItemsWithCodeAt({ ...at, path: "ts" });
      } finally {
        planReadHooks.delete(hooked);
      }
      assert.deepEqual(
        atCode.items.map((i) => [i.item, i.state, i.links.length]),
        [["B", "built", 1]],
      );
      // Questions, all four ways: who asks and who it is for differ alone.
      const [sam, claude, codex] = [
        { name: "Sam", is: "person" },
        { name: "Claude", is: "agent" },
        { name: "Codex", is: "agent" },
      ];
      const saves = { ...at, source: "test" };
      const ask = (by, ask) =>
        askQuestion({ ...saves, by, ask: askSchema.parse(ask) });
      const answer = (question, by, reply, more = {}) =>
        answerQuestion({ ...saves, question, by, reply, ...more });
      const waits = async () =>
        Object.fromEntries(
          (await planBuildOrder(at)).items.map((i) => [
            i.item,
            i.waitsFor.map((w) => w.item),
          ]),
        );
      // A person asks. What an agent tells is no decision until they agree.
      await ask(sam, { title: "How do you plan to store the data?" });
      const told = await answer("Q1", claude, { words: "I plan XYZ" });
      assert.deepEqual(
        [told.waitsFor, told.answer],
        [undefined, { title: "I plan XYZ" }],
      );
      assert.deepEqual(
        (await planItemDetail({ ...at, item: "Q1" })).answeredBy,
        ["plan:Q1"],
      );
      const agreed = await answer("Q1", sam, { agree: true });
      assert.deepEqual(agreed.answer, {
        title: "I plan XYZ",
        decision: "Q1-answer",
      });
      // An agent hands it back with choices: what is still to do waits, what
      // is built is only connected, and its code asks for no review.
      await ask(sam, { title: "Where do backups go?" });
      const offered = await answer("Q2", claude, {
        words: "XYZ, or one of these?",
        choices: [{ title: "XYZ" }, { title: "ABC" }, { title: "123" }],
        pick: { choice: "a" },
        meanwhile: "waits",
        about: [
          { of: "record", id: "N8" },
          { of: "record", id: "B" },
        ],
      });
      assert.equal(offered.waitsFor, "person");
      assert.deepEqual((await waits()).N8, ["Q2"]);
      assert.deepEqual(
        (await planItemDetail({ ...at, item: "B" })).connections.filter((c) =>
          c.target.startsWith("plan:Q"),
        ),
        [{ direction: "in", kind: "supports", target: "plan:Q2" }],
      );
      const suggested = await answer("Q2", codex, { choice: "b" });
      assert.deepEqual(
        [suggested.isSuggestion, suggested.waitsFor],
        [true, "person"],
      );
      const mine = await listQuestions({ ...at, you: sam });
      assert.deepEqual(
        [mine.waitsForYou, mine.items[0].question, mine.items[0].holdsUp],
        [1, "Q2", 1],
      );
      assert.equal(
        (await listQuestions({ ...at, you: claude })).waitsForYou,
        0,
      );
      await assert.rejects(answer("Q2", sam, { choice: "a" }, { seen: 1 }), {
        code: "conflict",
      });
      const chosen = await answer("Q2", sam, { choice: "b" }, { seen: 2 });
      assert.equal(chosen.answer.title, "ABC");
      assert.deepEqual((await waits()).N8, []);
      const again = await answer("Q2", sam, { choice: "b" }, { seen: 2 });
      assert.deepEqual(
        [again.already, again.revision],
        [true, chosen.revision],
      );
      // B is built: another answer is new work, which is said before.
      await assert.rejects(answer("Q2", sam, { choice: "c" }), {
        code: "answer-is-built",
        items: ["B"],
        message: /^B is built already, for “ABC”\. With “123” it may have/,
      });
      const changed = await answer(
        "Q2",
        sam,
        { choice: "c" },
        { evenIfBuilt: true },
      );
      assert.equal(changed.replaced, "ABC");
      // An agent asks unprompted, in one sentence; a person says what to do.
      const cli = async (...args) => {
        const r = await pym(twice, "questions", ...args, "--json");
        return JSON.parse(r.stdout);
      };
      const open = ["ask", "How do you want it?", "--agent", "Claude"];
      assert.equal((await cli(...open, "--about", "N9", "--waits")).holdsUp, 1);
      const said = ["answer", "Q3", "--words", "do xyz", "--by", "Sam"];
      assert.deepEqual((await cli(...said)).answer, {
        title: "do xyz",
        decision: "Q3-answer",
      });
      assert.deepEqual((await waits()).N9, []);
      // Between agents the other one settles it; a person can change it, and
      // then no agent can.
      await ask(claude, { title: "Which port?", for: "Codex" });
      const own = await answer("Q4", claude, { words: "8080" });
      assert.equal(own.isSuggestion, true);
      const other = await answer("Q4", codex, { words: "9090" });
      assert.equal(other.answer.decision, "Q4-answer");
      const person = await answer("Q4", sam, { words: "7070" });
      assert.equal(person.replaced, "9090");
      await answer("Q4", codex, { words: "9090" });
      const port = await readQuestion({ ...at, question: "Q4" });
      assert.deepEqual(
        [port.stands, port.answer.title, port.turnsTotal],
        ["answered", "7070", 4],
      );
      // A question taken back holds nothing up.
      const about = [{ of: "record", id: "N8" }];
      // One about a record holds it up only where it says so.
      const why = await ask(sam, { title: "Why two calls?", about });
      assert.deepEqual([why.holdsUp, (await waits()).N8], [0, []]);
      await ask(claude, { title: "Still needed?", about, meanwhile: "waits" });
      assert.deepEqual((await waits()).N8, ["Q6"]);
      await withdrawQuestion({ ...saves, question: "Q6", by: claude });
      assert.deepEqual((await waits()).N8, []);
      // What an agent only told is the asker's to agree to, not an agent's.
      await ask(sam, { title: "Storage?" });
      await answer("Q7", claude, { words: "Files" });
      for (const agent of [claude, codex])
        await assert.rejects(answer("Q7", agent, { agree: true }), {
          message: /^This is not for \w+ to decide: it needs a person\./,
        });
      const byAsker = await answer("Q7", sam, { agree: true });
      assert.equal(byAsker.answer.decision, "Q7-answer");
      // A turn is read by those before it: that the one named is an agent,
      // known only later, does not make a suggestion before it an answer.
      await ask(claude, { title: "Which host?", for: "Codex" });
      const byOther = await answer("Q8", sam, { words: "here" });
      const byNamed = await answer("Q8", codex, { words: "there" });
      assert.deepEqual(
        [byOther.isSuggestion, byNamed.isSuggestion, byNamed.answer.title],
        [true, false, "there"],
      );
      // The same call again saves nothing, whatever the order of its fields.
      const offer = {
        title: "Which way?",
        choices: [{ title: "Left", means: "l" }, { title: "Right" }],
        meanwhile: "waits",
        about,
      };
      await ask(claude, offer);
      const twiceAsked = await ask(claude, offer);
      assert.deepEqual([twiceAsked.question, twiceAsked.already], ["Q9", true]);
      const back = {
        choices: [{ title: "Up", means: "u" }, { title: "Down" }],
      };
      await answer("Q9", sam, back);
      assert.equal((await answer("Q9", sam, back)).already, true);
      // Nobody has their own question before them.
      const theirs = async (you) =>
        (await listQuestions({ ...at, you })).items
          .filter((i) => i.waitsForYou)
          .map((i) => i.question);
      assert.deepEqual(await theirs(claude), ["Q9", "Q5"]);
      assert.deepEqual(await theirs(sam), []);
      // Another second line is another decision, where something is built.
      const onB = { about: [{ of: "record", id: "B" }] };
      await ask(claude, { title: "How is it kept?", ...onB });
      const files = { words: "Keep it\nin files" };
      await answer("Q10", sam, files);
      assert.equal((await answer("Q10", sam, files)).already, true);
      await assert.rejects(answer("Q10", sam, { words: "Keep it\nin rows" }), {
        code: "answer-is-built",
        message: /With its new wording it may have to be built again/,
      });
      // The accepted record is what stands, also when it was edited by hand;
      // who said the earlier words did not say these.
      for (const fields of [
        { title: "Keep it apart", note: "In a store" },
        { status: "accepted" },
      ])
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [{ item: "Q10-answer", ...fields }],
        });
      assert.deepEqual(
        (await readQuestion({ ...at, question: "Q10" })).answer,
        { title: "Keep it apart", text: "In a store", decision: "Q10-answer" },
      );
      await assert.rejects(answer("Q10", sam, { agree: true }), {
        message: /^The plan says “Keep it apart” now/,
      });
      // To agree is to say it as well, with what one adds: whoever agrees
      // next agrees to that. The answer to a write is what a read says.
      const toldAsRead = async (question, by, reply) => {
        const { answer: said, replaced } = await answer(question, by, reply);
        const read = (await readQuestion({ ...at, question })).answer;
        assert.deepEqual(
          [said?.title, said?.decision],
          [read?.title, read?.decision],
        );
        return [read?.text, read?.agreedWith, replaced];
      };
      await ask(sam, { title: "Which store?" });
      await toldAsRead("Q11", claude, { words: "Disk" });
      assert.deepEqual(await toldAsRead("Q11", claude, { words: "Cloud" }), [
        "Cloud",
        undefined,
        "Disk",
      ]);
      const inEU = ["Cloud\n\nOnly in the EU", "Claude", undefined];
      const agreeing = { agree: true, words: "Only in the EU" };
      assert.deepEqual(await toldAsRead("Q11", sam, agreeing), inEU);
      assert.equal((await answer("Q11", sam, { agree: true })).already, true);
      const pat = { name: "Pat", is: "person" };
      assert.deepEqual(await toldAsRead("Q11", pat, { agree: true }), inEU);
      // Set back by hand, it stands no more, whatever is suggested.
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "Q11-answer", status: "proposed" }],
      });
      assert.deepEqual(await toldAsRead("Q11", codex, { words: "Tape" }), [
        undefined,
        undefined,
        undefined,
      ]);
      // Whoever it waits for can settle it, whatever was said before: every
      // course of three turns, in all four directions and by name.
      const kinds = [
        ["words", () => ({ words: "so" })],
        ["offer", (n) => ({ choices: [{ id: `c${n}`, title: `C${n}` }] })],
      ];
      const everyone = [sam, pat, claude, codex];
      let courses = 0;
      const check = (asked, turns) => {
        const now = conversation(asked, turns);
        for (const by of now.waitsFor === null ? [] : everyone) {
          if (!isFor(now.waitsFor, by) || by === now.speaker) continue;
          const reply = now.offer
            ? { choice: turns[now.offer - 1].choices[0].id }
            : { words: "this" };
          const next = conversation(asked, [
            ...turns,
            { by, at: "", ...reply },
          ]);
          assert.equal(
            next.settled?.turn,
            turns.length + 1,
            JSON.stringify([asked, turns, by]),
          );
          courses++;
        }
        if (turns.length === 3) return;
        for (const by of everyone)
          for (const [, make] of kinds)
            check(asked, [...turns, { by, at: "", ...make(turns.length) }]);
      };
      for (const by of [sam, claude])
        for (const whom of ["person", "agent", "Codex", "Pat"])
          check({ by, for: whom }, []);
      assert.ok(courses > 1000);
      // What is typed goes before what the file says.
      await writeFile(join(twice, "ask.json"), '{"title":"Which one?"}');
      const typed = await cli(
        ...["ask", "--file", join(twice, "ask.json"), "--agent", "Claude"],
        ...["--for", "Codex", "--about", "N9", "--waits"],
      );
      assert.deepEqual([typed.waitsFor, typed.holdsUp], ["Codex", 1]);
      // Talk under a question: it settles nothing and saves no plan, but says
      // whose turn it is. Its files are none of the design's text.
      const write = async (question, by, words, does) => {
        const done = await writeToQuestion({
          ...at,
          question,
          by,
          words,
          does,
        });
        return done.waitsFor;
      };
      const before = (await planBuildOrder(at)).revision;
      assert.equal(
        await write("Q5", claude, "Which two?", "asks-back"),
        "person",
      );
      assert.equal(await write("Q5", sam, "Reserve and pay"), "agent");
      await assert.rejects(write("Q5", sam, undefined, "resolves"), {
        code: "invalid-input",
      });
      // Under an answer: asking back waits, the decision stands; an agent's
      // resolution is a claim until a person agrees, and writing opens it.
      // Sam decided it, so what an agent asks back is for a person.
      assert.equal(await write("Q4", codex, "TCP?", "asks-back"), "person");
      assert.ok((await theirs(sam)).includes("Q4"));
      // An agent's remark is no reply to it.
      assert.equal(await write("Q4", claude, "I guess so"), "person");
      assert.equal(await write("Q4", sam, "TCP"), undefined);
      assert.equal(await write("Q4", claude, undefined, "resolves"), "person");
      assert.equal(await write("Q4", sam, undefined, "resolves"), undefined);
      const talked = await readQuestion({ ...at, question: "Q4", limit: 2 });
      assert.deepEqual(
        [
          talked.stands,
          talked.answer.title,
          talked.resolved,
          talked.talk.total,
          talked.talk.nextOffset,
          talked.talk.messages.map((m) => m.does),
        ],
        [
          "answered",
          "7070",
          { by: sam, isClaim: false },
          5,
          2,
          ["resolves", "resolves"],
        ],
      );
      assert.equal(await write("Q4", codex, "One more thing"), undefined);
      const key = talked.asked.key,
        folder = join(twice, ".pymtheg/design/talk", key);
      const inTalk = await readdir(folder);
      assert.equal(inTalk.length, 6);
      // One that cannot be read is said, and hides no other.
      await writeFile(join(folder, inTalk.sort()[0]), "<<<<<<< ours\n");
      const damaged = await readQuestion({ ...at, question: "Q4" });
      assert.deepEqual(
        [
          damaged.resolved,
          damaged.talk.messages.length,
          damaged.talk.unreadable,
        ],
        [undefined, 5, 1],
      );
      assert.equal((await planBuildOrder(at)).revision, before);
      // A talk folder that is a link leads nowhere.
      await rm(folder, { recursive: true });
      await symlink(tmpdir(), folder);
      await assert.rejects(write("Q4", sam, "Here?"), /must be a real folder/);
      await rm(folder);
      // One's own last answer can be taken back while nobody has said anything
      // since: what waited waits again, and what stood before stands again.
      const takeBack = (question, by) =>
        takeBackAnswer({ ...saves, question, by });
      const { question: wrong } = await ask(claude, {
        ...offer,
        title: "Which?",
      });
      await answer(wrong, sam, { choice: "a" });
      assert.deepEqual((await waits()).N8, ["Q9"]);
      await assert.rejects(takeBack(wrong, claude), /only Sam can/);
      const reopened = await takeBack(wrong, sam);
      assert.deepEqual(
        [reopened.waitsFor, reopened.answer],
        ["person", undefined],
      );
      assert.deepEqual((await waits()).N8.sort(), [wrong, "Q9"].sort());
      const right = await answer(wrong, sam, { choice: "b" });
      assert.equal(right.answer.decision, wrong + "-answer");
      await answer(wrong, sam, { choice: "a" });
      assert.equal((await takeBack(wrong, sam)).answer.title, "Right");
      await answer(wrong, sam, { choice: "a" });
      await write(wrong, claude, "On it");
      await assert.rejects(takeBack(wrong, sam), /Claude has written/);
      // Under what is built, it is said first, as for another answer; what
      // is built on what the asker went on with stays right.
      const { question: built } = await ask(claude, {
        title: "Kept how long?",
        choices: [{ title: "A week" }, { title: "A year" }],
        pick: { choice: "a" },
        meanwhile: "goes-on",
        ...onB,
      });
      await answer(built, sam, { choice: "a" });
      await takeBack(built, sam);
      await answer(built, sam, { choice: "b" }, { evenIfBuilt: true });
      await assert.rejects(takeBack(built, sam), {
        code: "answer-is-built",
        items: ["B"],
        message: /^B is built already, for “A year”\. With “A week” it may/,
      });
      const undone = await takeBackAnswer({
        ...saves,
        question: built,
        by: sam,
        evenIfBuilt: true,
      });
      assert.deepEqual([undone.waitsFor, undone.answer], ["person", undefined]);
      // Its number and its choices never mean another answer: the turn stays.
      const kept3 = await readQuestion({ ...at, question: built });
      assert.deepEqual(
        [kept3.turnsTotal, kept3.turns[0].takesBack, kept3.turns[1].choice],
        [4, 3, "b"],
      );
      const repeat = { ...saves, question: built, by: sam, seen: 3 };
      assert.equal((await takeBackAnswer(repeat)).already, true);
      await answer(built, sam, { choice: "a" });
      await assert.rejects(takeBackAnswer(repeat), /got another answer/);
      // Nor does an agreement reach past it to what was said before.
      const { question: reread } = await ask(sam, { title: "On what?" });
      await answer(reread, claude, { words: "Files" });
      await answer(reread, claude, { words: "Database" });
      await takeBack(reread, claude);
      await assert.rejects(answer(reread, sam, { agree: true }, { seen: 2 }), {
        code: "conflict",
      });
      // Where the decision was edited, whichever field, before the answer or
      // since, the answer is not taken back; else a second wrong press is.
      const { question: edited } = await ask(claude, { title: "In what?" });
      const edit = (fields) =>
        changePlanVersion({
          ...at,
          action: "plan",
          items: [{ item: edited + "-answer", ...fields }],
        });
      for (const words of ["Files", "Memory"]) {
        await answer(edited, sam, { words });
        await takeBack(edited, sam);
      }
      await answer(edited, sam, { words: "Files" });
      for (const fields of [{ note: "By day" }, { status: "implemented" }]) {
        await edit(fields);
        await assert.rejects(takeBack(edited, sam), /in the plan since this/);
        await answer(edited, sam, { words: "Memory" });
        await assert.rejects(takeBack(edited, sam), /in the plan before this/);
        await answer(edited, sam, { words: "Files" });
      }
      // Another decision has taken its place: that one is not touched.
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [
          {
            item: "shared-store",
            kind: "decision",
            title: "One store",
            status: "accepted",
            connections: [{ kind: "satisfies", to: edited }],
          },
          {
            item: edited + "-answer",
            disconnect: [{ kind: "satisfies", to: edited }],
          },
        ],
      });
      const sharedStore = async () => {
        const d = await planItemDetail({ ...at, item: "shared-store" });
        return [d.title, d.note, d.status, d.connections.length];
      };
      const asSaid = ["One store", "", "accepted", 1];
      assert.deepEqual(await sharedStore(), asSaid);
      await assert.rejects(takeBack(edited, sam), /in the plan since this/);
      assert.deepEqual(await sharedStore(), asSaid);
      // An offer is followed by a better one, and not taken back.
      const { question: turned } = await ask(sam, { title: "Whose?", about });
      const either = { choices: [{ title: "One" }, { title: "Two" }] };
      await answer(turned, claude, either);
      await assert.rejects(takeBack(turned, claude), /Give a better one/);
      // To resolve says something again once there is another answer; and an
      // answer comes after all one can see, also from a clock that is ahead.
      const { asked: when } = await readQuestion({ ...at, question: edited });
      const ahead = new Date(Date.parse(when.at) + 60_000);
      await writeToQuestion({
        ...at,
        question: edited,
        by: claude,
        words: "For how long?",
        does: "asks-back",
        now: ahead,
      });
      await answer(edited, sam, { words: "A year" });
      const inTime = await readQuestion({ ...at, question: edited });
      assert.deepEqual(
        [inTime.stands, inTime.answer.title],
        ["answered", "A year"],
      );
      assert.deepEqual(await sharedStore(), asSaid);
      await write(edited, sam, undefined, "resolves");
      await answer(edited, sam, { words: "A week" });
      await write(edited, sam, undefined, "resolves");
      assert.ok((await readQuestion({ ...at, question: edited })).resolved);
      // Why code is as it is: over its link and what the record is for, to
      // what was decided and said; and where nothing says why, just that.
      {
        const why = (about) => whyOf({ ...at, about });
        const file = join(twice, "ts/why.ts"),
          code =
            "export function begins(at: number) {\n  return at + 1;\n}\nexport const other = 1;\n",
          line = 2;
        await writeFile(file, code);
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [
            { item: "KEPT", title: "It starts by itself", kind: "requirement" },
            {
              item: "BEGINS",
              title: "begins()",
              kind: "function",
              connections: [{ kind: "satisfies", to: "KEPT" }],
            },
          ],
        });
        await createCodeLink({ ...at, record: "BEGINS", selector: "begins" });
        const nothing = await why("begins");
        assert.deepEqual(
          [nothing.is, nothing.reasonsTotal, nothing.undecided],
          ["code", 0, []],
        );
        const { question } = await ask(claude, {
          title: "Who starts it?",
          choices: [
            { title: "A timer", means: "No server." },
            { title: "A daemon", means: "One more thing that runs." },
          ],
          pick: { choice: "a", why: "Enough for now." },
          about: [{ of: "record", id: "KEPT" }],
        });
        const open = await why(`ts/why.ts:${line}`);
        assert.equal(open.reasonsTotal, 0);
        assert.deepEqual(
          open.undecided.map(({ id, waitsFor }) => [id, waitsFor]),
          [[question, "person"]],
        );
        await answer(question, sam, { choice: "b" });
        const { answer: chosen } = await answer(
          question,
          sam,
          { choice: "a" },
          { evenIfBuilt: true },
        );
        await write(question, codex, "On Sundays too?");
        await draftOf({ ...at, question, by: sam, words: "Quillwort" });
        for (const [about, way] of [
          [`ts/why.ts:${line}`, 2],
          ["begins", 2],
          ["BEGINS", 1],
          ["KEPT", 0],
          [question, 0],
          [chosen.decision, 0],
          ["daemon timer", 0],
        ]) {
          const told = await why(about);
          assert.doesNotMatch(JSON.stringify(told), /Quillwort/);
          assert.deepEqual([about, told.reasonsTotal], [about, 1]);
          const [reason] = told.reasons;
          assert.equal(reason.way.length, way, about);
          assert.deepEqual(
            [
              reason.because,
              reason.by.name,
              reason.question,
              reason.pick,
              reason.notTaken,
              reason.before.map((one) => one.title),
              reason.since.map((one) => one.words),
            ],
            [
              "A timer",
              "Sam",
              question,
              { by: "Claude", title: "A timer", why: "Enough for now." },
              [{ title: "A daemon", means: "One more thing that runs." }],
              ["A daemon"],
              ["On Sundays too?"],
            ],
          );
        }
        // A question asked about a line is found where its words are now. Are
        // they gone, it is named and is no reason for another line.
        const text = "return at + 1;";
        const { question: atLine } = await ask(claude, {
          title: "Why this name?",
          about: [{ of: "file", path: "ts/why.ts", line, text }],
        });
        await answer(atLine, sam, { words: "It was there first" });
        await writeFile(file, "// moved\n" + code);
        const [first] = (await why(`ts/why.ts:${line + 1}`)).reasons;
        assert.deepEqual(
          [first.question, first.way],
          [atLine, ["asked about this line"]],
        );
        await writeFile(file, code);
        // Asked about another line of the function it is none; about the
        // function, it is.
        const beside = await why(`ts/why.ts:${line - 1}`);
        assert.deepEqual(
          beside.reasons.map((one) => one.question),
          [question],
        );
        assert.match(beside.notes.join("\n"), /about line 2, also in begins/);
        assert.deepEqual(
          (await why("begins")).reasons.map((one) => one.question),
          [atLine, question],
        );
        // The code has changed: the reason says so itself.
        await writeFile(file, code.replace("at + 1", "at + 2"));
        const changed = await why(`ts/why.ts:${line}`);
        assert.deepEqual(
          changed.reasons.map((one) => one.question),
          [question],
        );
        assert.match(
          changed.reasons[0].caution,
          /since it was linked to BEGINS/,
        );
        assert.match(changed.notes.join("\n"), /as it was then/);
        // It is not there any more: no reason for what is there now.
        await writeFile(file, "export const other = 1;\n");
        const gone = await why("ts/why.ts");
        assert.ok(gone.reasons.every((one) => one.question !== question));
        assert.match(
          gone.notes.join("\n"),
          /begins, which was linked to BEGINS/,
        );
        await writeFile(file, code);
        // What stands is what the plan shows to stand, whatever has a note.
        const plan = (...items) =>
          changePlanVersion({ ...at, action: "plan", items });
        const decision = (item, status, more = {}) => ({
          item,
          title: `Title of ${item}`,
          kind: "decision",
          status,
          connections: [{ kind: "supports", to: "APART" }],
          ...more,
        });
        await plan(
          { item: "APART", title: "Something apart", kind: "requirement" },
          decision("BARE", "accepted"),
          decision("MAYBE", "proposed", { note: "Perhaps" }),
          decision("WAITS", "accepted", {
            connections: [{ kind: "depends-on", to: "APART" }],
          }),
        );
        const stands = async (about) => {
          const { reasons, fallen } = await why(about);
          return [
            reasons.map((one) => one.decision),
            fallen.map((one) => [one.id, one.state, one.note]),
          ];
        };
        assert.deepEqual(await stands("APART"), [["BARE"], []]);
        assert.deepEqual(await stands("BARE"), [["BARE"], []]);
        const maybe = ["MAYBE", "proposed", "Perhaps"];
        assert.deepEqual(await stands("MAYBE"), [[], [maybe]]);
        await changePlanVersion({ ...at, action: "drop", item: "BARE" });
        const dropped = ["BARE", "dropped", undefined];
        assert.deepEqual(await stands("BARE"), [[], [dropped]]);
        const [none, fell] = await stands("APART");
        assert.deepEqual([none, fell.sort()], [[], [dropped, maybe]]);
        // What the version has put away answers no question either, wherever
        // that is read; another answer does, and the same one made again.
        const settles = (item, title) =>
          decision(item, "accepted", {
            title,
            connections: [{ kind: "satisfies", to: "WAY" }],
          });
        const way = async () => {
          const { answer: read, waitsFor } = await readQuestion({
            ...at,
            question: "WAY",
          });
          const row = (
            await listQuestions({ ...at, you: sam, limit: 500 })
          ).items.find((one) => one.question === "WAY");
          const [reason] = (await why("WAY")).reasons;
          const { answeredBy } = await planItemDetail({ ...at, item: "WAY" });
          assert.deepEqual(
            [row.answer, reason?.because, row.waitsFor],
            [read?.title, read?.title, waitsFor],
          );
          return [read?.title, waitsFor, answeredBy];
        };
        await plan({ item: "WAY", title: "Which way?", kind: "question" });
        await plan(settles("WEST", "West"));
        assert.deepEqual(await way(), ["West", undefined, ["plan:WEST"]]);
        for (const action of ["disable", "drop"]) {
          await changePlanVersion({ ...at, action, item: "WEST" });
          assert.deepEqual(await way(), [undefined, "person", []]);
        }
        await plan(settles("EAST", "East"));
        assert.deepEqual(await way(), ["East", undefined, ["plan:EAST"]]);
        // A decision that is linked itself is the nearest reason, for the line
        // and for the symbol, and for what is part of it.
        await writeFile(
          join(twice, "ts/alone.ts"),
          "export function alone() {\n  return 1;\n}\n",
        );
        await plan(decision("LINKED", "accepted"), {
          item: "INNER",
          title: "A part",
          kind: "requirement",
          parent: "LINKED",
        });
        await createCodeLink({ ...at, record: "LINKED", selector: "alone" });
        for (const about of ["alone", "ts/alone.ts:2", "INNER"])
          assert.deepEqual(await stands(about), [["LINKED"], []], about);
        // What fits several is found when it is asked for as it is listed.
        for (const name of ["one", "two"])
          await writeFile(
            join(twice, `ts/${name}.ts`),
            "export function twin() {\n  return 1;\n}\n",
          );
        for (const [about, is, atLeast] of [
          ["twin", "code", 2],
          ["starts", "record", 2],
        ]) {
          if (is === "record") await ask(claude, { title: "Who starts late?" });
          const { fits, fitsTotal } = await why(about);
          assert.ok(fitsTotal >= atLeast, about);
          for (const { id } of fits) {
            const one = await why(id);
            assert.deepEqual([one.is, one.fits], [is, undefined], id);
            if (is === "code") assert.equal(one.place.symbol, "twin");
          }
        }
      }
      // Before anybody asks back it says for whom it would wait then: here
      // not for who asked, but for who decided.
      const { question: paid } = await ask(
        { name: "Red", is: "person" },
        { title: "Who pays?", for: "Sam" },
      );
      await answer(paid, sam, { words: "The shop" });
      const you = { name: "Brook", is: "person" };
      const { asksBack } = await readQuestion({ ...at, question: paid, you });
      const waitsAfter = await write(paid, you, "And tax?", "asks-back");
      assert.deepEqual([asksBack, waitsAfter], ["Sam", "Sam"]);
      // Two offers made apart can use the same letters, and an agreement says
      // by number what it agrees to: joined, each still means what it meant.
      const turnAt = (n, by, said) => ({
        at: `2026-01-01T00:00:0${n}.000Z`,
        by,
        ...said,
      });
      const [left, right2] = ["Left", "Right"].map((title) => [
        { id: "a", title },
      ]);
      const first = turnAt(1, claude, { choices: left });
      const apart = (list) =>
        list.map((one) => loosened(one, [{ for: "person" }, ...list]));
      const joined = together(
        { for: "person", by: claude },
        [first, turnAt(4, sam, { choice: "a" })],
        apart([
          turnAt(2, codex, { choices: right2 }),
          turnAt(3, codex, { words: "or both" }),
          turnAt(5, pat, { agrees: 2 }),
          turnAt(6, pat, { choice: "a" }),
        ]),
      );
      assert.deepEqual(
        joined.map(({ choices, choice, agrees, words }) =>
          choices ? choices[0].id : (choice ?? agrees ?? words),
        ),
        ["a", "b", "or both", "a", 3, "b"],
      );
      // What takes an answer back stays beside it, whatever came between.
      const undone2 = together(
        { for: "person", by: claude },
        [turnAt(1, sam, { words: "Up" }), turnAt(4, sam, { takesBack: 1 })],
        apart([turnAt(2, pat, { words: "Down" })]),
      );
      assert.equal(
        conversation({ for: "person", by: claude }, undone2).settled.title,
        "Down",
      );
      const known = [first];
      // One that speaks of what is not there waits.
      const lost = { ...turnAt(9, sam, {}), id: "x", agreesTo: "gone" };
      assert.equal(
        together({ for: "person" }, known, [...apart([first]), lost]),
        known,
      );
      // Between the worktrees of a repository: a question asked in one is
      // answered in another, and the one that asked writes it into its plan.
      const git = (...args) =>
        execFileSync(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
          { cwd: twice, stdio: "pipe" },
        );
      const tree = `${twice}-tree`,
        third = `${twice}-third`;
      const there = { ...saves, root: tree };
      const { question: hinge } = await askQuestion({
        ...saves,
        by: claude,
        ask: askSchema.parse({ title: "Which hinge?" }),
      });
      try {
        git("init", "-q");
        git("add", "-A");
        git("commit", "-qm", "all");
        git("worktree", "add", "-q", tree);
        const name = basename(tree);
        // Answered where it was asked, though Git has brought it here too: it
        // is counted here when it is shown here.
        await answerQuestion({
          ...saves,
          question: hinge,
          by: sam,
          reply: { words: "Brass" },
        });
        const { answer: brass } = await readQuestion({
          ...there,
          question: hinge,
        });
        assert.equal(brass.title, "Brass");
        const { answered: counted } = await happened({
          ...there,
          bounds: [new Date(Date.parse(brass.at) - 1).toISOString()],
          most: 9,
        });
        assert.ok(
          counted.latest.some(
            ({ question, answer }) => question === hinge && answer === "Brass",
          ),
        );
        const { question: far } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ ...offer, title: "From the other one?" }),
        });
        const here = `${far}@${name}`;
        const row = (await listQuestions({ ...at, you: sam })).items.find(
          (i) => i.question === here,
        );
        assert.deepEqual(
          [row.askedIn, row.waitsForYou, row.holdsUp],
          [name, true, 1],
        );
        const mineToo = await readQuestion({ ...at, question: here, you: sam });
        assert.deepEqual(
          [mineToo.waitsForYou, mineToo.youDecide],
          [true, true],
        );
        const planned = (await planBuildOrder(at)).revision;
        const given = await answer(here, sam, { choice: "a" });
        assert.deepEqual([given.askedIn, given.waitsFor], [name, undefined]);
        await assert.rejects(answer(`${far}@nowhere`, sam, { choice: "a" }), {
          code: "item-not-found",
        });
        assert.equal((await planBuildOrder(at)).revision, planned);
        // What cannot be written takes nothing, and leaves nothing half done.
        const design = join(tree, ".pymtheg/design");
        await chmod(design, 0o500);
        assert.deepEqual(await takeAnswers(there), []);
        await chmod(design, 0o700);
        const seenThere = async () =>
          (await readQuestion({ ...there, question: far })).answer;
        assert.equal((await seenThere()).title, "Left");
        const take = async () =>
          (await takeAnswers(there)).map((one) => [one.question, one.answer]);
        assert.deepEqual(await take(), [[far, "Left"]]);
        assert.deepEqual(await take(), []);
        assert.equal((await seenThere()).decision, `${far}-answer`);
        // What is taken back reaches it also after it was taken.
        await takeBack(here, sam);
        assert.deepEqual(await take(), [[far, undefined]]);
        assert.equal(await seenThere(), undefined);
        // Asked back here, it is that one's turn; the message goes into its
        // design, and nothing is left here of what has arrived.
        await write(here, sam, "Since when?", "asks-back");
        const asks = await readQuestion({ ...there, question: far });
        assert.deepEqual(
          [asks.waitsFor, asks.talk.messages[0].words],
          ["agent", "Since when?"],
        );
        await take();
        const kept = join(".pymtheg/design/talk", asks.asked.key);
        assert.equal((await readdir(join(tree, kept))).length, 1);
        await takeAnswers(saves);
        const mine = await readdir(join(twice, ".pymtheg/shared/talk"));
        assert.ok(!mine.includes(asks.asked.key));
        // A folder that only says it is such a worktree sees nothing.
        const copy = `${tree}-copy`;
        await cp(join(tree, ".git"), join(copy, ".git"));
        assert.deepEqual(otherCheckouts(copy), { others: [], unread: [] });
        assert.deepEqual(
          otherCheckouts(twice).others.map((one) => one.name),
          [name],
        );
        await rm(copy, { recursive: true });
        // What each says of others means the same to all, whoever sees what.
        git("worktree", "add", "-q", third);
        const inThird = { ...saves, root: third };
        const answerThere = (question, by, reply) =>
          answerQuestion({ ...inThird, question, by, reply });
        const { question: colour } = await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "Which colour?" }),
        });
        const shades = (...titles) => ({
          choices: titles.map((title) => ({ title })),
        });
        const shared = join(twice, ".pymtheg/shared/talk"),
          hidden = `${shared}-hidden`;
        const at3 = `${colour}@${name}`;
        await answer(at3, claude, shades("Red", "Yellow"));
        await rename(shared, hidden);
        await answerThere(at3, codex, shades("Blue", "Green"));
        await rename(hidden, shared);
        await write(at3, claude, "I see both");
        await rename(shared, hidden);
        await answerThere(at3, sam, { choice: "a" });
        await rename(hidden, shared);
        assert.deepEqual(await take(), [[colour, "Blue"]]);
        // A look from here says of whoever looks what one there says, and what
        // it offers is not refused then: also when the decision was edited.
        const looks = (you) =>
          Promise.all(
            [
              { ...at, question: at3, you },
              { ...there, question: colour, you },
            ].map(async (input) => {
              const { canTakeBack, youDecide, asksBack, waitsForYou } =
                await readQuestion(input);
              return { canTakeBack, youDecide, asksBack, waitsForYou };
            }),
          );
        const [offered, offeredThere] = await looks(sam);
        assert.deepEqual(offered, offeredThere);
        assert.equal(offered.canTakeBack, true);
        const [others, othersThere] = await looks(claude);
        assert.deepEqual(others, othersThere);
        assert.equal(others.canTakeBack, undefined);
        await changePlanVersion({
          ...there,
          action: "plan",
          items: [{ item: `${colour}-answer`, title: "Navy" }],
        });
        assert.deepEqual(await take(), []);
        const [edited3, editedThere] = await looks(sam);
        assert.deepEqual(edited3, editedThere);
        assert.equal(edited3.canTakeBack, undefined);
        await assert.rejects(takeBack(at3, sam), {
          message: /changed in the plan since this answer/,
        });
        // A decision edited where it was asked stands until another one is
        // made, for all and at any time, also while an answer is not taken.
        const { question: navy } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ title: "Which paint?" }),
        });
        const navy3 = `${navy}@${name}`;
        await answerQuestion({
          ...there,
          question: navy,
          by: sam,
          reply: { words: "Red" },
        });
        for (const fields of [
          { title: "Navy", note: "Navy" },
          { status: "accepted" },
        ])
          await changePlanVersion({
            ...there,
            action: "plan",
            items: [{ item: `${navy}-answer`, ...fields }],
          });
        await take();
        const titles = () =>
          Promise.all(
            [
              { ...there, question: navy },
              { ...inThird, question: navy3 },
            ].map(async (input) => (await readQuestion(input)).answer?.title),
          );
        const purple = await answerThere(navy3, codex, { words: "Purple" });
        assert.deepEqual(
          [purple.isSuggestion, purple.answer.title, purple.replaced],
          [true, "Navy", undefined],
        );
        assert.deepEqual(await titles(), ["Navy", "Navy"]);
        assert.deepEqual(await take(), [[navy, "Navy"]]);
        assert.deepEqual(await titles(), ["Navy", "Navy"]);
        // The one that takes its place cannot be taken back, since what it
        // took the place of is in no answer: before it is taken and after.
        const green = await answerThere(navy3, sam, { words: "Green" });
        assert.equal(green.replaced, "Navy");
        for (const taken of [[], [[navy, "Green"]]]) {
          if (taken.length) assert.deepEqual(await take(), taken);
          assert.deepEqual(await titles(), ["Green", "Green"]);
          // Why says the same in both, and where that is from.
          const [here1] = (await whyOf({ ...there, about: navy })).reasons;
          const [here3] = (await whyOf({ ...inThird, about: navy3 })).reasons;
          assert.deepEqual(
            [here1, here3].map((one) => [one.because, one.askedIn]),
            [
              ["Green", undefined],
              ["Green", name],
            ],
          );
          assert.equal(!!here1.notInPlanYet, !taken.length);
          // Asked over MCP it takes nothing into the plan either.
          const client = await connect(tree);
          try {
            const { revision } = await readQuestion({
              ...there,
              question: navy,
            });
            const told = await client.call("questions", {
              action: "why",
              about: navy,
            });
            assert.equal(told.revision, revision);
            assert.equal(!!told.reasons[0].notInPlanYet, !taken.length);
          } finally {
            await client.close();
          }
          for (const [input, question] of [
            [there, navy],
            [inThird, navy3],
          ]) {
            const { canTakeBack } = await readQuestion({
              ...input,
              question,
              you: sam,
            });
            assert.equal(canTakeBack, undefined);
            await assert.rejects(
              takeBackAnswer({ ...input, question, by: sam }),
              { message: /changed in the plan before this answer/ },
            );
          }
        }
        // An answer given before the edit does not undo it: its giver could
        // not know. The plan stands, both are told, and it can be said again.
        let doors = 0;
        const plans = (item) =>
          changePlanVersion({ ...there, action: "plan", items: [item] });
        for (const edited of [
          async (item) => {
            await plans({ item, title: "Navy", note: "Navy" });
            await plans({ item, status: "accepted" });
          },
          async (item) => {
            const file = join(
              tree,
              ".pymtheg/design/documents/architecture/plan.json",
            );
            const plan = JSON.parse(await readFile(file, "utf8"));
            Object.assign(
              plan.items.find(({ id }) => id === item),
              { title: "Navy", detail: "Navy" },
            );
            await writeFile(file, JSON.stringify(plan, null, 2) + "\n");
          },
        ]) {
          const { question: door } = await askQuestion({
            ...there,
            by: claude,
            ask: askSchema.parse({ title: `Which door, ${doors++}?` }),
          });
          const door3 = `${door}@${name}`,
            both = [
              { ...there, question: door },
              { ...inThird, question: door3 },
            ];
          const says = async (input) => {
            const read = await readQuestion({ ...input, you: sam });
            return [read.answer?.title, read.overruled?.title];
          };
          const { answer: red } = await answerQuestion({
            ...there,
            question: door,
            by: sam,
            reply: { words: "Red" },
          });
          await answerThere(door3, sam, { words: "Green" });
          await edited(red.decision);
          assert.deepEqual(await says(both[0]), ["Navy", "Green"]);
          const [late] = await takeAnswers(there);
          assert.deepEqual(
            [late.answer, late.overruled],
            ["Navy", { title: "Green", by: "Sam" }],
          );
          for (const input of both) {
            assert.deepEqual(await says(input), ["Navy", "Green"]);
            await assert.rejects(takeBackAnswer({ ...input, by: sam }), {
              message: /changed in the plan since this answer/,
            });
          }
          assert.deepEqual(await take(), []);
          // Over the edit it decides, and so does what follows on it.
          const again = await answerThere(door3, sam, { words: "Green" });
          assert.equal(again.replaced, "Navy");
          await answerThere(door3, pat, { words: "Blue" });
          for (const input of both)
            assert.deepEqual(await says(input), ["Blue", undefined]);
          assert.deepEqual(await take(), [[door, "Blue"]]);
          for (const input of both)
            assert.deepEqual(await says(input), ["Blue", undefined]);
        }
        // An agent that read an answer is told once when it stands no more,
        // and who changes it reads that the agent had seen it.
        const { question: paying } = await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "How do they pay?" }),
        });
        const paying3 = `${paying}@${name}`;
        /** Reads as the callers for an agent do: then what was shown is noted. */
        const lookIn = async (input, question) => {
          const shown = [],
            onShown = (one) => shown.push(one);
          await (question
            ? readQuestion({ ...input, question, onShown })
            : listQuestions({ ...input, you: claude, limit: 1, onShown }));
          return (await lookedAt(input, "Claude", shown)).map((one) => [
            one.youSaw,
            one.now,
            one.isTakenBack ?? one.isWithdrawn,
          ]);
        };
        const look = (question) => lookIn(inThird, question);
        await answer(paying3, sam, { words: "Card" });
        assert.deepEqual(await look(paying3), []);
        assert.deepEqual((await takeBack(paying3, sam)).seenBy, ["Claude"]);
        assert.deepEqual(await look(), [["Card", undefined, true]]);
        assert.deepEqual(await look(), []);
        await answer(paying3, sam, { words: "Cash" });
        assert.deepEqual(await look(paying3), []);
        const { seenBy } = await answer(paying3, sam, { words: "Cheque" });
        assert.deepEqual(seenBy, ["Claude"]);
        assert.deepEqual(await look(paying3), [["Cash", "Cheque", undefined]]);
        assert.deepEqual(await look(), []);
        // Also after it said something itself; but not of its own change.
        // Another of the same name, in another worktree, is.
        await answer(paying3, sam, { words: "Token" });
        await answer(paying3, claude, { words: "Or both" });
        assert.deepEqual(await look(), [["Cheque", "Token", undefined]]);
        await lookIn(there, paying);
        const tab = await answerThere(
          paying3,
          { ...sam, passedOnBy: "Claude" },
          { words: "Tab" },
        );
        assert.deepEqual(tab.seenBy, ["Claude"]);
        assert.deepEqual(await look(), []);
        assert.deepEqual(await lookIn(there), [["Token", "Tab", undefined]]);
        // It is told also where its note cannot be written: then once more.
        const { key: payingKey } = (
          await readQuestion({ ...inThird, question: paying3 })
        ).asked;
        const notes = join(third, ".pymtheg/shared/talk", payingKey);
        await answer(paying3, sam, { words: "Loan" });
        await chmod(notes, 0o500);
        for (const mode of [0o500, 0o700]) {
          await chmod(notes, mode);
          assert.deepEqual(await look(), [["Tab", "Loan", undefined]]);
        }
        assert.deepEqual(await look(), []);
        // A note that is old counts for nobody.
        const noted = join(
          notes,
          (await readdir(notes)).find((file) => file.endsWith(".seen.json")),
        );
        const note = JSON.parse(await readFile(noted, "utf8"));
        await writeFile(
          noted,
          JSON.stringify({ ...note, at: "2026-01-01T00:00:00.000Z" }),
        );
        await take();
        await lookIn(there, paying);
        assert.deepEqual(await look(), []);
        assert.ok(
          !(await readdir(notes)).some((file) => file.endsWith(".seen.json")),
        );
        // A question can be withdrawn once its answer is taken back.
        const { question: tips } = await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "Do they tip?" }),
        });
        await answer(`${tips}@${name}`, sam, { words: "Coins" });
        await look(`${tips}@${name}`);
        await takeBack(`${tips}@${name}`, sam);
        await take();
        await withdrawQuestion({ ...there, question: tips, by: sam });
        assert.deepEqual(await look(), [["Coins", undefined, true]]);
        await take();
        // An agent hears what is new beside something else it asked for: once,
        // at most once a minute, and it has not looked by that.
        const { asked: navyAsked } = await readQuestion({
          ...there,
          question: navy,
        });
        let clock = Date.parse(navyAsked.at),
          tick = 0;
        const news = noNews(() => (clock += tick));
        const asked4 = (reply = {}, signal = new AbortController().signal) =>
          tellingNews({ news, root: tree }, async () => ({
            content: [],
            structuredContent: {},
            ...reply,
          }))({}, { mcpReq: { signal } });
        const heard = async (reply) =>
          (await asked4(reply)).structuredContent.news;
        const aMinuteLater = async () => {
          clock += 60_001;
          return await heard();
        };
        const flint = { name: "Flint", is: "agent" };
        const flintReads = async (question) => {
          const read4 = [];
          const onShown = (one) => read4.push(one);
          await readQuestion({ ...there, question, onShown });
          await lookedAt(there, "Flint", read4);
        };
        await heard();
        heardFrom(news, "Flint");
        const { question: fee } = await askQuestion({
          ...there,
          by: flint,
          ask: askSchema.parse({ title: "Which fee?" }),
        });
        const fee3 = `${fee}@${name}`,
          stood = (title) => [
            `${fee} “Which fee?”: “${title}” stands no more. Read it.`,
          ];
        await answerThere(fee3, sam, { words: "Low" });
        assert.equal(await heard(), undefined);
        clock += 60_001;
        assert.equal(await heard({ isError: true }), undefined);
        // A call that is stopped, or has no room for it, uses nothing up.
        const news4 = [`Sam answered ${fee} “Which fee?”. Read it.`];
        await asked4({}, AbortSignal.abort());
        clock += 60_001;
        const full = { structuredContent: { page: "x".repeat(32_700) } };
        assert.equal(await heard(full), undefined);
        assert.deepEqual(await aMinuteLater(), news4);
        assert.equal(await aMinuteLater(), undefined);
        // Changed, and changed back, are two pieces.
        const high = await answerThere(fee3, sam, { words: "High" });
        assert.equal(high.seenBy, undefined);
        assert.deepEqual(await aMinuteLater(), stood("Low"));
        await answerThere(fee3, sam, { words: "Low" });
        assert.deepEqual(await aMinuteLater(), stood("High"));
        // What it did itself is no news, also when a person told it to.
        const passed4 = { ...sam, passedOnBy: "flint" };
        await answerThere(fee3, passed4, { words: "High" });
        assert.equal(await aMinuteLater(), undefined);
        // The same words again are another answer. A title stays in one line.
        const { question: tip } = await askQuestion({
          ...there,
          by: flint,
          ask: askSchema.parse({ title: "Tip”?\nQ9 “All", for: "person" }),
        });
        // It saw its own suggestion there, and that nothing stands yet.
        await answerThere(`${tip}@${name}`, flint, { words: "High" });
        await flintReads(tip);
        for (const round of [1, 2]) {
          await answerThere(`${tip}@${name}`, sam, { words: "Low" });
          assert.deepEqual(
            await aMinuteLater(),
            [`Sam answered ${tip} “Tip'? Q9 'All”. Read it.`],
            `round ${round}`,
          );
          await flintReads(tip);
          await takeBack(`${tip}@${name}`, sam);
          await flintReads(tip);
          assert.equal(await aMinuteLater(), undefined);
        }
        // What it has read is not told; nor is a draft.
        await answerThere(fee3, sam, { words: "None" });
        await flintReads(fee);
        await draftOf({ ...there, question: fee, by: sam, words: "Or tips?" });
        assert.equal(await aMinuteLater(), undefined);
        // It goes by the later of what it read and what it was told, also where
        // the plan changes and nobody answers.
        await take();
        const item = `${fee}-answer`;
        const change = (action, fields) =>
          changePlanVersion({ ...there, action, ...fields });
        const inPlan = async (does, isRead) => {
          // Other words are proposed until they are accepted.
          for (const fields of does.title ? [does, { status: "accepted" }] : [])
            await change("plan", { items: [{ item, ...fields }] });
          if (!does.title) await change(does, { item });
          if (isRead) await flintReads(fee);
          return aMinuteLater();
        };
        const planSays = [`The plan answered ${fee} “Which fee?”. Read it.`];
        assert.equal(await inPlan({ title: "South" }, true), undefined);
        assert.deepEqual(await inPlan({ title: "None" }), stood("South"));
        assert.equal(await inPlan({ title: "South" }, true), undefined);
        assert.deepEqual(await inPlan("drop"), stood("South"));
        assert.equal(await inPlan("replan", true), undefined);
        assert.equal(await inPlan("drop", true), undefined);
        assert.deepEqual(await inPlan("replan"), planSays);
        assert.deepEqual(await inPlan({ title: "None" }), stood("South"));
        await take();
        // With two names it is not known whose call it is: only what waits for
        // any agent is told.
        heardFrom(news, "Reed");
        await answerThere(fee3, sam, { words: "Some" });
        const { question: free } = await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "Who is free?" }),
        });
        assert.deepEqual(await aMinuteLater(), [
          `${free} “Who is free?” waits for an agent. Read it.`,
        ]);
        news.names.delete("reed");
        assert.deepEqual(await aMinuteLater(), stood("None"));
        // After a long look the next one waits a hundred times as long.
        tick = 1000;
        await aMinuteLater();
        assert.ok(news.nextLook - clock >= 100_000);
        await take();
        // What is said only here stays here, whoever reads it, until a person
        // shares words of their own; then what they name is gone.
        const { question: hours } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ title: "Which hours?" }),
        });
        const hours3 = { ...inThird, question: `${hours}@${name}` };
        const hoursThere = { ...there, question: hours };
        const { draft: mused } = await draftOf({
          ...hoursThere,
          by: sam,
          words: "Mornings, I suppose",
        });
        const drafted = async (you) =>
          (
            await listQuestions({
              ...inThird,
              you,
              limit: 500,
              withDrafts: true,
            })
          ).items.find((i) => i.question === hours3.question).draftForYou;
        assert.deepEqual(
          [await drafted(claude), await drafted(sam)],
          [true, undefined],
        );
        const { draft: hinted } = await draftOf({
          ...hours3,
          by: claude,
          words: "Say why: the light",
        });
        const read2 = await readQuestion({ ...hoursThere, withDrafts: true });
        assert.deepEqual(
          read2.onlyHere.map((one) => [one.id, one.onlyHere, one.worktree]),
          [
            [hinted, true, basename(third)],
            [mused, true, name],
          ],
        );
        assert.deepEqual([read2.waitsFor, read2.talk.total], ["person", 0]);
        assert.ok(!("onlyHere" in (await readQuestion(hoursThere))));
        const files = await readdir(
          join(third, ".pymtheg/shared/talk", read2.asked.key),
        );
        assert.ok(files.some((file) => file.endsWith(".draft.json")));
        assert.doesNotMatch(
          String(git("-C", third, "status", "--short", "-uall")),
          /draft|shared/,
        );
        const share = (by, more = {}) =>
          shareDraft({
            ...hoursThere,
            by,
            as: "remark",
            words: "Mornings, for the light",
            drafts: [hinted],
            ...more,
          });
        await assert.rejects(share(claude), {
          message: /Only a person shares/,
        });
        await assert.rejects(share({ ...sam, passedOnBy: "Claude" }), {
          message: /Only a person shares/,
        });
        await assert.rejects(
          discardDrafts({ ...hoursThere, by: claude, drafts: [mused] }),
          { message: /only its own/ },
        );
        const drafts3 = join(third, ".pymtheg/shared/talk", read2.asked.key);
        const left3 = async () =>
          (
            await readQuestion({ ...hoursThere, withDrafts: true })
          ).onlyHere?.map(({ id, wasBeingShared }) => [id, !!wasBeingShared]);
        const both3 = [
          [hinted, false],
          [mused, false],
        ];
        // One that cannot be taken away: nothing is said, and the other is
        // where it was. Nor is what is too long to be read again.
        await chmod(drafts3, 0o500);
        await assert.rejects(share(sam, { drafts: [mused, hinted] }), {
          message: /cannot be taken out of .*Nothing was shared/,
        });
        await chmod(drafts3, 0o700);
        const tooLong = "x".repeat(4001);
        await assert.rejects(share(sam, { as: "answer", words: tooLong }), {
          message: /4,000/,
        });
        await assert.rejects(
          answerQuestion({ ...hoursThere, by: sam, reply: { words: tooLong } }),
          { code: "invalid-input" },
        );
        // An answer since one looked is not written over.
        await answerQuestion({
          ...hoursThere,
          by: sam,
          reply: { words: "Noon" },
        });
        await assert.rejects(share(sam, { as: "answer", seen: 0 }), {
          code: "conflict",
        });
        assert.deepEqual(await left3(), both3);
        // A name that fits two takes neither.
        const own3 = (await readdir(drafts3)).find((file) =>
          file.endsWith(".draft.json"),
        );
        const twin3 = join(
          drafts3,
          own3.replace(/......\.draft/, "000000.draft"),
        );
        await cp(join(drafts3, own3), twin3);
        await assert.rejects(share(sam), {
          message: /names 2 drafts: Claude, /,
        });
        await rm(twin3);
        // Stopped in between, it is neither a draft nor gone.
        const stopped3 = join(drafts3, own3.replace(".draft.", ".sharing."));
        await rename(join(drafts3, own3), stopped3);
        assert.deepEqual(await left3(), [[hinted, true], both3[1]]);
        await assert.rejects(share(sam), { message: /was being shared/ });
        // Drafted again, it is another that can be shared.
        const { draft: anew } = await draftOf({
          ...hours3,
          by: claude,
          words: "Say why: the light",
        });
        assert.notEqual(anew, hinted);
        assert.deepEqual((await share(sam, { drafts: [anew] })).removed, [
          anew,
        ]);
        await rename(stopped3, join(drafts3, own3));
        assert.deepEqual((await share(sam)).removed, [hinted]);
        await assert.rejects(share(sam), { message: /There is no draft/ });
        assert.deepEqual(
          (await readQuestion(hoursThere)).talk.messages.map(
            (one) => one.words,
          ),
          ["Mornings, for the light"],
        );
        // The same words as before another answer are said again.
        const asAnswer = { as: "answer", drafts: [], words: "Mornings" };
        await share(sam, asAnswer);
        await share(sam, { ...asAnswer, words: "Never" });
        const last3 = await share(sam, { ...asAnswer, drafts: [mused] });
        assert.deepEqual(
          [last3.answer.answer.title, last3.answer.turn, last3.removed],
          ["Mornings", 4, [mused]],
        );
        const after3 = await readQuestion({ ...hoursThere, withDrafts: true });
        assert.equal(after3.onlyHere, undefined);
        assert.deepEqual(Object.keys(after3.turns[0]).sort(), [
          "at",
          "by",
          "id",
          "turn",
          "words",
        ]);
        // Dropped from the version where it was asked, it is open again, also
        // for the others; answered anew it counts. A question that is dropped
        // waits for nobody.
        const { question: sign } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ title: "Which sign?" }),
        });
        const drop4 = async (item) => {
          await plans({ item });
          await changePlanVersion({ ...there, action: "drop", item });
          await take();
        };
        const signs = () =>
          Promise.all(
            [
              { ...there, question: sign },
              { ...inThird, question: `${sign}@${name}` },
            ].map(async (input) => {
              const read = await readQuestion(input);
              return [read.answer?.title, read.waitsFor, read.stands];
            }),
          );
        const answered4 = await answerQuestion({
          ...there,
          question: sign,
          by: sam,
          reply: { words: "Amber" },
        });
        await drop4(answered4.answer.decision);
        const open4 = [undefined, "person", "waits"];
        assert.deepEqual(await signs(), [open4, open4]);
        await answerThere(`${sign}@${name}`, sam, { words: "Blue" });
        await take();
        const blue = ["Blue", undefined, "answered"];
        assert.deepEqual(await signs(), [blue, blue]);
        // What was dropped stays so, with its reason: taken back, the new
        // answer leaves the question as the plan has it without that.
        const undo = { ...there, question: sign, by: sam };
        const first4 = answered4.answer.decision;
        const states4 = async () => {
          const { states } = await planShownStates(there);
          return [first4, `${first4}-2`].map((id) => states.get(id)?.state);
        };
        assert.deepEqual(await states4(), ["dropped", "accepted"]);
        await answerThere(`${sign}@${name}`, sam, { words: "Blue" });
        await takeBackAnswer({
          ...inThird,
          question: `${sign}@${name}`,
          by: sam,
        });
        assert.deepEqual((await signs())[1], open4);
        await take();
        assert.deepEqual(await signs(), [open4, open4]);
        assert.deepEqual(await states4(), ["dropped", "superseded"]);
        // Of two that are taken together, the first is there again.
        for (const words of ["Green", "Gold"])
          await answerThere(`${sign}@${name}`, sam, { words });
        await take();
        await takeBackAnswer(undo);
        const again4 = ["Green", undefined, "answered"];
        assert.deepEqual(await signs(), [again4, again4]);
        // Nor does it change that to take back what was dropped.
        const { question: place } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ title: "Which side?" }),
        });
        const side = { ...there, question: place, by: sam };
        await answerQuestion({ ...side, reply: { words: "East" } });
        const { answer: west } = await answerQuestion({
          ...side,
          reply: { words: "West" },
        });
        await drop4(west.decision);
        assert.equal((await takeBackAnswer(side)).answer, undefined);
        assert.equal(
          (await planShownStates(there)).states.get(west.decision).state,
          "dropped",
        );
        // Dropped is not withdrawn: it can still be, and then stays away.
        await drop4(sign);
        const away = [undefined, undefined, "set-aside"];
        assert.deepEqual(await signs(), [away, away]);
        await assert.rejects(
          answerQuestion({ ...undo, reply: { words: "Red" } }),
          { message: /dropped from the open version/ },
        );
        const { fallen: told4 } = await whyOf({
          ...inThird,
          about: `${sign}@${name}`,
        });
        assert.deepEqual(
          told4.map(({ state }) => state),
          ["set aside"],
        );
        // Given at once, each is there, with a number of its own; and said
        // again after it was taken, it is known.
        const { question: many } = await askQuestion({
          ...there,
          by: claude,
          ask: askSchema.parse({ title: "Where to?" }),
        });
        const given6 = await Promise.all(
          [1, 2, 3, 4, 5, 6].map((n) =>
            answerThere(
              `${many}@${name}`,
              { name: `P${n}`, is: "person" },
              { words: `W${n}` },
            ),
          ),
        );
        assert.ok(given6.every((one) => one.turn > 0));
        // Published is what is saved. While they are only read with it, those
        // who gave them keep them.
        await writeToQuestion({
          ...there,
          question: many,
          by: claude,
          words: "Thanks",
        });
        const { key: manyKey } = (
          await readQuestion({ ...there, question: many })
        ).asked;
        const manyFile = join(
          tree,
          ".pymtheg/shared/talk",
          manyKey,
          "question.json",
        );
        const published = async () =>
          JSON.parse(await readFile(manyFile, "utf8")).answers.length;
        assert.equal(await published(), 0);
        await takeAnswers(inThird);
        assert.equal((await take()).length, 1);
        assert.equal(await published(), 6);
        // Saved and not published, because it was stopped: the next look does.
        const before = await readFile(manyFile);
        await answerQuestion({
          ...there,
          question: many,
          by: codex,
          reply: { words: "W7" },
        });
        await writeFile(manyFile, before);
        assert.deepEqual(await take(), []);
        assert.equal(await published(), 7);
        const all6 = await readQuestion({ ...there, question: many });
        assert.equal(all6.turnsTotal, 7);
        const lastOne = all6.turns[0];
        const again6 = await answerThere(`${many}@${name}`, lastOne.by, {
          words: lastOne.words,
        });
        assert.equal(again6.already, true);
        // Git brings the question: it is still that worktree's, and what was
        // answered here before is neither lost nor written into the plan here.
        const { question: brought } = await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "By which way?" }),
        });
        await answerThere(`${brought}@${name}`, claude, { words: "By sea" });
        git("-C", tree, "add", "-A");
        git("-C", tree, "commit", "-qm", "asked");
        // On another branch that worktree does not have it: it stays, and so
        // does its answer, until the branch is back.
        git("-C", tree, "checkout", "-q", "--detach", "HEAD~1");
        await askQuestion({
          ...there,
          by: sam,
          ask: askSchema.parse({ title: "Asked on another branch?" }),
        });
        assert.deepEqual(await take(), []);
        const meanwhile = await readQuestion({
          ...inThird,
          question: `${brought}@${name}`,
        });
        assert.equal(meanwhile.answer.title, "By sea");
        git("-C", tree, "clean", "-qfd", ".pymtheg/design");
        git("-C", tree, "checkout", "-qf", name);
        git("-C", third, "merge", "-q", "--ff-only", name);
        const read3 = () => readQuestion({ ...inThird, question: brought });
        assert.equal((await read3()).answer.title, "By sea");
        const revision3 = (await read3()).revision;
        await take();
        assert.equal(
          (await answerThere(brought, sam, { agree: true })).askedIn,
          name,
        );
        assert.equal((await read3()).revision, revision3);
        assert.deepEqual(await take(), [[brought, "By sea"]]);
        // An answer that cannot be kept is none.
        const talk3 = join(
          third,
          ".pymtheg/shared/talk",
          (await read3()).asked.key,
        );
        await mkdir(talk3, { recursive: true });
        await chmod(talk3, 0o500);
        await assert.rejects(
          answerThere(brought, sam, { words: "By land" }),
          /could not be kept, and nothing was saved/,
        );
        await chmod(talk3, 0o700);
        // Once the worktree that asked is gone, the plan that has the question
        // takes what was answered beside it.
        await answerThere(brought, sam, { words: "By air" });
        git("worktree", "remove", "--force", tree);
        assert.deepEqual(
          (await takeAnswers(inThird)).map((one) => one.answer),
          ["By air"],
        );
        assert.ok((await read3()).answer.decision);
        // Without a plan of its own, a worktree sees the questions as well.
        const { question: plain } = await ask(claude, {
          title: "Seen by all?",
        });
        await rm(join(third, ".pymtheg"), { recursive: true });
        const bareList = await listQuestions({ ...inThird, you: sam });
        assert.ok(bareList.items.some((i) => i.question === `${plain}@main`));
        // Nor does it have an ignore file: what is only here, a draft or what
        // an agent has seen, is out of Git's sight all the same. And no answer
        // but that of read, which was asked for it, has a word of the draft.
        // Also where an ignore file that says less is there already.
        const shared3 = join(third, ".pymtheg/shared");
        await mkdir(shared3, { recursive: true });
        await writeFile(join(shared3, ".gitignore"), "*.db\n");
        const plain3 = { ...inThird, question: `${plain}@main` };
        const { draft: secret } = await draftOf({
          ...plain3,
          by: sam,
          words: "Quillwort, but do not tell",
        });
        await answer(plain, sam, { words: "Ferns" });
        await lookIn(inThird, plain3.question);
        const unseen = async () => {
          const seenByGit = String(
            git(
              "-C",
              third,
              "ls-files",
              "-co",
              "--exclude-standard",
              ".pymtheg",
            ),
          );
          assert.doesNotMatch(seenByGit, /\.pymtheg\/shared\/talk/);
          for (const [at, ...args] of [
            [twice, "questions", "--json"],
            [twice, "questions", "--agent", "Claude", "--json"],
            [twice, "plan", "status", "--all", "--json"],
            [twice, "plan", "item", plain, "--json"],
            [twice, "plan", "checkpoints", "--json"],
            [third, "questions", "--json"],
          ]) {
            const said = await pym(at, ...args);
            assert.equal(said.code, 0, said.stderr);
            assert.doesNotMatch(said.stdout + said.stderr, /Quillwort/);
          }
          assert.throws(() => git("grep", "-q", "--untracked", "Quillwort"), {
            status: 1,
          });
        };
        await unseen();
        const readHere = await pym(twice, "questions", "read", plain);
        assert.match(readHere.stdout, /Only here[^]*Quillwort/);
        await shareDraft({
          ...saves,
          question: plain,
          by: sam,
          as: "remark",
          words: "Shade will do",
          drafts: [secret],
        });
        await unseen();
        const readAfter = await pym(twice, "questions", "read", plain);
        assert.doesNotMatch(readAfter.stdout, /Quillwort|Only here/);
        // The first look sets nothing up. What it prints does what it shows,
        // run as it is by a shell, where Git may have another name.
        const pine = "Pine & Sons' own";
        const { draft: signed } = await draftOf({
          ...plain3,
          by: sam,
          words: "It's shady",
        });
        const look3 = await pym(
          third,
          ...["questions", "share", plain3.question, signed, "--answer"],
          ...["--even-if-built", "--by", pine, "--root", third],
        );
        assert.match(look3.stdout, /as Pine & Sons' own, for all/);
        assert.deepEqual(await readdir(join(third, ".pymtheg")), ["shared"]);
        const printed = look3.stdout
          .split("\n")
          .find((one) => one.endsWith(" --yes"));
        assert.match(printed, /--even-if-built/);
        execFileSync(
          "sh",
          ["-c", printed.replace("pymtheg", '"$NODE" "$CLI"')],
          {
            cwd: tmpdir(),
            env: {
              ...process.env,
              NODE: process.execPath,
              CLI: join(process.cwd(), "dist/cli/main.js"),
            },
            stdio: "pipe",
          },
        );
        const signedBy = (await readQuestion({ ...at, question: plain }))
          .answer;
        assert.deepEqual(
          [signedBy.title, signedBy.by.name],
          ["It's shady", pine],
        );
      } finally {
        await rm(third, { recursive: true, force: true });
        await rm(tree, { recursive: true, force: true });
      }
    } finally {
      await rm(twice, { recursive: true, force: true });
    }
    // The free records wait in a heap: the order a full re-sort of them
    // gives each time, at O(n log n) comparisons. A fixed graph where each
    // record waits for some later ones (every third for the next, every
    // fifth for the one ten on), so order and key differ.
    const graph = (n) => {
      const keys = Array.from({ length: n }, (_, i) => (i * 7919) % n);
      const waiting = Array.from({ length: n }, () => 0);
      const dependents = Array.from({ length: n }, () => []);
      const wait = (who, on) => {
        if (on >= n) return;
        waiting[who]++;
        dependents[on].push(who);
      };
      for (let i = 0; i < n; i++) {
        if (i % 3 === 0) wait(i, i + 1);
        if (i % 5 === 0) wait(i, i + 10);
      }
      return { keys, waiting, dependents };
    };
    const resorted = ({ keys, waiting, dependents }) => {
      const free = keys.map((_, i) => i).filter((i) => !waiting[i]);
      const placed = [];
      while (free.length) {
        free.sort((a, b) => keys[a] - keys[b]);
        const node = free.shift();
        placed.push(node);
        for (const d of dependents[node]) if (!--waiting[d]) free.push(d);
      }
      return placed;
    };
    {
      const small = graph(500);
      assert.deepEqual(
        readyOrder(small.keys, [...small.waiting], small.dependents),
        resorted({ ...small, waiting: [...small.waiting] }),
      );
      const large = graph(100_000);
      let comparisons = 0;
      const placed = readyOrder(
        large.keys,
        large.waiting,
        large.dependents,
        (a, b) => (comparisons++, a < b),
      );
      assert.equal(placed.length, 100_000);
      assert.ok(
        comparisons <= 2 * 100_000 * Math.ceil(Math.log2(100_000)),
        `${comparisons} comparisons`,
      );
    }
    // A question's answers are the satisfiers that are built, by the rule
    // its status reads: an accepted function with no code is not one.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "Q2", title: "Which clock?", kind: "question" },
        {
          item: "F2",
          title: "clock()",
          kind: "function",
          status: "accepted",
          connections: [{ kind: "satisfies", to: "Q2" }],
        },
      ],
    });
    const q2 = await planItemDetail({ ...options, item: "Q2" });
    assert.deepEqual([q2.status, q2.answeredBy], ["open", []]);
    // Its code linked, the function is built and answers the question: the
    // status, answeredBy and the answers open work and Studio read agree.
    await createCodeLink({ ...options, record: "F2", selector: "start" });
    const answered = await planItemDetail({ ...options, item: "Q2" });
    assert.deepEqual(
      [
        answered.status,
        answered.answeredBy,
        (await planQuestionAnswers(options)).get("plan:Q2"),
      ],
      ["answered", ["plan:F2"], ["plan:F2"]],
    );
    // finish with rest carries every item left into the next version in
    // the same change: one call, not one per item.
    const v3 = await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v3" },
      rest: "carry",
      reason: "later",
    });
    const v2 = (await planVersionStatus({ ...options, version: "v2" })).version;
    assert.deepEqual(
      [v2.progress.carried + v2.progress.built, v3.version.progress.planned],
      [v2.progress.total, v2.progress.carried],
    );
    // Planned again with their code (a baseline), F1 and Q1 are new work in
    // v3: read in v3, the function is planned and the question open, with
    // no answer from outside v3; and so wherever they are shown, as v3 is
    // the open version.
    await createCodeLink({ ...options, record: "Q1", selector: "start" });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "F1" }, { item: "Q1" }],
    });
    const shown = async (version) => {
      const f = await planItemDetail({ ...options, item: "F1", version });
      const q = await planItemDetail({ ...options, item: "Q1", version });
      return [f.status, q.status, q.answeredBy];
    };
    assert.deepEqual(
      [await shown("v3"), await shown(undefined)],
      [
        ["planned", "open", []],
        ["planned", "open", []],
      ],
    );
    // What it was answered with is still why the code is so.
    const [stillWhy] = (await whyOf({ ...options, about: "Q1" })).reasons;
    assert.equal(stillWhy.askedAgainIn, "v3");
    // What was built in a time: F1 only from a link made after it came into
    // v3 with its old code, on that link's day, and never by the old one.
    const day = (n) => `2026-11-${n}T00:00:00.000Z`;
    const since = () =>
      happened({ ...options, bounds: [day(14), day(15), day(16)], most: 9 });
    const builtAt = async (item) =>
      (await since()).built.latest.find(({ record }) => record === item)?.at;
    assert.equal(await builtAt("F1"), undefined);
    assert.equal((await since()).built.hasUndated, true);
    assert.ok(await builtAt("F2"));
    const { link: newer } = await createCodeLink({
      ...options,
      record: "F1",
      selector: "inner",
    });
    assert.equal(await builtAt("F1"), newer.created);
    const { counts, latest } = (await since()).built;
    assert.deepEqual(counts, [0, latest.length, 0]);
    // What reached the main branch: a merge is one change, called by what it
    // brings, and so is a commit on it. Git is asked where the folder is
    // trusted; what is not known is said, and is not none.
    const changed = async () => (await since()).changes;
    assert.deepEqual(await changed(), { unknown: "no-git" });
    const git = (at, ...args) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
        {
          cwd: root,
          stdio: "pipe",
          env: { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
        },
      );
    const commit = (at, ...said) =>
      git(
        at,
        "commit",
        "-q",
        "--allow-empty",
        ...said.flatMap((m) => ["-m", m]),
      );
    git(day(10), "init", "-q", "-b", "main");
    await writeLocalTrust(root, "source-only");
    assert.deepEqual(await changed(), { unknown: "not-trusted" });
    await writeLocalTrust(root, "trusted");
    assert.deepEqual(await changed(), {
      branch: "main",
      counts: [0, 0, 0],
      latest: [],
    });
    commit(day(10), "Begin");
    git(day(14), "checkout", "-q", "-b", "side");
    commit(day(14), "One");
    commit(day(14), "Two");
    git(day(14), "checkout", "-q", "main");
    const merge = ["Merge pull request #7 from side", "-m", "Count from one"];
    git(day(15), "merge", "-q", "--no-ff", "side", "-m", ...merge);
    commit(day(16), "Count faster (#8)");
    commit(day(17), "Correct a word");
    // Made anew with its old time, it hides none of those below it.
    commit(day(12), "Begin the next");
    const reached = await changed();
    assert.deepEqual(
      [reached.branch, reached.counts, reached.knownFrom],
      ["main", [0, 1, 2], undefined],
    );
    assert.deepEqual(reached.latest, [
      { at: day(17), title: "Correct a word", isMerge: false },
      { at: day(16), title: "Count faster", isMerge: false, number: "#8" },
      { at: day(15), title: "Count from one", isMerge: true, number: "#7" },
      { at: day(12), title: "Begin the next", isMerge: false },
      { at: day(10), title: "Begin", isMerge: false },
    ]);
    // What is counted and what is listed are of one list.
    const { changes: one } = await happened({
      ...options,
      bounds: [day(14)],
      most: 1,
    });
    assert.deepEqual([one.counts, one.latest], [[3], [reached.latest[0]]]);
    // Asked for in groups, since a command has a longest length, they are the
    // same in the same order.
    const inTwos = await changesToMain(root, day(11), 9, undefined, 2);
    assert.deepEqual(inTwos.latest, reached.latest);
    // Cut off by a shallow clone, it is known only from there.
    const cutAt = execFileSync("git", ["rev-parse", "main~2"], { cwd: root });
    await writeFile(join(root, ".git/shallow"), cutAt);
    const cut = await changed();
    assert.deepEqual([cut.counts, cut.knownFrom], [[0, 0, 2], day(16)]);
    await rm(join(root, ".git"), { recursive: true });
    // Every status, judged a chunk of records at a time in one pass (as
    // Studio and MCP records pages read them), is the one each record's
    // detail shows when it is judged alone.
    const { statuses } = await planCodeStatuses(options);
    const alone = {};
    for (const id of Object.keys(statuses))
      alone[id] = (await planItemDetail({ ...options, item: id })).status;
    assert.ok(Object.keys(statuses).length >= 5, JSON.stringify(statuses));
    const { states: named } = await planShownStates(
      options,
      Object.keys(alone),
    );
    assert.deepEqual(
      Object.fromEntries([...named].map(([id, { state }]) => [id, state])),
      alone,
    );
    // Each state says what it comes from, from where it was judged.
    const reasoned = await project();
    try {
      const at = { root: reasoned, writer };
      const part = (item, parent) => ({ item, title: item, parent });
      const component = (item) => ({ item, title: item, kind: "component" });
      await changePlanVersion({
        ...at,
        action: "start",
        id: "v1",
        items: [
          { item: "F", title: "start()", kind: "function", parent: "MADE" },
          { item: "R", title: "Nothing yet" },
          component("OWN"),
          part("OWN1", "OWN"),
          component("MADE"),
          component("OPEN"),
          part("OPEN1", "OPEN"),
          component("GONE"),
          part("GONE1", "GONE"),
          component("HOLLOW"),
          part("HOLLOW1", "HOLLOW"),
          component("LEFT"),
          part("LEFT1", "LEFT"),
          { item: "Q", title: "Which?", kind: "question" },
          { item: "QGONE", title: "Whether?", kind: "question" },
          {
            item: "D",
            title: "This",
            kind: "decision",
            status: "accepted",
            connections: [{ kind: "satisfies", to: "Q" }],
          },
        ],
      });
      const starts = {};
      for (const record of ["F", "OWN"])
        starts[record] = (
          await createCodeLink({ ...at, record, selector: "start" })
        ).link.id;
      for (const item of ["GONE", "QGONE", "HOLLOW1"])
        await changePlanVersion({ ...at, action: "drop", item });
      await changePlanVersion({ ...at, action: "disable", item: "LEFT" });
      const { states: why } = await planShownStates(at, [
        "F",
        "R",
        "OWN",
        "MADE",
        "OPEN",
        "GONE",
        "LEFT",
        "Q",
        "QGONE",
        "D",
      ]);
      assert.deepEqual(
        [...why].map(([id, { state, because }]) => [id, state, because]),
        [
          ["F", "built", "code"],
          ["R", "planned", "nothing"],
          ["OWN", "built", "code"],
          ["MADE", "built", "parts"],
          ["OPEN", "planned", "parts"],
          ["GONE", "dropped", "version"],
          ["LEFT", "disabled", "version"],
          ["Q", "answered", "satisfier"],
          ["QGONE", "dropped", "version"],
          ["D", "accepted", "status"],
        ],
      );
      // Dropped is not withdrawn: once it is, it does not come back in v2.
      const gone = { ...at, question: "QGONE" };
      const sam = { name: "Sam", is: "person" };
      const { already } = await withdrawQuestion({ ...gone, by: sam });
      assert.equal(already, false);
      // And what to do next, told from the same reads.
      const held = {};
      const service = studio.createStudioService(reasoned);
      const next = async (...ids) => {
        const told = {};
        for (const id of ids) {
          const { next } = await answerPlan(
            service,
            held,
            { what: "version", id: "plan:" + id },
            new AbortController().signal,
          );
          told[id] = next;
        }
        return told;
      };
      try {
        assert.deepEqual(
          await next("R", "OPEN", "GONE", "LEFT", "HOLLOW", "F"),
          {
            R: { do: "build", owner: undefined },
            OPEN: { do: "wait" },
            GONE: { do: "nothing", why: "dropped", version: "v1" },
            LEFT: { do: "nothing", why: "left-out", version: "v1" },
            HOLLOW: { do: "no-parts-left" },
            F: { do: "nothing", why: "done" },
          },
        );
        // A later version: what was dropped or left out was so in the one
        // before; a finished component has work again with a new part.
        await changePlanVersion({
          ...at,
          action: "finish",
          next: { id: "v2" },
          rest: "carry",
          reason: "later",
        });
        assert.equal((await readQuestion(gone)).stands, "set-aside");
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [
            { item: "NEW", title: "New part", parent: "MADE", owner: "ann" },
            { item: "F", note: "Said in other words." },
            { ...component("ONLY"), requires: "parts" },
          ],
        });
        await changePlanVersion({ ...at, action: "drop", item: "F" });
        await changePlanVersion({ ...at, action: "drop", item: "OWN1" });
        assert.deepEqual(
          await next("GONE", "LEFT", "MADE", "NEW", "ONLY", "OWN"),
          {
            GONE: { do: "nothing", why: "dropped", version: "v1" },
            LEFT: { do: "nothing", why: "left-out", version: "v1" },
            MADE: {
              do: "parts",
              parts: [{ id: "plan:NEW", name: "New part" }],
              more: 0,
            },
            NEW: { do: "build", owner: "ann" },
            // Code of its own would not count.
            ONLY: { do: "add-parts" },
            OWN: { do: "nothing", why: "done" },
          },
        );
        // Only the record changed: its code is not said to have changed.
        await editPlanned(
          service,
          {
            item: "OWN",
            note: "Said in other words.",
          },
          new AbortController().signal,
        );
        assert.deepEqual(await next("OWN"), {
          OWN: { do: "still-fits", link: starts.OWN, code: "start", more: 0 },
        });
        await changePlanVersion({
          ...at,
          action: "plan",
          items: [{ item: "OWN" }],
        });
        // Its code is linked already: what is left is to change it.
        assert.deepEqual(await next("OWN"), {
          OWN: { do: "change-code", owner: undefined, version: "v2" },
        });
        await changePlanVersion({ ...at, action: "drop", item: "OWN" });
        // Dropped, it asks for no work, whatever its link says.
        assert.deepEqual(await next("OWN"), {
          OWN: { do: "nothing", why: "dropped", version: "v2" },
        });
        // Moved with the same text, its code is not said to have changed.
        await changePlanVersion({ ...at, action: "replan", item: "F" });
        await writeFile(join(reasoned, "ts", "moved.ts"), tsSource);
        await rm(join(reasoned, "ts", "app.ts"));
        await executeGraph({ command: "index", root: reasoned });
        assert.deepEqual(await next("F"), {
          F: {
            do: "moved-code",
            to: "ts/moved.ts",
            link: starts.F,
            code: "start",
            more: 0,
          },
        });
        // Code that was never read is neither changed nor gone.
        await closePlan(held);
        await rm(storagePath(reasoned, "graph"), { force: true });
        assert.deepEqual(await next("F"), {
          F: { do: "read-code", link: starts.F, code: "start", more: 0 },
        });
      } finally {
        await closePlan(held);
        await studio.close(service);
      }
    } finally {
      await rm(reasoned, { recursive: true, force: true });
    }
    // The pass is kept between calls (the same answer object) only while
    // nothing it reads changed: a version change, a link change and an
    // edit of the linked code, re-indexed, are each read afresh.
    const fresh = await project();
    try {
      const at = { root: fresh, writer };
      const read = async () => (await planCodeStatuses(at)).statuses;
      await changePlanVersion({
        ...at,
        action: "start",
        id: "v1",
        items: [{ item: "F1", title: "start()", kind: "function" }],
      });
      const linked = await createCodeLink({
        ...at,
        record: "F1",
        selector: "start",
      });
      const first = await read();
      assert.equal(first.F1, "built");
      assert.equal(await read(), first);
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "F2", title: "stop()", kind: "function" }],
      });
      const versioned = await read();
      assert.notEqual(versioned, first);
      assert.deepEqual([versioned.F1, versioned.F2], ["built", "planned"]);
      await removeCodeLink({ ...at, link: linked.link.id });
      assert.equal((await read()).F1, "planned");
      const relinked = await createCodeLink({
        ...at,
        record: "F1",
        selector: "start",
      });
      assert.equal((await read()).F1, "built");
      // The store's file replaced under a read that has opened it (a
      // restore: the same revision with F1's link removed, F2's kept): what
      // that read saw is not kept as the answer for the file now there.
      const f2Link = await createCodeLink({
        ...at,
        record: "F2",
        selector: "lookup",
      });
      const db = storagePath(fresh, "planning");
      copyFileSync(db, db + ".swap");
      const { DatabaseSync: Sqlite } = await import("node:sqlite");
      const swap = new Sqlite(db + ".swap");
      swap
        .prepare("UPDATE code_links SET removed = 1 WHERE id = ?")
        .run(relinked.link.id);
      swap.close();
      keptAnswerHooks.beforeKey = () => {
        keptAnswerHooks.beforeKey = undefined;
        renameSync(db + ".swap", db);
      };
      try {
        await read();
        assert.equal(keptAnswerHooks.beforeKey, undefined);
        assert.equal((await read()).F1, "planned");
      } finally {
        keptAnswerHooks.beforeKey = undefined;
      }
      await createCodeLink({ ...at, record: "F1", selector: "start" });
      assert.equal((await read()).F1, "built");
      // After a save, the statuses kept for the revision before it are
      // carried, and only the records the save can change are judged again:
      // each changed record and what its parent and satisfies connections
      // reach, before and after (plan-status-carry.ts). Each answer equals
      // a full pass.
      const plan = (items) =>
        changePlanVersion({ ...at, action: "plan", items });
      await plan([
        { item: "C1", title: "Clock", kind: "component" },
        { item: "C2", title: "Timer", kind: "component" },
        { item: "F1", parent: "C1" },
        { item: "F2", parent: "C1" },
        { item: "X1", title: "tick()", kind: "function", parent: "C1" },
        { item: "Q1", title: "Which tick?", kind: "question" },
        { item: "Q2", title: "Which timer?", kind: "question" },
        {
          item: "D1",
          title: "Tick each second",
          kind: "decision",
          connections: [{ kind: "satisfies", to: "Q1" }],
        },
      ]);
      await read();
      const ways = [];
      statusCarryHooks.read = (how) => ways.push(how);
      const judged = [];
      // The plan's list as a reader that stays open gives it, and as one
      // that judges every record anew does: the same after every save.
      const app = studio.createStudioService(fresh);
      const staying = {};
      const lists = async (held) => {
        const views = [];
        const { signal } = new AbortController();
        for (const view of ["all", "next", "built", "attention"]) {
          const { items, total } = await answerPlan(
            app,
            held,
            { what: "list", ask: { view, offset: 0, limit: 500 } },
            signal,
          );
          views.push({ view, total, items });
        }
        // And what each record's page says of it.
        for (const id of ["F1", "F2", "C1", "Q1", "D1"])
          views.push(
            await answerPlan(
              app,
              held,
              { what: "version", id: "plan:" + id },
              signal,
              // One defined twice has no page under its own ID.
            ).catch((error) => error.message),
          );
        return views;
      };
      await lists(staying);
      const again = {},
        kept = {};
      const after = async (shape, save) => {
        const { basis } = staying.plan.standing,
          { again: looked } = codeAttentionHooks;
        await save();
        const once = {};
        const now = await lists(staying);
        const { standing } = staying.plan;
        again[shape] = standing.again;
        // Whether the order was kept, and how many records alone were
        // compared with the code (none where all were).
        kept[shape] = [
          standing.basis === basis,
          codeAttentionHooks.again - looked,
        ];
        assert.deepEqual(now, await lists(once), shape);
        await closePlan(once);
        ways.length = 0;
        const carried = await read();
        const [how] = ways;
        await forgetKeptAnswers(fresh);
        assert.deepEqual(carried, await read(), shape);
        judged.push([shape, how.carried ?? how.full]);
      };
      try {
        await after("edit", () => plan([{ item: "F1", title: "begin()" }]));
        await after("parent moved", () => plan([{ item: "F2", parent: "C2" }]));
        await after("satisfies added", () =>
          plan([
            { item: "F2", connections: [{ kind: "satisfies", to: "Q2" }] },
          ]),
        );
        await after("satisfies removed", () =>
          plan([{ item: "F2", disconnect: [{ kind: "satisfies", to: "Q2" }] }]),
        );
        await after("made of parts", () =>
          plan([{ item: "C2", requires: "parts" }]),
        );
        await after("link lost", () =>
          removeCodeLink({ ...at, link: f2Link.link.id }),
        );
        await after("question answered", () =>
          plan([{ item: "D1", status: "accepted" }]),
        );
        // Its answer's own text changed: the question is judged again.
        await after("answer edited", () =>
          plan([{ item: "D1", title: "Tick each half second" }]),
        );
        // X1 removed and added again in one save, another kind and parent.
        await after("removed and added", () =>
          plan([
            { item: "X9", renameFrom: "X1" },
            { item: "X1", title: "Ticker", kind: "component", parent: "C2" },
          ]),
        );
        await after("removed", () => removePlanRecord({ ...at, item: "X9" }));
        // Shapes judged in full: a record whose own ID starts with plan:,
        // a save whose earlier text cannot be read, and an ID defined twice.
        // A load of the folder (the first and last here) writes every code
        // link again, so it is judged in full for that before anything else.
        const folder = join(fresh, ".pymtheg/design/plan");
        await after("own ID starts with plan:", async () => {
          const f2 = JSON.parse(
            await readFile(join(folder, "records/F2.json"), "utf8"),
          );
          await writeFile(
            join(folder, "records/plan%3AZ1.json"),
            JSON.stringify({ ...f2, id: "plan:Z1", title: "z()", links: [] }),
          );
          await writeFile(
            join(folder, "order"),
            (await readFile(join(folder, "order"), "utf8")) + "plan%3AZ1\n",
          );
        });
        // While it is there, any save is judged in full, an edit of
        // another record too.
        await after("edited beside a plan: ID", () =>
          plan([{ item: "Q2", title: "Which timer, then?" }]),
        );
        await after("plan: ID removed", async () => {
          await rm(join(folder, "records/plan%3AZ1.json"));
          await writeFile(
            join(folder, "order"),
            (await readFile(join(folder, "order"), "utf8")).replace(
              "plan%3AZ1\n",
              "",
            ),
          );
        });
        await after("earlier text unreadable", async () => {
          await plan([{ item: "F1", title: "start()" }]);
          const db = new Sqlite(storagePath(fresh, "planning"));
          try {
            const snapshot = (checkpoint) =>
              db
                .prepare("SELECT snapshot FROM checkpoints WHERE id = ?")
                .get(checkpoint).snapshot;
            const head = db
              .prepare("SELECT value FROM meta WHERE key = 'active'")
              .get().value;
            const { parent } = db
              .prepare(
                "SELECT parent FROM checkpoint_parents WHERE checkpoint = ?",
              )
              .get(head);
            const gone = db
              .prepare(
                "SELECT hash FROM documents WHERE revision = ?1 AND path LIKE '%.json' EXCEPT SELECT hash FROM documents WHERE revision = ?2",
              )
              .all(snapshot(parent), snapshot(head));
            assert.ok(gone.length);
            for (const { hash } of gone)
              db.prepare("DELETE FROM blobs WHERE hash = ?").run(hash);
          } finally {
            db.close();
          }
        });
        // The folder refuses a native ID listed twice; a plan document
        // beside it defining a native record's ID again is accepted.
        await after("defined twice", async () => {
          const f1 = JSON.parse(
            await readFile(join(folder, "records/F1.json"), "utf8"),
          );
          await mkdir(join(fresh, ".pymtheg/design/documents"), {
            recursive: true,
          });
          await writeFile(
            join(fresh, ".pymtheg/design/documents/merged.json"),
            JSON.stringify({
              schema: "pymtheg.plan/v1",
              items: [{ ...f1, kind: "component", title: "Merged" }],
            }),
          );
        });
        await after("defined twice, then edited", () =>
          plan([{ item: "F1", title: "start again()" }]),
        );
        await after("code indexed anew", async () => {
          await writeFile(
            join(fresh, "ts", "app.ts"),
            tsSource.replaceAll("start", "open"),
          );
          await executeGraph({ command: "index", root: fresh });
        });
      } finally {
        statusCarryHooks.read = undefined;
        await closePlan(staying);
        await studio.close(app);
      }
      // Only what a save reaches is judged again, where that is known.
      assert.deepEqual(
        [again["made of parts"], again["link lost"], again.removed],
        [["C2"], ["C2", "F2"], ["C1", "X9"]],
      );
      assert.equal(again["earlier text unreadable"], null);
      // Other words leave the order as it is and are compared with the code
      // for that record alone; what a comparison rests on is compared whole.
      assert.deepEqual(again.edit, []);
      assert.deepEqual(kept.edit, [true, 1]);
      assert.deepEqual(kept["parent moved"], [false, 0]);
      assert.deepEqual(kept["question answered"], [false, 1]);
      assert.deepEqual(kept["earlier text unreadable"], [false, 0]);
      assert.deepEqual(kept["code indexed anew"], [false, 0]);
      assert.deepEqual(judged, [
        ["edit", ["C1", "F1"]],
        ["parent moved", ["C1", "C2", "F2"]],
        ["satisfies added", ["C2", "F2", "Q2"]],
        ["satisfies removed", ["C2", "F2", "Q2"]],
        ["made of parts", ["C2"]],
        ["link lost", "code links changed"],
        ["question answered", ["D1", "Q1"]],
        ["answer edited", ["D1", "Q1"]],
        ["removed and added", ["C1", "C2", "X1", "X9"]],
        ["removed", ["C1", "X9"]],
        ["own ID starts with plan:", "code links changed"],
        ["edited beside a plan: ID", "an ID starts with plan:"],
        ["plan: ID removed", "code links changed"],
        ["earlier text unreadable", "saves not readable"],
        ["defined twice", "code links changed"],
        ["defined twice, then edited", "an ID defined more than once"],
        ["code indexed anew", "code graph changed"],
      ]);
      await writeFile(
        join(fresh, "ts", "app.ts"),
        tsSource.replaceAll("start", "begin"),
      );
      await executeGraph({ command: "index", root: fresh });
      assert.notEqual((await read()).F1, "built");
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
    // One state for a record, in the list and on its page, for whoever
    // finished the version, who pulled it and who cloned it: the open
    // version's judgement, else the status set since the version it was built
    // in ended, else how that ended.
    const stood = await project();
    const others = [];
    // The project as another checkout has it: its files and its design text.
    const checkout = async () => {
      const root = await mkdtemp(join(tmpdir(), "pym-stood-"));
      others.push(root);
      await cp(stood, root, {
        recursive: true,
        filter: (path) => !relative(stood, path).startsWith(".pymtheg"),
      });
      await pull(root);
      await executeGraph({ command: "index", root });
      return root;
    };
    const pull = async (root, change = () => {}) => {
      const design = join(root, ".pymtheg/design");
      await rm(design, { recursive: true, force: true });
      await cp(join(stood, ".pymtheg/design"), design, { recursive: true });
      await change(design);
    };
    // As a release before 0.9.15 finished it.
    const withoutKept = async (design) => {
      const folder = join(design, "versions/v1/entries");
      for (const name of await readdir(folder)) {
        const entry = JSON.parse(await readFile(join(folder, name), "utf8"));
        delete entry.baseline;
        await writeFile(join(folder, name), JSON.stringify(entry) + "\n");
      }
    };
    const signal = new AbortController().signal;
    const statesIn = async (root, items) => {
      const app = studio.createStudioService(root);
      const reader = {};
      try {
        await loadDesignText(root);
        const listed = await answerPlan(
          app,
          reader,
          { what: "list", ask: { view: "all", offset: 0, limit: 100 } },
          signal,
        );
        const inList = new Map(listed.items.map((r) => [r.id, r.status]));
        const { states } = await planShownStates({ root });
        const seen = {};
        for (const item of items) {
          const { status } = await planItemDetail({ root, item });
          assert.deepEqual(
            [inList.get("plan:" + item), states.get(item).state],
            [status, status],
            item,
          );
          seen[item] = status;
        }
        return seen;
      } finally {
        await closePlan(reader);
        await studio.close(app);
      }
    };
    try {
      const at = { root: stood, writer };
      const built = "built";
      const cases = [
        // Kind, status as v1 ended, set since, planned again; shown as v1
        // ended, now, and now where v1 kept no status and nobody saw it.
        ["requirement", "proposed", [], false, built, built, built],
        ["requirement", "in-progress", [], false, built, built, built],
        ["requirement", "implemented", [], false, built, built, built],
        ["requirement", "accepted", [], false, built, built, built],
        [
          "requirement",
          "proposed",
          ["superseded"],
          false,
          built,
          "superseded",
          "superseded",
        ],
        [
          "requirement",
          "proposed",
          ["in-progress"],
          false,
          built,
          "in-progress",
          built,
        ],
        [
          "requirement",
          "in-progress",
          ["implemented"],
          false,
          built,
          "implemented",
          built,
        ],
        [
          "requirement",
          "accepted",
          ["proposed"],
          false,
          built,
          "proposed",
          built,
        ],
        // Set back to what it was as v1 ended: v1 counts.
        [
          "requirement",
          "proposed",
          ["superseded", "proposed"],
          false,
          built,
          built,
          built,
        ],
        ["requirement", "proposed", [], true, "planned", "planned", "planned"],
        [
          "requirement",
          "proposed",
          ["in-progress"],
          true,
          "planned",
          "in-progress",
          "in-progress",
        ],
        [
          "requirement",
          "proposed",
          ["superseded"],
          true,
          "planned",
          "superseded",
          "superseded",
        ],
        ["function", "proposed", [], false, built, built, built],
        ["function", "proposed", [], true, "planned", "planned", "planned"],
        [
          "function",
          "proposed",
          ["superseded"],
          false,
          built,
          "superseded",
          "superseded",
        ],
        ["decision", "accepted", [], false, "accepted", "accepted", "accepted"],
        [
          "decision",
          "accepted",
          ["proposed"],
          false,
          "accepted",
          "proposed",
          "proposed",
        ],
        [
          "decision",
          "accepted",
          ["superseded"],
          false,
          "accepted",
          "superseded",
          "superseded",
        ],
        [
          "risk",
          "reviewed",
          ["in-progress"],
          false,
          "reviewed",
          "in-progress",
          "in-progress",
        ],
      ].map(([kind, was, since, planned, ended, now, older], n) => ({
        ...{ item: "S" + n, title: `${kind} ${n}`, kind, was, since, planned },
        shown: { ended, now, older },
      }));
      const items = cases.map(({ item }) => item);
      const expected = (when) =>
        Object.fromEntries(cases.map((c) => [c.item, c.shown[when]]));
      await changePlanVersion({
        ...at,
        action: "start",
        id: "v1",
        items: cases.map(({ item, title, kind, was }) => ({
          item,
          title,
          kind,
          status: was,
        })),
      });
      for (const { item, kind } of cases)
        if (kind === "requirement" || kind === "function")
          await createCodeLink({ ...at, record: item, selector: "start" });
      const pulled = await checkout();
      await statesIn(pulled, items);
      await changePlanVersion({ ...at, action: "finish", next: { id: "v2" } });
      await changePlanVersion({
        ...at,
        action: "plan",
        items: cases.filter((c) => c.planned).map(({ item }) => ({ item })),
      });
      // What an entry keeps is no baseline: not in the finished version, nor
      // in the one it is planned into again.
      const kept = await openArchitectureStore(stood, { readOnly: true });
      const [inV1, inV2] = ["v1", "v2"].map((version) =>
        versionEntry(kept.db, version, "S9"),
      );
      closeArchitectureStore(kept);
      assert.deepEqual(
        [inV1.endedAs, inV1.baseline, inV2.endedAs, Object.keys(inV2.baseline)],
        ["proposed", undefined, undefined, inV1.links],
      );
      await pull(pulled);
      for (const root of [stood, pulled, await checkout()])
        assert.deepEqual(await statesIn(root, items), expected("ended"));
      const app = studio.createStudioService(stood);
      for (const { item, since } of cases)
        for (const status of since) {
          const s = await openArchitectureStore(stood, { readOnly: true });
          const record = planRecord(s.db, item);
          closeArchitectureStore(s);
          await studio.savePlanItem(
            app,
            await architectureHead(app.architecture),
            { ...record, status },
            "Edit",
            signal,
            { document: "architecture/plan.json", originalId: item },
          );
        }
      await studio.close(app);
      await pull(pulled);
      for (const root of [stood, pulled, await checkout()])
        assert.deepEqual(await statesIn(root, items), expected("now"));
      // v1 itself says how it ended, whatever its records are now; only the
      // open version has a second word.
      const rowsOf = async (root, version) => {
        const { items } = (await planVersionStatus({ root, version })).version;
        return Object.fromEntries(
          items.map((i) => [i.item, [i.state, i.status].filter(Boolean)]),
        );
      };
      // So does a record read in it, with the status it had then.
      const D = cases.find(
        ({ kind, shown }) => kind === "decision" && shown.now === "superseded",
      ).item;
      for (const root of [stood, pulled, others.at(-1)])
        assert.equal(
          (await planItemDetail({ root, item: D, version: "v1" })).status,
          "accepted",
        );
      const ofV1 = await rowsOf(stood, "v1");
      assert.deepEqual(
        Object.values(ofV1).flat().sort(),
        cases
          .map(({ kind }) =>
            kind === "decision" || kind === "risk" ? "accepted" : built,
          )
          .sort(),
      );
      for (const root of [pulled, others.at(-1)]) {
        assert.deepEqual(await rowsOf(root, "v1"), ofV1);
        assert.deepEqual(
          Object.values(await rowsOf(root, "v2"))
            .flat()
            .sort(),
          Object.values(await rowsOf(stood, "v2"))
            .flat()
            .sort(),
        );
      }
      assert.ok(
        Object.values(await rowsOf(stood, "v2")).some(([, status]) => status),
      );
      // Finished by an earlier release: the history of who finished it tells
      // the same; elsewhere v1 counts.
      await pull(pulled, withoutKept);
      assert.deepEqual(await statesIn(pulled, items), expected("older"));
      await withoutKept(join(stood, ".pymtheg/design"));
      assert.deepEqual(await statesIn(stood, items), expected("now"));
    } finally {
      for (const root of [stood, ...others])
        await rm(root, { recursive: true, force: true });
    }
    // An ID SQLite's json_each reads otherwise (a lone surrogate) is judged
    // as any other: the question an accepted decision satisfies is
    // answered, in the whole pass and in its detail.
    const odd = "Q\uD800";
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: odd, title: "Which odd clock?", kind: "question" },
        {
          item: "D9",
          title: "Use the odd clock",
          kind: "decision",
          status: "accepted",
          connections: [{ kind: "satisfies", to: odd }],
        },
      ],
    });
    assert.deepEqual(
      [
        (await planCodeStatuses(options)).statuses[odd],
        (await planItemDetail({ ...options, item: odd })).status,
      ],
      ["answered", "answered"],
    );
    // A Markdown design's headings with IDs become records in one call,
    // each linked to its heading; planning it again writes only changes,
    // and a record whose heading went is reported, not deleted.
    const design = (text) =>
      mkdir(join(root, "design"), { recursive: true }).then(() =>
        writeFile(join(root, "design/requirements.md"), text),
      );
    const imported = async (...flags) => {
      const run = await pym(
        root,
        "import-architecture",
        "design",
        "--into",
        ".",
        "--format",
        "json",
        ...flags,
      );
      // A heading a record links to may go only when allowed (exit 2).
      assert.equal(JSON.parse(run.stdout).committed, true, run.stderr);
    };
    // Q1 exists already: it is adopted (linked), and keeps its own fields.
    const q1Heading =
      "\n## Q1 The document's words for Q1\n\nNot the record's.\n";
    await design(
      "# Design\n\n## R10 Back up files\n\nReads the paths.\n\n## D10 Decision: One store\n\nOne file.\n" +
        q1Heading,
    );
    await imported();
    const fromDocument = async () =>
      (
        await changePlanVersion({
          ...options,
          action: "plan",
          items: [],
          fromDocument: "requirements.md",
        })
      ).fromDocument;
    const first = await fromDocument();
    assert.deepEqual(
      [first.created, first.linked, first.skipped],
      [["R10", "D10"], ["Q1"], 1],
    );
    const d10 = await planItemDetail({ ...options, item: "D10" });
    assert.deepEqual(
      [d10.kind, d10.status, d10.title, d10.note],
      ["decision", "proposed", "One store", "One file."],
    );
    assert.ok(
      d10.connections.some(
        (c) => c.kind === "supports" && c.target.startsWith("heading:"),
      ),
    );
    assert.deepEqual((await fromDocument()).unchanged, ["R10", "D10", "Q1"]);
    await design(
      "# Design\n\n## R10 Risk: Back up files\n\nReads every path.\n" +
        q1Heading,
    );
    await imported("--allow-broken-links");
    // A plan write that stops after its store commit and plan/order, before
    // its record file: reported as a stopped write, and the next refresh
    // finishes writing the files instead of asking for a repair.
    // (Something already at the record file's own path refuses the write
    // before anything is saved.)
    const taken = join(root, ".pymtheg/design/plan/records/RX1.json");
    await mkdir(taken);
    const unsaved = await pym(root, "plan", "add", "RX1", "--title", "Stopped");
    assert.equal(unsaved.code, 3);
    assert.match(unsaved.stdout + unsaved.stderr, /RX1\.json/);
    await rm(taken, { recursive: true });
    assert.deepEqual(await designFilesReport(root), {});
    const blocked = join(root, ".pymtheg/design/plan/records");
    await chmod(blocked, 0o500);
    const stopped = await pym(root, "plan", "add", "RX1", "--title", "Stopped");
    assert.equal(stopped.code, 3);
    assert.match(
      stopped.stderr,
      /This change is saved in Pymtheg, but not in all of the design files \(without it: .*RX1\)/,
    );
    await chmod(blocked, 0o700);
    // As a write that was killed leaves its own.
    const staged = join(blocked, `.${randomUUID()}.tmp`);
    await writeFile(staged, "{");
    assert.match(
      (await designFilesReport(root)).designFiles?.message ?? "",
      /A design write stopped before all the shared design files/,
    );
    // A hand edit made meanwhile is never written over: the write is finished
    // beside it.
    const records = join(root, ".pymtheg/design/plan/records");
    const other = join(
      records,
      // A record file (the stopped write left its staging file beside).
      (await readdir(records)).find(
        (f) => /^[^.].*\.json$/.test(f) && f !== "RX1.json",
      ),
    );
    const before = await readFile(other, "utf8");
    const handEdited = before.replace(/"title": "/, '"title": "By hand: ');
    await writeFile(other, handEdited);
    const besides = await pym(
      root,
      "import-architecture",
      "design",
      "--into",
      ".",
      "--format",
      "json",
      "--allow-broken-links",
    );
    assert.equal(besides.code, 0, besides.stdout + besides.stderr);
    assert.equal(await readFile(other, "utf8"), handEdited);
    assert.match(await readFile(taken, "utf8"), /"Stopped"/);
    await assert.rejects(readFile(staged), { code: "ENOENT" });
    assert.equal((await designFilesReport(root)).designFiles, undefined);
    // The same record changed in both: nothing is saved until one is kept, and
    // the other is a step in the history.
    await chmod(blocked, 0o500);
    assert.equal(
      (await pym(root, "plan", "add", "RX1", "--title", "Saved here")).code,
      3,
    );
    await chmod(blocked, 0o700);
    await writeFile(
      taken,
      (await readFile(taken, "utf8")).replace('"Stopped"', '"In the file"'),
    );
    for (const args of [
      ["plan", "status"],
      ["plan", "keep", "saved", "R1"],
      ["link", "requirement", "RX2", "--title", "Another"],
    ]) {
      const asked = await pym(root, ...args);
      assert.equal(asked.code, 3);
      assert.match(asked.stderr, /Two versions of RX1: .*plan keep saved/);
      // Not a fault of the call, for an agent to mend.
      assert.match(asked.stderr, /\[person-must-choose\]/);
    }
    assert.match(await readFile(taken, "utf8"), /"In the file"/);
    // Studio can be read meanwhile, and says what waits until it is settled.
    const screen = await startStudio({ path: root });
    const read = async (path) => {
      const answer = await fetch(new URL("/api/" + path, screen.url), {
        headers: { Authorization: "Bearer " + screen.token },
      });
      assert.equal(answer.status, 200, path);
      return answer.json();
    };
    try {
      assert.match((await read("last-plan")).refused, /Two versions of RX1:/);
      assert.ok((await read("architecture/plan-list?view=all")).total);
      const settled = await pym(root, "plan", "keep", "saved", "RX1");
      assert.equal(settled.code, 0, settled.stderr);
      assert.equal((await read("last-plan")).refused, null);
    } finally {
      await screen.close();
    }
    assert.match(await readFile(taken, "utf8"), /"Saved here"/);
    const steps = await pym(root, "plan", "checkpoints", "--json");
    assert.deepEqual(
      JSON.parse(steps.stdout)
        .items.slice(0, 2)
        .map(({ label }) => label),
      [
        "Put together with .pymtheg/design",
        "Put together with .pymtheg/design",
      ],
    );
    // What belongs to a record goes with the choice for it, and so do all the
    // versions where not the same one is open: never file by file.
    const orderPath = join(root, ".pymtheg/design/plan/order"),
      versionPath = join(root, ".pymtheg/design/versions/v3/version.json"),
      entryPath = join(root, ".pymtheg/design/versions/v3/entries/RX1.json");
    const whole = () =>
      Promise.all(
        [orderPath, versionPath, entryPath].map((path) =>
          readFile(path, "utf8"),
        ),
      );
    const kept = await whole();
    for (const [folder, change, changeFiles, message] of [
      [
        blocked,
        ["--title", "Changed here"],
        async () => {
          await rm(taken);
          await rm(entryPath);
          await writeFile(orderPath, kept[0].replace(/^RX1\n/m, ""));
        },
        /RX1 was deleted in the files and changed here: `keep saved` keeps it/,
      ],
      [
        dirname(entryPath),
        ["--group", ""],
        () => writeFile(versionPath, kept[1].replace('"open"', '"finished"')),
        /not the same version is open: `keep saved` goes on with v3, `keep files` with none/,
      ],
      // Each fits its side, and no save would take both.
      [
        blocked,
        ["--parent", "R10"],
        async () => {
          const other = join(blocked, "R10.json");
          const record = JSON.parse(await readFile(other, "utf8"));
          await writeFile(
            other,
            JSON.stringify({ ...record, parent: "plan:RX1" }, null, 2) + "\n",
          );
        },
        /\(RX1\) under .*\(R10\) was put here, .*\(R10\) under .*\(RX1\) in the files/,
      ],
    ]) {
      if (folder !== blocked)
        await writeFile(
          entryPath,
          kept[2].replace('"group":""', '"group":"late"'),
        );
      assert.equal((await pym(root, "plan", "status")).code, 0);
      await chmod(folder, 0o500);
      assert.equal((await pym(root, "plan", "add", "RX1", ...change)).code, 3);
      await chmod(folder, 0o700);
      await changeFiles();
      const asked = await pym(root, "plan", "status");
      assert.equal(asked.code, 3);
      assert.match(asked.stderr, message);
      const keep = await pym(root, "plan", "keep", "saved");
      assert.equal(keep.code, 0, keep.stderr);
      assert.deepEqual(await whole(), kept);
    }
    assert.match(await readFile(taken, "utf8"), /"Changed here"/);
    await pym(root, "plan", "add", "RX1", "--parent", "none");
    // A write that stopped between two files leaves the order with a record
    // that has none. The folder stays this store's own to finish, also where
    // the next write meets an edit before its first file: what was changed
    // twice is asked, and nobody has to mend the order.
    {
      const fs = createRequire(import.meta.url)("node:fs");
      const { renameSync, writeFileSync } = fs;
      const instead = (calls) => {
        Object.assign(fs, { renameSync, writeFileSync }, calls);
        syncBuiltinESMExports();
      };
      const retitle = (path, title) =>
        writeFileSync(
          path,
          fs
            .readFileSync(path, "utf8")
            .replace(/"title": .*/, `"title": "${title}",`),
        );
      for (const [item, isPutTogetherFirst] of [
        ["SW1", false],
        ["SW2", true],
      ])
        try {
          instead({
            renameSync: (from, to) => {
              if (dirname(to) === blocked)
                throw Object.assign(Error("stopped"), { code: "EIO" });
              renameSync(from, to);
            },
          });
          await assert.rejects(
            changePlanVersion({
              ...options,
              action: "plan",
              items: [
                { item, title: "New" },
                { item: "RX1", title: `With ${item}` },
              ],
            }),
            { code: "EIO" },
          );
          if (isPutTogetherFirst) retitle(join(blocked, "R10.json"), item);
          instead({
            writeFileSync: (path, ...rest) => {
              writeFileSync(path, ...rest);
              if (dirname(String(path)) !== blocked) return;
              instead({});
              retitle(taken, `Beside ${item}`);
            },
          });
          await loadDesignText(root).catch(() => {});
          assert.match(await readFile(taken, "utf8"), /"Beside SW/);
          const asked = await pym(root, "plan", "status");
          assert.match(asked.stderr, /Two versions of RX1:/);
          const settled = await pym(root, "plan", "keep", "saved", "RX1");
          assert.equal(settled.code, 0, settled.stderr);
          assert.match(
            await readFile(join(blocked, item + ".json"), "utf8"),
            /"New"/,
          );
        } finally {
          instead({});
        }
    }
    // Two new records with one ID: both are kept, and the one made here gets
    // the next one that nothing had before, with what leads to it. Never the
    // one in the files, though nothing leads to it: others have it by that ID,
    // and what they add to it later would go to the wrong record.
    {
      const twin = join(blocked, "TW8.json"),
        add = (...items) =>
          changePlanVersion({ ...options, action: "plan", items });
      await add({ item: "TW9", title: "Had this ID once" });
      await removePlanRecord({ root, source: "Test", item: "TW9" });
      await chmod(blocked, 0o500);
      await assert.rejects(
        add(
          { item: "TW8", title: "Made here" },
          { item: "RX1", parent: "TW8" },
        ),
        { code: "EACCES" },
      );
      await chmod(blocked, 0o700);
      await writeFile(
        twin,
        (await readFile(join(blocked, "R10.json"), "utf8"))
          .replace('"id": "R10"', '"id": "TW8"')
          .replace(/"title": .*/, '"title": "Made outside",'),
      );
      const named = await pym(root, "plan", "status");
      assert.match(
        named.stderr,
        /Two new records are called TW8: `keep both TW8` keeps both, the one saved here becomes TW10/,
      );
      const both = await pym(root, "plan", "keep", "both", "TW8");
      assert.equal(both.code, 0, both.stderr);
      const inFile = async (id) =>
        JSON.parse(await readFile(join(blocked, id + ".json"), "utf8"));
      assert.equal((await inFile("TW8")).title, "Made outside");
      // It is no renamed TW8, which it would be taken for later: only the
      // history says which ID it had.
      const { title, previousIds } = await inFile("TW10");
      assert.deepEqual([title, previousIds], ["Made here", undefined]);
      assert.match(
        (await pym(root, "plan", "item", "TW10")).stdout,
        /Put together with \.pymtheg\/design: the new TW8 is TW10/,
      );
      assert.equal((await inFile("RX1")).parent, "plan:TW10");
      await pym(root, "plan", "add", "RX1", "--parent", "none");
      // Three with long IDs: the step's name has room for some of them. Where
      // the end of a choice is refused, the plan is as it was before it, and
      // waits for the choice as before.
      const long = [1, 2, 3].map((n) => `TW-${"A-LONG-NAME-".repeat(3)}${n}0`);
      await chmod(blocked, 0o500);
      await assert.rejects(
        add(...long.map((item) => ({ item, title: "Mine " + item }))),
        { code: "EACCES" },
      );
      await chmod(blocked, 0o700);
      const theirs = await readFile(twin, "utf8");
      for (const id of long)
        await writeFile(
          join(blocked, id + ".json"),
          theirs.replace('"TW8"', JSON.stringify(id)),
        );
      composedHooks.beforeEnd = () => {
        throw Error("Refused for good.");
      };
      try {
        await assert.rejects(
          keepDesign(root, () => "both"),
          /could not be kept: Refused for good\. .*waits for a choice as before/,
        );
      } finally {
        composedHooks.beforeEnd = undefined;
      }
      assert.match(
        (await pym(root, "plan", "status")).stderr,
        /Two new records are called TW-A-LONG-NAME-/,
      );
      const three = await pym(root, "plan", "keep", "both");
      assert.equal(three.code, 0, three.stderr);
      for (const id of long) {
        assert.equal((await inFile(id)).title, "Made outside");
        const next = id.replace(/0$/, "1");
        assert.equal((await inFile(next)).title, "Mine " + id);
        assert.match(three.stdout, new RegExp(`${id} saved here is ${next}`));
        for (const item of [id, next])
          await removePlanRecord({ root, source: "Test", item });
      }
      // Renamed here and changed in the files: one record, with both.
      await chmod(blocked, 0o500);
      await assert.rejects(add({ item: "TW11", renameFrom: "TW10" }), {
        code: "EACCES",
      });
      await chmod(blocked, 0o700);
      const old = join(blocked, "TW10.json");
      await writeFile(
        old,
        (await readFile(old, "utf8")).replace("Made here", "Said better"),
      );
      const joined = await pym(root, "plan", "status");
      assert.equal(joined.code, 0, joined.stderr);
      const said = await inFile("TW11");
      assert.deepEqual(
        [said.title, said.previousIds],
        ["Said better", ["TW10"]],
      );
      await assert.rejects(readFile(old), { code: "ENOENT" });
      for (const item of ["TW8", "TW11"])
        await removePlanRecord({ root, source: "Test", item });
    }
    // Both finish v3 into v4, each its own way: one of the two whole, and the
    // other's title and note are kept beside it. A file in its author's own
    // form is left as it is.
    {
      const theirs = root + "-theirs",
        design = (at) => join(at, ".pymtheg/design"),
        ownForm = join(design(root), "plan/records/R10.json");
      await writeFile(
        ownForm,
        JSON.stringify(JSON.parse(await readFile(ownForm, "utf8")), null, 4),
      );
      const asWritten = await readFile(ownForm, "utf8");
      assert.equal((await pym(root, "plan", "status")).code, 0);
      const mine = root + "-mine";
      for (const copy of [mine, theirs])
        await cp(root, copy, { recursive: true });
      const finish = (at, rest, title) =>
        pym(
          at,
          ...["plan", "finish", "v4", "--rest", rest],
          ...["--title", title, "--note", `${title}, in full`],
        );
      const finished = await finish(theirs, "drop", "Their fourth");
      assert.equal(finished.code, 0, finished.stderr);
      const versions = join(design(mine), "versions");
      await chmod(versions, 0o500);
      assert.equal((await finish(mine, "carry", "My fourth")).code, 3);
      await chmod(versions, 0o700);
      await rm(design(mine), { recursive: true });
      await cp(design(theirs), design(mine), { recursive: true });
      assert.match(
        (await pym(mine, "plan", "status")).stderr,
        /each went on to v4 by itself: `keep saved` goes on with v4 as it was saved/,
      );
      const kept = await pym(mine, "plan", "keep", "saved");
      assert.equal(kept.code, 0, kept.stderr);
      assert.match(
        (await pym(mine, "plan", "keep", "left-out")).stdout,
        /in the files: Version v4, with the title "Their fourth", with the note "Their fourth, in full"/,
      );
      assert.equal(
        await readFile(join(design(mine), "plan/records/R10.json"), "utf8"),
        asWritten,
      );
      // What is said nowhere else is never dropped without a word.
      assert.throws(() => inWords("other/x.json", "{}"), /would be lost/);
      for (const copy of [mine, theirs]) await rm(copy, { recursive: true });
    }
    // Pymtheg's own lists take the entries of both: of a document, those of the
    // side its text is from.
    const headings = (...documents) =>
      JSON.stringify({
        documents: documents.map(([path, hash]) => ({ path, hash })),
      });
    assert.deepEqual(
      JSON.parse(
        mergeList(
          "documents/.pymtheg-heading-identities.json",
          {
            was: headings(["a", 0], ["b", 0], ["gone", 0]),
            saved: headings(["a", 1], ["b", 0], ["c", 1]),
            files: headings(["a", 2], ["b", 2], ["gone", 0]),
          },
          (path) => (path === "a" ? "saved" : undefined),
        ),
      ).documents.map(({ path, hash }) => path + hash),
      ["a1", "b2", "c1"],
    );
    const again = await fromDocument();
    const detail = (item) => planItemDetail({ ...options, item });
    assert.deepEqual(
      [
        again.created,
        again.updated,
        again.removed.map((r) => r.item),
        (await detail("R10")).kind,
        (await detail("Q1")).title,
      ],
      [[], ["R10"], ["D10"], "risk", "Where does the count start?"],
    );
    // A heading that keeps its anchor and changes its ID renames the record
    // it made; one that drops its ID leaves its record, reported as removed.
    await design(
      "# Design\n\n## R12 Keep data {#keep-data}\n\nSurvive a restart.\n\n## R13 Old rule {#old-rule}\n\nGone soon.\n",
    );
    await imported("--allow-broken-links");
    await fromDocument();
    // v3 finishes with R12 carried: v3 keeps R12 as it was finished.
    await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v4" },
      rest: "carry",
    });
    await design(
      "# Design\n\n## R14 Keep data {#keep-data}\n\nSurvive a restart.\n\n## Old rule {#old-rule}\n\nGone soon.\n",
    );
    await imported("--allow-broken-links");
    const changedIds = await fromDocument();
    const finishedRow = (
      await planVersionStatus({ ...options, version: "v3", limit: 1000 })
    ).version.items.find((i) => i.item === "R12");
    assert.deepEqual(
      [
        changedIds.renamed,
        changedIds.created,
        changedIds.removed.map((r) => r.item).filter((i) => i === "R13"),
        (await detail("R14")).title,
        finishedRow?.title,
        (await detail("R14")).versions.map((v) => [v.version, v.item ?? "R14"]),
      ],
      [
        [{ from: "R12", to: "R14" }],
        [],
        ["R13"],
        "Keep data",
        "Keep data",
        [
          ["v3", "R12"],
          ["v4", "R14"],
        ],
      ],
    );
    // A review gate accepts a target only on enough independent scores at
    // its threshold, of the design as frozen; a change accepts nothing.
    const review = (change) => changeReview({ ...options, change });
    const gateDefinition = {
      op: "define",
      id: "design",
      targets: ["Q1", "D1"],
      criteria: [{ id: "C1", title: "Complete", max: 5 }],
      threshold: 4,
      reviewers: 2,
      inputs: ["requirements.md"],
    };
    await review({ ...gateDefinition, expectedGateHash: null });
    const score = (target, reviewer, n, round = 1) =>
      review({
        op: "score",
        id: "design",
        target,
        reviewer,
        points: { C1: n },
        round,
      });
    await score("Q1", "bob", 5);
    await score("Q1", "carol", 4);
    await score("D1", "bob", 5);
    const gated = await score("D1", "carol", 1);
    const disputed = await reviewAnswer(
      options,
      { op: "status", gate: "design" },
      { offset: 0, limit: 10 },
    );
    assert.equal(disputed.revision, gated.checkpoint);
    const scoreDetail = await reviewAnswer(
      options,
      {
        op: "detail",
        revision: disputed.revision,
        path: disputed.gates[0].path,
        target: "D1",
        index: 1,
      },
      { offset: 0, limit: 10 },
    );
    assert.deepEqual(scoreDetail.points, { C1: 1 });
    // Change one record after a score reads the gate but before it saves.
    // Its documents and the other record's review have not changed.
    await withRequestScope(async () => {
      await reviewStatus(options);
      const held = Promise.withResolvers();
      const edit = withDesignLock(root, async () => {
        held.resolve();
        await designLockWaited(root, (w) => w.queued > 0);
        await changePlanVersion({
          ...options,
          action: "plan",
          items: [{ item: "Q1", acceptance: "Name the first value." }],
        });
      });
      await held.promise;
      await Promise.all([
        edit,
        assert.rejects(score("Q1", "dan", 5), { code: "conflict" }),
      ]);
    });
    const [edited] = (await reviewStatus({ ...options, gate: "design" })).gates;
    assert.deepEqual(
      [
        edited.inputCurrent,
        edited.changedTargets,
        edited.accepted,
        edited.items.map((i) => i.state),
      ],
      [true, 1, 0, ["stale", "disputed"]],
    );
    assert.equal(edited.items[0].totals.length, 2);
    await design("# Design\n\n## R14 Keep data {#keep-data}\n\nChanged.\n");
    await imported("--allow-broken-links");
    const [after] = (await reviewStatus({ ...options, gate: "design" })).gates;
    // Before a new round is frozen, the scored targets are stale, and the
    // counts say so as the total does.
    assert.deepEqual(
      [
        gated.accepted,
        gated.counts.disputed,
        after.inputCurrent,
        after.accepted,
        after.counts.accepted,
        after.counts.stale,
        after.items.map((i) => i.state),
      ],
      [1, 1, false, 0, 0, 2, ["stale", "stale"]],
    );
    await assert.rejects(
      review({
        op: "reconcile",
        id: "design",
        target: "D1",
        total: 4,
        by: "dana",
        reason: "Agreed",
      }),
      /Freeze a new round/,
    );
    // A score made in round 1 is refused once round 2 is frozen, and a
    // blank reviewer is no reviewer.
    const freeze = {
      op: "freeze",
      id: "design",
      expectedGateHash: disputed.gates[0].gateHash,
    };
    await review(freeze);
    await assert.rejects(review(freeze), { code: "conflict" });
    // An edit or removal begun before the freeze cannot discard the new round.
    await assert.rejects(
      reviewAnswer(
        options,
        {
          op: "remove",
          gate: "design",
          expectedGateHash: disputed.gates[0].gateHash,
        },
        { offset: 0, limit: 10 },
      ),
      { code: "conflict" },
    );
    await assert.rejects(
      review({
        ...gateDefinition,
        expectedGateHash: disputed.gates[0].gateHash,
      }),
      { code: "conflict" },
    );
    const refused = (change) =>
      change.then(
        () => "saved",
        (e) => e.code,
      );
    assert.deepEqual(
      [
        await refused(score("Q1", "bob", 5)),
        await refused(score("Q1", "   ", 5, 2)),
      ],
      ["conflict", "invalid-input"],
    );
    // One reviewer however spelled; a record rename renames the gate's
    // target, and a record the plan no longer holds is not scored.
    await review({
      op: "define",
      id: "ids",
      targets: ["R14"],
      criteria: [{ id: "C1", title: "Complete", max: 5 }],
      threshold: 4,
      reviewers: 2,
      inputs: ["requirements.md"],
    });
    const scoreIds = (target, reviewer, round = 1) =>
      review({
        op: "score",
        id: "ids",
        target,
        reviewer,
        points: { C1: 5 },
        round,
      });
    await scoreIds("R14", "Bob");
    const casing = await scoreIds("R14", " bob");
    await design("# Design\n\n## R15 Keep data {#keep-data}\n\nChanged.\n");
    await imported("--allow-broken-links");
    await fromDocument();
    const [renamedGate] = (await reviewStatus({ ...options, gate: "ids" }))
      .gates;
    const gone = await scoreIds("R14", "dan").then(
      () => "scored",
      (e) => e.code,
    );
    assert.deepEqual(
      [
        casing.items[0].state,
        casing.items[0].totals.map((t) => t.reviewer),
        renamedGate.items.map((i) => [i.target, i.totals.length]),
        gone,
      ],
      ["pending", ["Bob"], [["R15", 1]], "item-not-found"],
    );
    // Two reviewers scoring at once both land: neither is refused because
    // the other saved the gate first.
    await review({ op: "freeze", id: "ids" });
    const both = await Promise.all([
      scoreIds("R15", "eve", 2),
      scoreIds("R15", "fay", 2),
    ]);
    const [scored] = (await reviewStatus({ ...options, gate: "ids" })).gates;
    assert.deepEqual(
      [both.length, scored.items[0].totals.map((t) => t.reviewer).sort()],
      [2, ["eve", "fay"]],
    );
    // Removed over MCP: the other gate stays; a second removal is refused.
    const removed = await reviewAnswer(
      options,
      { op: "remove", gate: "ids", expectedGateHash: scored.gateHash },
      { offset: 0, limit: 10 },
    );
    assert.equal(removed.removed, "ids");
    assert.deepEqual(
      (await reviewStatus(options)).gates.map((g) => g.id),
      ["design"],
    );
    await assert.rejects(
      reviewAnswer(
        options,
        { op: "remove", gate: "ids" },
        { offset: 0, limit: 10 },
      ),
      /No review gate ids/,
    );
    // A record of another plan document is a target, its owner no
    // reviewer of it; renamed through Studio's planning form, its gate
    // follows it in the same checkpoint.
    const app = studio.createStudioService(root);
    try {
      const head = () => architectureHead(app.architecture);
      await edits.editArchitectureDocument(
        app.architecture,
        await head(),
        "additional-plan.json",
        JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [{ ...newPlanItem("R3"), title: "Extra", owner: "dana" }],
        }),
        "Add R3",
        new AbortController().signal,
      );
      await review({
        op: "define",
        id: "extra",
        targets: ["R3"],
        criteria: [{ id: "C1", title: "Complete", max: 5 }],
        threshold: 4,
        reviewers: 1,
        inputs: ["requirements.md"],
      });
      await assert.rejects(
        review({
          op: "score",
          id: "extra",
          target: "R3",
          reviewer: "Dana",
          points: { C1: 5 },
          round: 1,
        }),
        /owns R3/,
      );
      // A rename and lifecycle status change leave the approved content alone.
      await review({
        op: "score",
        id: "extra",
        target: "R3",
        reviewer: "Bob",
        points: { C1: 5 },
        round: 1,
      });
      const r3 = await queries.architectureRecord(
        app.architecture,
        await head(),
        "plan:R3",
      );
      await studio.savePlanItem(
        app,
        await head(),
        { ...r3.data, id: "R4", status: "implemented" },
        "Rename R3",
        new AbortController().signal,
        { document: "additional-plan.json", originalId: "R3" },
      );
      const [extra] = (await reviewStatus({ ...options, gate: "extra" })).gates;
      assert.deepEqual(
        extra.items.map((i) => [i.target, i.state]),
        [["R4", "accepted"]],
      );
    } finally {
      await studio.close(app);
    }
    // A private source's document is never a gate input, so its name stays
    // out of the design folder and of a history export.
    const notes = await mkdtemp(join(tmpdir(), "pym-private-notes-"));
    try {
      await writeFile(join(notes, "secret-intent-notes.md"), "# Notes\n");
      const kept = await pym(
        root,
        "import-architecture",
        notes,
        "--into",
        ".",
        "--source-name",
        "Design notes",
        "--private",
        "--format",
        "json",
      );
      assert.equal(kept.code, 0, kept.stdout + kept.stderr);
      await assert.rejects(
        review({
          op: "define",
          id: "private",
          targets: ["R4"],
          criteria: [{ id: "C1", title: "Complete", max: 5 }],
          threshold: 4,
          reviewers: 1,
          inputs: ["secret-intent-notes.md"],
        }),
        /private source/,
      );
      // A gate on a shared document whose source then turns private keeps
      // the document locally; the shared gate and an export name it by a
      // fixed label only.
      const flip = join(notes, "flip");
      await mkdir(flip);
      await writeFile(join(flip, "handoff-notes.md"), "# Handoff\n");
      await writeFile(
        join(flip, "extra.json"),
        JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [{ ...newPlanItem("Handoff"), title: "Handoff" }],
        }),
      );
      const into = (...flags) =>
        pym(root, "import-architecture", flip, "--into", ".", ...flags);
      const added = await into("--name", "flip");
      assert.equal(added.code, 0, added.stdout + added.stderr);
      await review({
        op: "define",
        id: "flip",
        targets: ["R4", "Handoff"],
        criteria: [{ id: "C1", title: "Complete", max: 5 }],
        threshold: 4,
        reviewers: 1,
        inputs: ["handoff-notes.md"],
      });
      await review({
        op: "score",
        id: "flip",
        target: "Handoff",
        reviewer: "Bob",
        points: { C1: 5 },
        round: 1,
      });
      await writeFile(join(flip, "handoff-notes.md"), "# Handoff\n\nMore.\n");
      assert.equal((await into("--private")).code, 0);
      await review({ op: "freeze", id: "flip" });
      const [flipped] = (await reviewStatus({ ...options, gate: "flip" }))
        .gates;
      assert.deepEqual(
        [
          flipped.inputs,
          flipped.round,
          flipped.inputCurrent,
          flipped.items[1].state,
        ],
        [["handoff-notes.md"], 2, true, "missing"],
      );
      // Kept verification runs go with the history: one that read a private
      // source's file stays here, the other is read by its ID in a fresh
      // checkout, its paths there.
      const runs = runHistory(root);
      for (const [id, file] of [
        ["shared-run", join(root, "main.pym")],
        ["private-run", join(notes, "secret.pym")],
      ])
        saveRun(runs, {
          id,
          file,
          kind: "check",
          report: { snapshot: { files: [{ file }] } },
          ir: null,
          overlays: [],
          records: ["plan:R4"],
        });
      closeHistory(runs);
      const archive = join(notes, "history.json");
      assert.equal((await pym(root, "history", "export", archive)).code, 0);
      const fresh = join(notes, "fresh");
      await mkdir(fresh);
      assert.equal((await pym(fresh, "history", "import", archive)).code, 0);
      const exported = await readFile(archive, "utf8");
      const arrived = runHistory(fresh);
      try {
        assert.deepEqual(
          [
            JSON.parse(exported).verification.runs.map((r) => r.id),
            exported.includes(root),
            loadRun(arrived, "shared-run")?.file,
            loadRun(arrived, "shared-run")?.records,
          ],
          [["shared-run"], false, join(fresh, "main.pym"), ["plan:R4"]],
        );
      } finally {
        closeHistory(arrived);
      }
      // Studio's export, and its preview and commit, carry them the same way.
      const viaStudio = join(notes, "fresh-studio");
      await mkdir(viaStudio);
      // An initialised checkout keeps its runs (Studio does not initialise).
      assert.equal(
        (await pym(viaStudio, "init", ".", "--format", "json")).code,
        0,
      );
      const over = async (at, ...requests) => {
        const app = await startStudio({ path: at });
        try {
          const bodies = [];
          for (const [path, data] of requests) {
            const response = await fetch(new URL("/api/" + path, app.url), {
              method: data === undefined ? "GET" : "POST",
              headers: {
                Authorization: "Bearer " + app.token,
                ...(data === undefined
                  ? {}
                  : { "Content-Type": "application/json" }),
              },
              ...(data === undefined
                ? {}
                : {
                    body: JSON.stringify(
                      typeof data === "function" ? data(bodies) : data,
                    ),
                  }),
            });
            const body = await response.json();
            assert.equal(response.status, 200, JSON.stringify(body));
            bodies.push(body);
          }
          return bodies;
        } finally {
          await app.close();
        }
      };
      const [fromStudio] = await over(root, ["architecture/history"]);
      await over(
        viaStudio,
        ["architecture/history-preview", JSON.parse(exported)],
        [
          "architecture/history-commit",
          ([preview]) => ({ token: preview.token }),
        ],
      );
      const studioRuns = runHistory(viaStudio);
      try {
        assert.deepEqual(
          [
            fromStudio.verification.runs.map((r) => r.id),
            JSON.stringify(fromStudio).includes(root),
            loadRun(studioRuns, "shared-run")?.file,
          ],
          [["shared-run"], false, join(viaStudio, "main.pym")],
        );
      } finally {
        closeHistory(studioRuns);
      }
      // The always-private document is in no revision of the export (the
      // flipped one was shared in earlier revisions, as their history).
      assert.ok(
        !(await readFile(archive, "utf8")).includes("secret-intent-notes"),
      );
      const shared = join(root, ".pymtheg/design");
      for (const entry of await readdir(shared, {
        recursive: true,
        withFileTypes: true,
      }))
        if (entry.isFile()) {
          const text = await readFile(
            join(entry.parentPath, entry.name),
            "utf8",
          );
          assert.ok(!text.includes("secret-intent-notes"), entry.name);
          assert.ok(!text.includes("handoff-notes"), entry.name);
        }
      // Planning a private document's headings is the user's own act: it is
      // done, and the reply warns that the records are shared and carry its
      // text.
      const intent = join(notes, "intent");
      await mkdir(intent);
      await writeFile(
        join(intent, "private-plan.md"),
        "# Plan\n\n## RP1 Private plan\n\nKept here.\n",
      );
      assert.equal(
        (
          await pym(
            root,
            "import-architecture",
            intent,
            "--into",
            ".",
            "--private",
            "--name",
            "intent",
          )
        ).code,
        0,
      );
      const planned = await pym(
        root,
        "plan",
        "add",
        "--from-document",
        "private-plan.md",
      );
      assert.equal(planned.code, 0, planned.stdout + planned.stderr);
      assert.match(
        planned.stdout,
        /Warning: private-plan\.md is a document of a private source.*\(RP1\) are shared/,
      );
      // Studio plans a document's headings through the same call: on two
      // copies of the project, its report and record are the CLI's, the
      // private document's warning included.
      await writeFile(
        join(intent, "private-steps.md"),
        "# Steps\n\n## RP2 Private step\n\nAlso kept here.\n",
      );
      assert.equal(
        (
          await pym(
            root,
            "import-architecture",
            intent,
            "--into",
            ".",
            "--private",
            "--name",
            "intent",
          )
        ).code,
        0,
      );
      const twin = join(notes, "twin");
      await cp(root, twin, { recursive: true });
      const [viaPlanning] = await over(root, [
        "plan-versions",
        { action: "plan", fromDocument: "private-steps.md" },
      ]);
      const viaCli = await pym(
        twin,
        "plan",
        "add",
        "--from-document",
        "private-steps.md",
        "--json",
      );
      assert.equal(viaCli.code, 0, viaCli.stdout + viaCli.stderr);
      const recordFile = (at) =>
        readFile(join(at, ".pymtheg/design/plan/records/RP2.json"), "utf8");
      assert.deepEqual(
        [viaPlanning.fromDocument, await recordFile(root)],
        [JSON.parse(viaCli.stdout).fromDocument, await recordFile(twin)],
      );
      assert.match(viaPlanning.fromDocument.privateText, /\(RP2\) are shared/);
      // Planned from the revision a page shows it at, a document changed
      // since is refused (409) and nothing is planned, as an edit begun from
      // that revision would be; from the current one it is planned.
      await writeFile(
        join(intent, "private-steps.md"),
        "# Steps\n\n## RP2 Private step\n\nAlso kept here.\n\n## RP3 Another step\n\nNow different.\n",
      );
      assert.equal(
        (
          await pym(
            root,
            "import-architecture",
            intent,
            "--into",
            ".",
            "--private",
            "--name",
            "intent",
          )
        ).code,
        0,
      );
      const stale = await startStudio({ path: root });
      try {
        const planFrom = (revision) =>
          fetch(new URL("/api/plan-versions", stale.url), {
            method: "POST",
            headers: {
              Authorization: "Bearer " + stale.token,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              action: "plan",
              fromDocument: "private-steps.md",
              fromDocumentRevision: revision,
            }),
          });
        const refused = await planFrom(viaPlanning.revision);
        assert.equal(refused.status, 409);
        assert.match((await refused.json()).error, /changed since revision/);
        assert.equal(
          existsSync(join(root, ".pymtheg/design/plan/records/RP3.json")),
          false,
        );
        const head = (
          await (
            await fetch(new URL("/api/plan-versions", stale.url), {
              headers: { Authorization: "Bearer " + stale.token },
            })
          ).json()
        ).revision;
        assert.notEqual(head, viaPlanning.revision);
        const now = await planFrom(head);
        assert.equal(now.status, 200);
        assert.ok(
          existsSync(join(root, ".pymtheg/design/plan/records/RP3.json")),
        );
      } finally {
        await stale.close();
      }
    } finally {
      await rm(notes, { recursive: true, force: true });
    }
    // A record an imported plan document defines is planned by its ID and
    // read where it is, its document named; editing it here, or creating a
    // record with its ID, is refused; an ID two documents define is refused.
    const source = await mkdtemp(join(tmpdir(), "pym-imported-plan-"));
    try {
      const record = (id, title) => ({
        id,
        title,
        kind: "requirement",
        owner: "team",
        status: "proposed",
        detail: "",
        acceptance: "",
        evidence: "",
        evidenceRevision: "",
        links: [],
      });
      const part = (id, parent, status) => ({
        ...record(id, id),
        kind: "decision",
        status,
        parent,
      });
      for (const [folder, items] of [
        ["design", [record("IX", "Imported"), record("IZ", "Twice")]],
        ["other", [record("IZ", "Twice")]],
        // Documents whose names sort one way in UTF-16 and the other in
        // UTF-8 bytes; and a record whose own ID starts with `plan:`.
        [
          "\u{1F600}",
          [
            record("IP", "Parts"),
            part("IP1", "plan:IP", "superseded"),
            record("plan:Q", "Prefixed"),
          ],
        ],
        [
          "\uFF5E",
          [
            part("IP2", "plan:IP", "accepted"),
            part("QP", "plan:plan:Q", "accepted"),
          ],
        ],
      ]) {
        await mkdir(join(source, folder));
        await writeFile(
          join(source, folder, "plan.json"),
          JSON.stringify({ schema: "pymtheg.plan/v1", items }),
        );
      }
      const imported = await pym(
        root,
        "import-architecture",
        source,
        "--into",
        root,
        "--name",
        "Imported plan",
      );
      assert.equal(imported.code, 0, imported.stdout);
      const planned = await changePlanVersion({
        ...options,
        action: "plan",
        items: [
          { item: "IX" },
          { item: "IP" },
          {
            item: "IN",
            title: "Local",
            connections: [{ kind: "depends-on", to: "IX" }],
          },
        ],
      });
      assert.deepEqual(
        planned.version.items
          .filter((i) => ["IX", "IN"].includes(i.item))
          .map((i) => [i.item, i.title, i.document ?? null]),
        [
          ["IX", "Imported", "design/plan.json"],
          ["IN", "Local", null],
        ],
      );
      // IP is made of a dropped part and an accepted one, whichever its
      // parts are read in; `plan:Q`'s first part is its part.
      const reading = await openArchitectureStore(root, { readOnly: true });
      try {
        const records = planRecordsReader(
          reading.db,
          () => {
            throw Error("The rows are current");
          },
          storeNativePlan(reading, storeActiveRevisionId(reading)),
        );
        const near = records.near(["plan:plan:Q", "IP"]);
        assert.deepEqual(
          [
            (await planVersionStatus(options)).version.items.find(
              (i) => i.item === "IP",
            ).state,
            near.firstPartOf("plan:plan:Q"),
            near.partsOf("plan:plan:Q"),
          ],
          ["accepted", "QP", ["QP"]],
        );
      } finally {
        closeArchitectureStore(reading);
      }
      for (const item of [
        { item: "IX", note: "Changed here" },
        { item: "IX", title: "Shadow" },
      ])
        await assert.rejects(
          changePlanVersion({ ...options, action: "plan", items: [item] }),
          /IX is defined in design\/plan\.json, an imported plan document; nothing was saved/,
        );
      await assert.rejects(
        changePlanVersion({
          ...options,
          action: "plan",
          items: [{ item: "IZ" }],
        }),
        /IZ is defined in 2 imported plan documents \(design\/plan\.json, other\/plan\.json\)/,
      );
      // A finished version keeps an imported record as it was then, after
      // the upstream retitles it and the import is refreshed.
      const finished = planned.version.id;
      await changePlanVersion({
        ...options,
        action: "finish",
        next: { id: finished + "-next" },
        rest: "carry",
      });
      await writeFile(
        join(source, "design", "plan.json"),
        JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [record("IX", "Retitled upstream"), record("IZ", "Twice")],
        }),
      );
      const refreshed = await pym(
        root,
        "import-architecture",
        source,
        "--into",
        root,
        "--name",
        "Imported plan",
      );
      assert.equal(refreshed.code, 0, refreshed.stdout);
      const kept = (
        await planVersionStatus({ ...options, version: finished })
      ).version.items.find((i) => i.item === "IX");
      assert.deepEqual(
        [kept.title, kept.kind, kept.document],
        ["Imported", "requirement", "design/plan.json"],
      );
      assert.equal(
        (await planItemDetail({ ...options, item: "IX", version: finished }))
          .title,
        "Imported",
      );
      assert.equal(
        (await planVersionStatus(options)).version.items.find(
          (i) => i.item === "IX",
        ).title,
        "Retitled upstream",
      );
    } finally {
      await rm(source, { recursive: true, force: true });
    }
    // Records that satisfy each other are read to the cycle's fixed point:
    // MA is built through MF's code, so MB, which MA satisfies, is too.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "MA", title: "MA" },
        {
          item: "MF",
          title: "MF",
          kind: "function",
          connections: [{ kind: "satisfies", to: "MA" }],
        },
        {
          item: "MB",
          title: "MB",
          connections: [{ kind: "satisfies", to: "MA" }],
        },
      ],
    });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "MA", connections: [{ kind: "satisfies", to: "MB" }] }],
    });
    await createCodeLink({ ...options, record: "MF", selector: "start" });
    const cycle = await states();
    assert.deepEqual(
      [cycle.MA, cycle.MF, cycle.MB],
      ["built", "built", "built"],
    );
    // A long cycle is judged once per record: R0 to R29, each satisfying
    // the one or two before it and R0 satisfying R29, with code on R15
    // only. Every record is built through it, from one read of each entry.
    const satisfied = (i) => [i + 1, i + 2].filter((j) => j < 30);
    let reads = 0;
    const long = progressContext(
      {
        record: () => ({ kind: "requirement", status: "draft" }),
        satisfiersOf: (id) =>
          [...satisfied(+id.slice(1)), ...(id === "R29" ? [0] : [])].map(
            (j) => `R${j}`,
          ),
        partsOf: () => [],
      },
      (id) =>
        id === "R15" ? [{ id: "l", state: "ok", fingerprint: "f" }] : [],
      () => (reads++, undefined),
    );
    assert.deepEqual(
      [long.state("R0"), reads, long.state("R29"), long.state("R0"), reads],
      ["built", 30, "built", "built", 31],
    );
    // A version finished before `accepted` existed stored a settled decision
    // as built. Read in that version it is the decision it was there, in
    // its status rows and its detail alike, after it became a requirement.
    const { DatabaseSync } = await import("node:sqlite");
    const planning = new DatabaseSync(
      join(root, ".pymtheg/shared/architecture.sqlite"),
    );
    planning
      .prepare(
        "UPDATE plan_version_entries SET state = 'built' WHERE version = 'v1' AND item = 'D1'",
      )
      .run();
    planning.close();
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "D1", kind: "requirement" }],
    });
    assert.deepEqual(
      [
        (
          await planVersionStatus({ ...options, version: "v1" })
        ).version.items.find((i) => i.item === "D1").state,
        (
          await planItemDetail({ ...options, item: "D1", version: "v1" })
        ).versions.find((v) => v.version === "v1").state,
      ],
      ["accepted", "accepted"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("planning records are rows that follow the active revision, filled for an older store on its next write", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "M1", title: "Pricing", kind: "module" },
        {
          item: "F1",
          title: "Total",
          kind: "function",
          parent: "M1",
          location: { path: "src/pricing/total.ts" },
          connections: [{ kind: "depends-on", to: "M1" }],
        },
      ],
    });
    // What plan-version reads answer; the same from rows and from the plan
    // document (the fallback while rows are behind).
    const answers = async () => ({
      titles: await driftTitles(root, [{ from: "plan:F1", to: "plan:M1" }]),
      title: (await planItemDetail({ ...options, item: "F1" })).title,
      into: (await planItemDetail({ ...options, item: "M1" })).connections,
      parts: (await plannedParts({ ...options, item: "M1" })).items.map(
        (i) => i.id,
      ),
      atFolder: (
        await plannedAtPath({ ...options, path: "src/pricing" })
      ).items.map((i) => [i.item, i.state, i.inVersion]),
      codeAtCounts: (await planItemsWithCodeAt({ ...options, path: "ts" }))
        .counts,
      connections: (await planVersionConnections(options)).items,
      codeAt: (await planItemsWithCodeAt({ ...options, path: "ts" })).items.map(
        (i) => [i.item, i.state],
      ),
      partsInVersion: (
        await plannedPartsInVersion({ ...options, item: "M1" })
      ).items.map((i) => [i.item, i.state, i.inVersion]),
      atFolderBuilt: (await plannedAtPath({ ...options, path: "src/pricing" }))
        .counts.built,
      exact: [
        (await plannedAtPath({ ...options, path: "src/pricing", exact: true }))
          .total,
        (
          await plannedAtPath({
            ...options,
            path: "src/pricing/total.ts",
            exact: true,
          })
        ).total,
      ],
      batchedPaths: Object.entries(
        (await plannedAtPaths({ ...options, paths: ["src/pricing", "src"] }))
          .byPath,
      ).map(([path, answer]) => [path, answer.total, answer.counts.built]),
      batchedCode: Object.entries(
        (await planItemsWithCodeAtPaths({ ...options, paths: ["ts", "rs"] }))
          .byPath,
      ).map(([path, answer]) => [path, answer.total]),
      unplacedParts: (await plannedUnplaced(options)).items.map((i) => [
        i.item,
        i.parts,
      ]),
    });
    const read = async (use) => {
      const store = await openArchitectureStore(root, { readOnly: true });
      try {
        return use(store.db);
      } finally {
        closeArchitectureStore(store);
      }
    };
    const view = (db) => ({
      fresh: planRowsFresh(db),
      f1: planRecord(db, "F1")?.title,
      modules: planRecordsPage(db, {
        kind: "module",
        offset: 0,
        limit: 10,
      }).items.map((i) => i.id),
      into: connectionsInto(db, "plan:M1", 0, 10).items,
    });
    const expected = {
      fresh: true,
      f1: "Total",
      modules: ["M1"],
      into: [{ source: "plan:F1", kind: "depends-on" }],
    };
    assert.deepEqual(await read(view), expected);
    await createCodeLink({ ...options, record: "F1", selector: "start" });
    const fromRows = await answers();
    assert.deepEqual(fromRows, {
      titles: { "plan:M1": "Pricing", "plan:F1": "Total" },
      title: "Total",
      into: [
        { direction: "in", kind: "depends-on", target: "plan:F1" },
        { direction: "in", kind: "part-of", target: "plan:F1" },
      ],
      parts: ["F1"],
      atFolder: [["F1", "built", true]],
      codeAtCounts: {
        total: 1,
        planned: 0,
        built: 1,
        accepted: 0,
        unverified: 0,
        dropped: 0,
        carried: 0,
        disabled: 0,
      },
      connections: [
        { from: "F1", to: "M1", kind: "depends-on" },
        { from: "F1", to: "M1", kind: "part-of" },
      ],
      codeAt: [["F1", "built"]],
      partsInVersion: [["F1", "built", true]],
      atFolderBuilt: 1,
      exact: [0, 1],
      batchedPaths: [
        ["src/pricing", 1, 1],
        ["src", 1, 1],
      ],
      batchedCode: [
        ["ts", 1],
        ["rs", 0],
      ],
      unplacedParts: [["M1", 1]],
    });
    // A later checkpoint moves the rows with it.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "F1", title: "Grand total" }],
    });
    assert.equal(
      await read((db) => planRecord(db, "F1")?.title),
      "Grand total",
    );
    // A store from before rows existed: none until its next writable open;
    // meanwhile reads answer the same from the plan document.
    const beforeDrop = await answers();
    const store = await openArchitectureStore(root, { writer });
    store.db.exec("DROP TABLE plan_records; DROP TABLE plan_record_links");
    closeArchitectureStore(store);
    assert.equal(await read(planRowsFresh), false);
    assert.deepEqual(await answers(), beforeDrop);
    closeArchitectureStore(await openArchitectureStore(root, { writer }));
    assert.deepEqual(await read(view), { ...expected, f1: "Grand total" });
    // JSON under architecture/plan/ beside plan.json is not the native plan:
    // a record there keeps its document, and a finished version keeps
    // plan.json's records.
    const beside = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(beside);
      await saveStoreCheckpoint(beside, "Beside the plan", "test", [
        ...storeDocumentPaths(beside, head).map((path) =>
          readStoreDocument(beside, head, path),
        ),
        {
          path: "architecture/plan/00001.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [{ ...newPlanItem("X9"), title: "Beside" }],
          }),
        },
      ]);
    } finally {
      closeArchitectureStore(beside);
    }
    assert.deepEqual(
      await driftTitles(root, [{ from: "plan:F1", to: "plan:X9" }]),
      { "plan:F1": "Grand total" },
    );
    const besideRows = await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "X9" }],
    });
    assert.equal(
      besideRows.version.items.find((i) => i.item === "X9").document,
      "architecture/plan/00001.json",
    );
    await changePlanVersion({
      ...options,
      action: "finish",
      next: { id: "v2" },
      rest: "carry",
    });
    assert.equal(
      (await planItemDetail({ ...options, item: "F1", version: "v1" })).title,
      "Grand total",
    );
    const without = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(without);
      await saveStoreCheckpoint(
        without,
        "Without the extra JSON",
        "test",
        storeDocumentPaths(without, head)
          .filter((path) => path !== "architecture/plan/00001.json")
          .map((path) => readStoreDocument(without, head, path)),
      );
    } finally {
      closeArchitectureStore(without);
    }
    // The same plan kept as page documents (architecture/plan/00001.json,
    // …) reads as the same plan, from the rows and from its documents; a
    // write to it is refused, never made beside its pages.
    const single = await answers();
    const paged = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(paged);
      const documents = storeDocumentPaths(paged, head).map((path) =>
        readStoreDocument(paged, head, path),
      );
      const plan = JSON.parse(
        documents.find((d) => d.path === "architecture/plan.json").text,
      );
      await saveStoreCheckpoint(paged, "Plan in pages", "test", [
        ...documents.filter((d) => !d.path.startsWith("architecture/plan")),
        ...[plan.items.slice(0, 1), plan.items.slice(1)].map((items, i) => ({
          path: `architecture/plan/0000${i + 1}.json`,
          text: JSON.stringify({ ...plan, items }),
        })),
      ]);
    } finally {
      closeArchitectureStore(paged);
    }
    assert.deepEqual(await answers(), single);
    const rowless = await openArchitectureStore(root, { writer });
    rowless.db.exec("DROP TABLE plan_records; DROP TABLE plan_record_links");
    closeArchitectureStore(rowless);
    assert.deepEqual(await answers(), single);
    // A change writes only the page that holds the record.
    const pageHashes = async () => {
      const s = await openArchitectureStore(root, { readOnly: true });
      try {
        return new Map(
          readStoreIndex(s)
            .documents.filter((d) => d.path.startsWith("architecture/plan"))
            .map((d) => [d.path, d.hash]),
        );
      } finally {
        closeArchitectureStore(s);
      }
    };
    const beforeEdit = await pageHashes();
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "F1", title: "Paged" }],
    });
    const afterEdit = await pageHashes();
    assert.deepEqual(
      [...afterEdit.keys()],
      ["architecture/plan/00001.json", "architecture/plan/00002.json"],
    );
    assert.equal(
      afterEdit.get("architecture/plan/00001.json"),
      beforeEdit.get("architecture/plan/00001.json"),
    );
    assert.notEqual(
      afterEdit.get("architecture/plan/00002.json"),
      beforeEdit.get("architecture/plan/00002.json"),
    );
    assert.equal(
      (await planItemDetail({ ...options, item: "F1" })).title,
      "Paged",
    );
    // An edit from the code graph goes back to the same page.
    const graphStudio = studio.createStudioService(root);
    try {
      await editPlanned(
        graphStudio,
        { item: "F1", note: "From the graph" },
        new AbortController().signal,
      );
    } finally {
      await studio.close(graphStudio);
    }
    assert.equal(
      (await planItemDetail({ ...options, item: "F1" })).note,
      "From the graph",
    );
    // Native pages are authored work, and an import does not replace them.
    const pageDocuments = [1, 2].map((n) => ({
      path: `architecture/plan/0000${n}.json`,
      text: JSON.stringify({ schema: "pymtheg.plan/v1", items: [] }),
    }));
    const withRegistry = [
      ...pageDocuments,
      registryDocument({
        schema: "pymtheg.sources/v1",
        sources: [],
        nativeDocuments: [],
        divergedDocuments: [],
      }),
    ];
    // Studio's Work passes the index and only the registry document.
    assert.ok(
      authoredDocuments(
        { documents: withRegistry },
        withRegistry.slice(-1),
        {},
      ).has("architecture/plan/00002.json"),
    );
    // Neither a page nor an incoming plan.json replaces the paged plan.
    for (const path of [
      "architecture/plan/00001.json",
      "architecture/plan.json",
    ]) {
      const merged = mergeArchitectureImport(
        withRegistry,
        [{ path, text: "{}" }],
        { id: "folder:incoming", label: "incoming", kind: "folder" },
        "add",
        { collectConflicts: true },
      );
      assert.deepEqual(
        merged.conflicts.map((c) => [c.path, c.choices]),
        [[path, ["keep-local", "keep-both"]]],
      );
    }
    // A record alone on a page: removing it removes that page and writes no
    // other (page 1 keeps its compact text). A change read before that
    // removal is a lost race, never bringing the page back.
    const alone = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(alone);
      await saveStoreCheckpoint(alone, "A record alone", "test", [
        ...storeDocumentPaths(alone, head).map((path) =>
          readStoreDocument(alone, head, path),
        ),
        {
          path: "architecture/plan/00003.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [{ ...newPlanItem("Z1"), title: "Alone" }],
          }),
        },
      ]);
    } finally {
      closeArchitectureStore(alone);
    }
    const stale = await requirePlanSnapshot(options);
    const beforeRemove = await pageHashes();
    await removePlanRecord({ ...options, item: "Z1" });
    assert.deepEqual(
      [...(await pageHashes())],
      [...beforeRemove].filter(([path]) => !path.endsWith("00003.json")),
    );
    const onPage1 = stale.snapshot.layout[0].ids[0];
    await assert.rejects(
      saveRecords(
        options,
        stale.root,
        stale.snapshot,
        stale.snapshot.plan.items.map((i) =>
          i.id === "Z1" || i.id === onPage1 ? { ...i, title: "Stale" } : i,
        ),
        "Stale",
        () => {},
      ),
      (error) => staleConflict(error),
    );
    // The last record removed: its page goes with it.
    const last = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(last);
      await saveStoreCheckpoint(last, "One record left", "test", [
        ...storeDocumentPaths(last, head)
          .filter((path) => !path.startsWith("architecture/plan"))
          .map((path) => readStoreDocument(last, head, path)),
        {
          path: "architecture/plan/00001.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [{ ...newPlanItem("Q1"), title: "Last" }],
          }),
        },
      ]);
    } finally {
      closeArchitectureStore(last);
    }
    await removePlanRecord({ ...options, item: "Q1" });
    assert.deepEqual([...(await pageHashes()).keys()], []);
    // A plan repeating an ID: renaming the first definition leaves the
    // other under the ID, in the same change.
    const twice = await openArchitectureStore(root, { writer });
    try {
      const head = storeActiveRevisionId(twice);
      await saveStoreCheckpoint(twice, "Repeated ID", "test", [
        ...storeDocumentPaths(twice, head).map((path) =>
          readStoreDocument(twice, head, path),
        ),
        {
          path: "architecture/plan.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: ["First", "Second"].map((title) => ({
              ...newPlanItem("D1"),
              title,
            })),
          }),
        },
      ]);
    } finally {
      closeArchitectureStore(twice);
    }
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item: "D2", renameFrom: "D1" },
        { item: "D1", note: "Kept" },
      ],
    });
    assert.deepEqual(
      [
        (await planItemDetail({ ...options, item: "D2" })).title,
        (await planItemDetail({ ...options, item: "D1" })).note,
      ],
      ["First", "Kept"],
    );
    // A load of the folder edited outside saves as an edit does while the
    // store holds its head's index records and rows (keepStoreCheckpoint):
    // it records and stores what a whole save of the same folder does. The
    // twin, a copy of the project (the same record IDs), holds no record
    // mark before each load, so its loads save whole.
    const twin = root + "-whole";
    try {
      const { DatabaseSync } = await import("node:sqlite");
      await cp(root, twin, { recursive: true });
      const storeOf = (dir, readOnly = true) =>
        new DatabaseSync(
          join(dir, ".pymtheg/shared/architecture.sqlite"),
          readOnly ? { readOnly } : {},
        );
      // What a store holds and has recorded, its record IDs named by key
      // (a checkpoint's key is its random ID: named by its kind alone).
      const held = (dir) => {
        const db = storeOf(dir);
        try {
          const named = new Map(
            db
              .prepare(
                "SELECT id, kind, key FROM shared_record_lineage UNION ALL SELECT id, kind, key FROM shared_record_ids",
              )
              .all()
              .map((r) => [
                r.id,
                r.kind === "checkpoint" ? r.kind : `${r.kind}:${r.key}`,
              ]),
          );
          const head = db
            .prepare("SELECT value FROM meta WHERE key = 'active'")
            .get().value;
          return {
            records: db
              .prepare(
                "SELECT kind, key, hash FROM shared_record_ids ORDER BY kind, key",
              )
              .all()
              .map((r) => [
                r.kind,
                r.kind === "checkpoint" ? null : r.key,
                r.hash,
              ])
              .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
            changes: recordedChangeList(db).map((c) =>
              c.changes
                .map((d) =>
                  JSON.stringify([named.get(d.record), d.before, d.after]),
                )
                .sort(),
            ),
            snapshot: db
              .prepare("SELECT snapshot FROM checkpoints WHERE id = ?")
              .get(head).snapshot,
            marked: !!db
              .prepare("SELECT 1 FROM meta WHERE key = 'index_records'")
              .get(),
          };
        } finally {
          db.close();
        }
      };
      const records = (dir) => join(dir, ".pymtheg/design/plan");
      // `prepared`: whether the project's load saves as an edit does.
      const both = async (edit, outcome, prepared = outcome === "rebuilt") => {
        for (const dir of [root, twin]) await edit(records(dir));
        assert.ok(held(root).marked);
        const unmark = storeOf(twin, false);
        unmark.exec("DELETE FROM meta WHERE key = 'index_records'");
        unmark.close();
        // Other tests load their own projects concurrently. Only the
        // original may use a prepared save. The twin always saves whole.
        const saves = [];
        loadSaveHooks.set(root, () => saves.push("original"));
        loadSaveHooks.set(twin, () => saves.push("twin"));
        try {
          const rootLoad = await loadDesignText(root);
          assert.deepEqual(
            [rootLoad, await loadDesignText(twin)],
            [outcome, outcome],
          );
          assert.deepEqual(saves, prepared ? ["original"] : []);
        } finally {
          loadSaveHooks.delete(root);
          loadSaveHooks.delete(twin);
        }
        const [delta, whole] = [held(root), held(twin)];
        delete delta.marked;
        delete whole.marked;
        assert.deepEqual(delta, whole);
      };
      const order = (plan) => readFile(join(plan, "order"), "utf8");
      const record = (id, title) =>
        JSON.stringify({ ...newPlanItem(id), title }, null, 2) + "\n";
      // One record edited.
      await both(async (plan) => {
        const name = (await order(plan)).split("\n")[0];
        const file = join(plan, "records", `${name}.json`);
        const item = JSON.parse(await readFile(file, "utf8"));
        await writeFile(
          file,
          JSON.stringify({ ...item, title: "Edited outside" }, null, 2) + "\n",
        );
      }, "rebuilt");
      // A record's ID given again by an imported plan document: a load
      // takes it (both definitions kept, renamed), as a whole save does.
      await both(async (plan) => {
        const name = (await order(plan)).split("\n")[0];
        const id = JSON.parse(
          await readFile(join(plan, "records", `${name}.json`), "utf8"),
        ).id;
        await mkdir(join(plan, "../documents/architecture"), {
          recursive: true,
        });
        await writeFile(
          join(plan, "../documents/architecture/again.json"),
          JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [{ ...newPlanItem(id), title: "Again" }],
          }),
        );
      }, "rebuilt");
      // A plan grown past a page (its pages added, plan.json removed), then
      // back (plan.json added, its pages removed).
      const many = Array.from(
        { length: 1001 },
        (_, i) => `P${String(i).padStart(4, "0")}`,
      );
      await both(async (plan) => {
        for (const id of many)
          await writeFile(join(plan, "records", `${id}.json`), record(id, id));
        await writeFile(
          join(plan, "order"),
          (await order(plan)) + many.map((id) => id + "\n").join(""),
        );
      }, "rebuilt");
      await both(async (plan) => {
        for (const id of many) await rm(join(plan, "records", `${id}.json`));
        await writeFile(
          join(plan, "order"),
          (await order(plan))
            .split("\n")
            .filter((line) => line && !many.includes(line))
            .map((line) => line + "\n")
            .join(""),
        );
      }, "rebuilt");
      // No change: nothing loaded, and nothing more recorded.
      const before = held(root).changes.length;
      await both(async () => {}, "current");
      assert.equal(held(root).changes.length, before);
      // A shared catalogue and a private one (kept in the store, not the
      // folder) naming one owner: the owner record goes to the first
      // catalogue in the order the documents are indexed in.
      const catalogue = (name) =>
        JSON.stringify({
          functions: [{ id: name, name, owner: "Core" }],
          types: {},
        });
      const withCatalogues = await openArchitectureStore(root, { writer });
      try {
        const head = storeActiveRevisionId(withCatalogues);
        const documents = storeDocumentPaths(withCatalogues, head).map((path) =>
          readStoreDocument(withCatalogues, head, path),
        );
        const kept = { path: "a-private.json", text: catalogue("kept") };
        const registry = sourceRegistry(documents);
        registry.sources.push({
          id: "folder:kept",
          label: "Kept",
          kind: "folder",
          private: true,
          documents: [{ path: kept.path, baselineHash: hash(kept.text) }],
        });
        await saveStoreCheckpoint(withCatalogues, "Catalogues", "test", [
          ...documents.filter(
            (d) => d.path !== registryDocument(registry).path,
          ),
          registryDocument(registry),
          kept,
          { path: "z-public.json", text: catalogue("shared") },
        ]);
      } finally {
        closeArchitectureStore(withCatalogues);
      }
      // A write publishes the store's design to the folder.
      await changePlanVersion({
        ...options,
        action: "plan",
        items: [{ item: "D2", note: "Published" }],
      });
      await rm(twin, { recursive: true, force: true });
      await cp(root, twin, { recursive: true });
      // The shared catalogue edited: the store's private documents follow
      // the folder's, out of path order, which the whole save keeps; so it
      // saves whole, and the owner record stays where it put it.
      await both(
        async (plan) => {
          await writeFile(
            join(plan, "../documents/z-public.json"),
            catalogue("shared again"),
          );
        },
        "rebuilt",
        false,
      );
    } finally {
      await rm(twin, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("drift compares planned connections by kind, and a record's parent with the code's containment", async () => {
  const root = await project();
  const options = { root, writer };
  try {
    await changePlanVersion({
      ...options,
      action: "start",
      id: "v1",
      items: [
        { item: "T", title: "Repo", kind: "type" },
        {
          item: "L",
          title: "Load",
          kind: "method",
          parent: "T",
          connections: [
            { kind: "calls", to: "S" },
            { kind: "uses-type", to: "S" },
          ],
        },
        {
          item: "S",
          title: "Save",
          kind: "function",
          // Planned the reverse of the code (Load calls Save).
          connections: [
            { kind: "satisfies", to: "Q" },
            { kind: "calls", to: "L" },
          ],
        },
        // A requirement linked to the same code as the function that
        // satisfies it; and an item with no place yet.
        { item: "Q", title: "Saves the count" },
        { item: "U", title: "Undecided" },
      ],
    });
    for (const [record, selector] of [
      ["T", "Repo"],
      ["L", "Load"],
      ["S", "Save"],
      ["Q", "Save"],
    ])
      await createCodeLink({ ...options, record, selector });
    const drift = await planDrift(options);
    // Load's receiver is Repo (part-of met) and Load calls Save (calls met);
    // nothing in the code uses Save as a type, and Save does not call Load
    // (a call is met only the planned way). S and Q share Save, so S
    // satisfies Q holds, and Save's connections are S's, not Q's.
    assert.deepEqual(
      drift.missing.map((d) => [d.from, d.to, d.kind, d.codeKinds]),
      [
        ["plan:L", "plan:S", "uses-type", ["calls"]],
        ["plan:S", "plan:L", "calls", ["calls"]],
      ],
    );
    assert.deepEqual(drift.unplanned, []);
    assert.equal(drift.compared, 5);
    // Read from the records with code alone, as from every planned
    // connection: the same answer.
    driftHooks.everyConnection = true;
    try {
      assert.deepEqual(await planDrift(options), drift);
    } finally {
      driftHooks.everyConnection = false;
    }
    // What each linked symbol owns, worked out a file at a time (each
    // file's symbols read once, nested ranges by a binary search), is what
    // reading its file's symbols for each symbol gives: here for every
    // symbol, with a class's members and a function nested in another.
    await writeFile(
      join(root, "ts", "nested.ts"),
      "export class Shelf {\n  count = 0;\n  add(n: number) {\n    const inner = () => n + 1;\n    return inner();\n  }\n}\nexport function outer() {\n  function middle() {\n    function deepest() {\n      return 1;\n    }\n    return deepest();\n  }\n  return middle();\n}\n",
    );
    await executeGraph({ command: "index", root });
    {
      const { openGraph } = await import(
        "../dist/architecture/code-links-graph.js"
      );
      const graphRows = await import("../dist/graph/store.js");
      const { ownedMembers, ownedSymbolsOf } = await import(
        "../dist/architecture/plan-ownership.js"
      );
      const graph = openGraph(root);
      try {
        const every = graphRows.findSymbols(graph);
        const scanned = (symbol) => {
          const owned = new Map();
          for (const base of [symbol, ...ownedMembers(graph, symbol)])
            for (const s of graphRows.findSymbols(graph, { file: base.file }))
              if (
                s.range.start >= base.range.start &&
                s.range.end <= base.range.end
              )
                owned.set(s.id, s);
          return [...owned.values()];
        };
        const owned = ownedSymbolsOf(graph, every);
        assert.ok(
          every.some(
            (s) => s.file.endsWith("nested.ts") && scanned(s).length > 2,
          ),
        );
        assert.deepEqual(
          every.map((s) => owned.get(s.id)),
          every.map(scanned),
        );
      } finally {
        graphRows.close(graph);
      }
    }
    // A directional connection is unconfirmed only by an unresolved link at
    // its own end: Beta's open call toward Alpha leaves Alpha calls Beta
    // missing, not unconfirmed.
    await writeFile(
      join(root, "ts", "alpha.ts"),
      "export function alpha(): number { return 1; }\n",
    );
    await writeFile(
      join(root, "ts", "beta.ts"),
      "export function beta(): number { return alpha(); }\n",
    );
    await executeGraph({ command: "index", root });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        {
          item: "A",
          title: "Alpha",
          kind: "function",
          connections: [{ kind: "calls", to: "B" }],
        },
        { item: "B", title: "Beta", kind: "function" },
      ],
    });
    await createCodeLink({ ...options, record: "A", selector: "alpha" });
    await createCodeLink({ ...options, record: "B", selector: "beta" });
    const wrongWay = await planDrift(options);
    const gap = (list) =>
      list.filter((d) => d.from === "plan:A" && d.to === "plan:B");
    assert.equal(gap(wrongWay.missing).length, 1, JSON.stringify(wrongWay));
    assert.deepEqual(gap(wrongWay.unconfirmed), []);
    // A call of an interface's member, here one it inherits, may run what
    // implements it. It says nothing of a type that does not, nor of another
    // member.
    await writeFile(
      join(root, "ts", "run.ts"),
      "export interface Beginning { begin(): void; }\nexport interface Starter extends Beginning { halt(): void; }\nexport class Runner implements Starter { begin() {} halt() {} }\nexport class Idle { rest() {} }\nexport function launch(s: Starter) { s.begin(); }\nexport function stop(s: Starter) { s.halt(); }\n",
    );
    await mkdir(join(root, "motor"));
    await writeFile(
      join(root, "motor", "motor.go"),
      "package motor\n\ntype Beginner interface{ Begin() }\ntype Motor struct{}\n\nfunc (Motor) Begin() {}\n\ntype Parked struct{}\n\nfunc Drive(b Beginner) { b.Begin() }\n\nfunc handler() {}\n\nfunc Serve(handler func()) { handler() }\n",
    );
    await executeGraph({ command: "index", root });
    const callers = {
      Launch: ["Runner", "Idle", "Begin"],
      Stop: ["Begin"],
      Drive: ["Motor", "Parked"],
      // Its parameter may hold the function of that name.
      Serve: ["handler", "Parked"],
    };
    const called = [...new Set(Object.values(callers).flat())];
    const selectors = { Launch: "launch", Stop: "stop", Begin: "Runner.begin" };
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [
        ...called.map((item) => ({
          item,
          title: item,
          kind: ["Begin", "handler"].includes(item) ? "function" : "type",
        })),
        ...Object.entries(callers).map(([item, to]) => ({
          item,
          title: item,
          kind: "function",
          connections: to.map((each) => ({ kind: "calls", to: each })),
        })),
      ],
    });
    for (const record of [...called, ...Object.keys(callers)])
      await createCodeLink({
        ...options,
        record,
        selector: selectors[record] ?? record,
      });
    const throughInterface = await planDrift(options);
    const of = (list, ...parts) =>
      list
        .filter((d) => d.kind === "calls" && d.from.slice(5) in callers)
        .map((d) => [d.from, d.to, ...parts.map((part) => d[part])])
        .sort();
    assert.deepEqual(of(throughInterface.unconfirmed, "reason"), [
      [
        "plan:Drive",
        "plan:Motor",
        "a call of b.Begin in motor/motor.go may run it",
      ],
      [
        "plan:Launch",
        "plan:Begin",
        "a call of s.begin in ts/run.ts may run it",
      ],
      [
        "plan:Launch",
        "plan:Runner",
        "a call of s.begin in ts/run.ts may run it",
      ],
      [
        "plan:Serve",
        "plan:handler",
        "a call of handler in motor/motor.go may run it",
      ],
    ]);
    assert.deepEqual(of(throughInterface.missing), [
      ["plan:Drive", "plan:Parked"],
      ["plan:Launch", "plan:Idle"],
      ["plan:Serve", "plan:Parked"],
      ["plan:Stop", "plan:Begin"],
    ]);
    assert.deepEqual(
      (await plannedUnplaced(options)).items.map((i) => [
        i.item,
        i.state,
        i.inVersion,
      ]),
      [["U", "planned", true]],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("plan versions", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
