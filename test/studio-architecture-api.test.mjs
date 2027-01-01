// SPDX-License-Identifier: MIT
// Studio's HTTP architecture API: results and actionable errors.
import test from "node:test";
import { agentsHere } from "../dist/project/agents-here.js";
import { editorHref } from "../dist/shared/editor-address.js";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { studioState } from "../dist/shared/stands.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { until } from "./until.ts";
import * as graphStore from "../dist/graph/store.js";
import { executeGraph } from "../dist/graph/commands.js";
import { storagePath } from "../dist/storage/local.js";
import { startStudio } from "../dist/studio/server.js";
import { HistoryArchiveTooLarge } from "../dist/architecture/history.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import {
  personInStudio,
  recentSaves,
} from "../dist/architecture/recent-saves.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import {
  closeArchitectureStore,
  exportStoreHistory,
  importStoreHistory,
  openArchitectureStore,
  readStoreDocument,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeBranchCounts,
  storeHasDocument,
  storeCodeLinkRows,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";
import {
  planningRecordsFor,
  planningRecordsReader,
  searchListingInIndexOrder,
} from "../dist/architecture/plan-entities.js";
import {
  architectureRecordsPage,
  recordsPage,
} from "../dist/studio/service-architecture-records.js";
import { revisionView } from "../dist/studio/service-revision-index.js";
import {
  architectureHead,
  open as openArchitecture,
} from "../dist/architecture/access.js";
import { planRecordsReader } from "../dist/architecture/plan-records-read.js";
import { statusKinds } from "../dist/architecture/plan-status.js";
import { storeNativePlan } from "../dist/architecture/plan-pages.js";
import { createRequirement } from "../dist/architecture/code-links.js";
import { withDesignLock } from "../dist/architecture/design-lock.js";
import {
  forgetKeptAnswers,
  keptAnswer,
  keptProjectLimit,
  keptProjects,
} from "../dist/architecture/plan-status-memo.js";

async function withStudio(run, prepare = async () => {}) {
  const root = await mkdtemp(join(tmpdir(), "pym-arch-api-"));
  let app;
  try {
    await prepare(root);
    app = await startStudio({ path: root });
    const call = async (path, data) => {
      const response = await fetch(new URL("/api/" + path, app.url), {
        method: data === undefined ? "GET" : "POST",
        headers: {
          Authorization: "Bearer " + app.token,
          ...(data === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      // An idle connection is ended by whoever keeps it, long before Studio.
      assert.equal(response.headers.get("keep-alive"), "timeout=600");
      return { status: response.status, body: await response.json() };
    };
    const ok = async (path, data) => {
      const r = await call(path, data);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };
    await run({ app, call, ok, root });
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
}
/** One turn of the event loop, while another process or a watch is at work.
 * How many it takes depends on the machine, so they are not counted: a wait
 * that never ends is ended by the test run's own limit. */
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** A write to one Studio, its answer as it came. */
const post = (app, path, data) =>
  fetch(new URL("/api/" + path, app.url), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + app.token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
const visible = (bundle) =>
  bundle.documents.filter((d) => !d.path.startsWith(".pymtheg"));

test("imported records, documents, versions, search and plans round-trip through the API", () =>
  withStudio(async ({ app, call, ok, root }) => {
    const doc = {
      path: "catalogue.json",
      text: JSON.stringify({
        types: { Payload: { number: 1, owner: "contract" } },
        functions: [
          {
            id: "service.save",
            symbol: "F1",
            name: "save",
            owner: "service",
            status: "specified_not_implemented",
            args: { payload: "Payload" },
            returns: "Unit",
            unknownFutureField: { keep: true },
          },
        ],
      }),
    };
    const first = await ok("architecture/import", {
      label: "first",
      documents: [doc],
    });
    const record = await ok(
      `architecture/record?revision=${first.id}&id=function%3AF1`,
    );
    assert.equal(record.data.unknownFutureField.keep, true);
    assert.equal(record.entity.status, "specified_not_implemented");
    const edit = {
      revision: first.id,
      path: "decisions.md",
      text: "# A decision\nStill proposed.",
      label: "Decision added",
      answer: "saved",
    };
    const settings = storagePath(root, "settings");
    await writeFile(
      settings,
      JSON.stringify({ version: 1, scenarios: {}, history: { hardBytes: 1 } }),
    );
    const limited = await call("architecture/document", edit);
    assert.equal(limited.status, 507);
    assert.match(
      limited.body.error,
      /bytes over .*limit of 1 byte\. Nothing was saved/,
    );
    await rm(settings);
    // Retry the same revision. Studio asks for only the new revision.
    const next = await ok("architecture/document", edit);
    assert.deepEqual(Object.keys(next), ["id"]);
    const old = await ok("architecture/export?revision=" + first.id);
    assert.deepEqual(visible(old), [
      { ...visible(old)[0], path: doc.path, text: doc.text },
    ]);
    const full = await ok("architecture/export?revision=" + next.id);
    assert.equal(visible(full).length, 2);
    assert.equal(full.revision.label, "Decision added");
    assert.equal((await ok("architecture")).revisions.length, 2);
    const search = await ok(
      `architecture/search?revision=${next.id}&q=${encodeURIComponent("Still proposed")}`,
    );
    assert.equal(search[0].path, "decisions.md");
    assert.match(search[0].snippet, /Still proposed/);
    assert.equal(search[0].line, "Still proposed.");

    const planned = await ok("architecture/plan", {
      revision: next.id,
      label: "Record durability requirement",
      item: {
        ...newPlanItem("durability"),
        title: "Retain the accepted write",
        owner: "service",
        links: [{ kind: "depends-on", target: "function:F1" }],
      },
    });
    assert.ok(planned.entities.some((e) => e.id === "plan:durability"));
    assert.ok(
      (
        await ok(`architecture/record?revision=${planned.id}&id=function%3AF1`)
      ).dependents.includes("plan:durability"),
    );
    // A question's answers come with its record: the satisfiers that make
    // it answered (an accepted decision), not an accepted unbuilt function.
    let at = planned.id;
    for (const item of [
      { ...newPlanItem("Q"), kind: "question", title: "Which store?" },
      {
        ...newPlanItem("F"),
        kind: "function",
        title: "open()",
        status: "accepted",
        links: [{ kind: "satisfies", target: "plan:Q" }],
      },
      {
        ...newPlanItem("D"),
        kind: "decision",
        title: "SQLite",
        status: "accepted",
        links: [
          { kind: "satisfies", target: "plan:Q" },
          { kind: "supports", target: "plan:durability" },
        ],
      },
    ])
      at = (
        await ok("architecture/plan", {
          revision: at,
          label: "Plan " + item.id,
          item: { ...item, owner: "service" },
        })
      ).id;
    const question = await ok(`architecture/record?revision=${at}&id=plan%3AQ`);
    assert.deepEqual(question.answeredBy, ["plan:D"]);
    assert.deepEqual(question.incoming, [
      { from: "plan:D", kind: "satisfies" },
      { from: "plan:F", kind: "satisfies" },
    ]);
    const support = async (revision) =>
      (
        await ok(
          `architecture/record?revision=${revision}&id=plan%3Adurability`,
        )
      ).incoming;
    assert.deepEqual(await support(at), [{ from: "plan:D", kind: "supports" }]);
    assert.deepEqual(await support(planned.id), []);
    // Saving a record keeps the order records are listed in: a document
    // added after the plan stays listed after it.
    const added = await ok("architecture/document", {
      revision: at,
      path: "later.json",
      label: "Later catalogue",
      answer: "saved",
      text: JSON.stringify({
        types: { Later: { number: 2, owner: "service" } },
        functions: [
          {
            id: "service.later",
            symbol: "F9",
            name: "later",
            owner: "service",
            args: {},
            returns: "Later",
          },
        ],
      }),
    });
    const listed = async (revision) =>
      (
        await ok(`architecture/records-page?revision=${revision}&limit=100`)
      ).items.map((r) => r.id);
    const before = await listed(added.id);
    const decision = await ok(
      `architecture/record?revision=${added.id}&id=plan%3AD`,
    );
    const resaved = await ok("architecture/plan", {
      revision: added.id,
      label: "Retitle D",
      target: { document: decision.entity.document, originalId: "D" },
      item: { ...decision.data, title: "SQLite store" },
    });
    assert.deepEqual(await listed(resaved.id), before);
    // Studio's save answers the new revision and the record, whatever the
    // design's size: no index comes with it.
    const lean = await ok("architecture/plan", {
      revision: resaved.id,
      label: "Retitle D again",
      target: { document: decision.entity.document, originalId: "D" },
      item: { ...decision.data, title: "SQLite store, kept" },
      answer: "saved",
    });
    assert.deepEqual(Object.keys(lean).sort(), ["id", "record"]);
    const restored = await ok("architecture/import", {
      label: "Reimport older bundle",
      bundle: { ...full, index: { ...full.index, indexVersion: 2 } },
    });
    assert.ok(
      restored.entities.some((e) => e.id === "plan:durability"),
      "an older bundle keeps newer plans",
    );
    const forged = structuredClone(full);
    forged.documents[0].text += " ";
    const refused = await call("architecture/import", {
      label: "Forged",
      bundle: forged,
    });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /identity/);
    // A new record saved into a paged plan (over 1,000 records) is answered
    // with its ID from the page it went to.
    await changePlanVersion({
      root,
      writer: {
        origin: { machine: "m", actor: "a", author: "A" },
        now: () => "2026-12-08T00:00:00.000Z",
      },
      action: "start",
      id: "v1",
      items: Array.from({ length: 1001 }, (_, i) => ({
        item: "P" + i,
        title: "Paged " + i,
      })),
    });
    // The owner choices cover the whole plan, even on a filtered page.
    // Saving a record must refresh them for the very next search.
    const ownerCount = async () => {
      const page = await architectureRecordsPage(
        app.service.architecture,
        undefined,
        {},
        {
          query: "P1000",
          offset: 0,
          limit: 1,
        },
      );
      return new Map(page.owners).get("Review team") ?? 0;
    };
    assert.equal(await ownerCount(), 0);
    const paged = await ok("architecture/plan", {
      revision: (await ok("architecture")).index.id,
      label: "On a page",
      item: { ...newPlanItem(""), title: "On a page", owner: "Review team" },
      answer: "saved",
    });
    assert.equal(paged.record, "plan:R1");
    assert.equal(await ownerCount(), 1);
    // Documents saved out of path order are listed as a fresh read lists
    // them, in path order, by the summary, the records page and the whole
    // overview alike.
    await ok("architecture/import", {
      label: "z then a",
      documents: ["z", "a"].map((name) => ({
        path: name + ".md",
        text: [1, 2, 3].map((n) => `# ${name.toUpperCase()}${n}\n`).join("\n"),
      })),
    });
    const summary = await ok("architecture?summary=1"),
      whole = await ok("architecture");
    const headings = whole.index.entities
      .filter((e) => e.kind === "heading")
      .map((e) => e.id);
    assert.deepEqual(
      [
        summary.index.documents,
        summary.summary.headings.first.map((h) => h.id),
        (
          await ok(
            `architecture/records-page?revision=${summary.index.id}&kind=heading&limit=100`,
          )
        ).items.map((r) => r.id),
      ],
      [whole.index.documents, headings.slice(0, 4), headings],
    );
    assert.deepEqual(
      whole.index.documents
        .map((d) => d.path)
        .filter((path) => path === "a.md" || path === "z.md"),
      ["a.md", "z.md"],
    );
    // The records page answers a plan document's rows in SQL where it can,
    // and its answer is the one reading every record gives (main's), for
    // any filter, query and code status: other scripts' case, a lone
    // surrogate, a query run across a status, repeated IDs, and records
    // imported beside the native plan's pages.
    const odd = (id, title, extra = {}) => ({
      ...newPlanItem(id),
      title,
      owner: "Ölf",
      ...extra,
    });
    const plan = (items) =>
      JSON.stringify({ schema: "pymtheg.plan/v1", items });
    const imported = await ok("architecture/import", {
      label: "Imported plans",
      documents: [
        {
          path: "imported/plan.json",
          text: plan([
            odd("D", "Imported D"),
            odd("A1", "A plan ID also used by a heading"),
            odd("C", "Caller", {
              detail: "See U1",
              kind: "function",
              links: [
                { kind: "calls", target: "plan:D" },
                { kind: "depends-on", target: "plan:D" },
              ],
            }),
            odd("U1", "ÉCLAIR at 3\u212a", {
              detail: "ΟΔΟΣ",
              status: "accepted",
            }),
            odd("U2", "Plain", { status: "accepted", detail: "proposed site" }),
            // An ID an object inherits: no code status names it.
            odd("constructor", "Named like a property"),
          ]),
        },
        { path: "odd/plan.json", text: plan([odd("S1", "Lone \ud800 one")]) },
      ],
    });
    // D has two definitions. Removing the call needs neither of them.
    const change = { revision: imported.id, from: "plan:C", to: "plan:D" };
    const repaired = await ok("architecture/design-call", {
      ...change,
      action: "remove",
    });
    const caller = await ok(
      `architecture/record?revision=${repaired.id}&id=plan%3AC`,
    );
    assert.deepEqual(caller.data.links, [
      { kind: "depends-on", target: "plan:D" },
    ]);
    assert.equal(
      (
        await call("architecture/design-call", {
          ...change,
          revision: repaired.id,
        })
      ).status,
      409,
    );
    const { view } = await revisionView(app.service.architecture);
    const records = planningRecordsFor(
      await openArchitecture(app.service.architecture),
      view,
    );
    const codes = { D: "built", U1: "Built", P3: "planned" };
    // An exact ID leads even across page boundaries and in a saved
    // revision. Its mention remains, with unchanged owner counts.
    for (const revision of [undefined, imported.id]) {
      const find = (query, offset = 0, filter = {}) =>
        architectureRecordsPage(app.service.architecture, revision, codes, {
          query,
          offset,
          limit: 1,
          ...filter,
        });
      // A typed short ID and the picker selection name the same record.
      // A heading with the same key or a repeated ID needs an explicit pick.
      const resolve = (target) =>
        ok(
          `architecture/resolve?revision=${revision ?? ""}&target=${encodeURIComponent(target)}`,
        );
      assert.deepEqual(await resolve(" P1000 "), {
        ok: true,
        id: "plan:P1000",
      });
      assert.deepEqual(await resolve("U1"), { ok: true, id: "plan:U1" });
      assert.deepEqual(await resolve("plan:A1"), { ok: true, id: "plan:A1" });
      assert.match((await resolve("A1")).message, /several records/);
      assert.match((await resolve("D")).message, /several records/);
      const first = await find("U1");
      const next = await find("U1", first.nextOffset);
      assert.equal(first.items[0].id, "plan:U1");
      assert.equal(first.items[0].exact, true);
      assert.equal(first.items[0].status, "Built");
      assert.equal(next.items[0].id, "plan:C");
      assert.equal(next.nextOffset, null);
      const ordinary = await find("u1");
      assert.equal(ordinary.items[0].id, "plan:C");
      assert.deepEqual(first.owners, ordinary.owners);
      assert.equal((await find("plan:U1", 0, { state: "accepted" })).total, 0);
      assert.equal(
        (await find("D", 0, { conflicts: true })).items[0].exact,
        undefined,
      );
    }
    for (const codeStatuses of [{}, codes])
      for (const query of [
        "",
        "é",
        "éclair",
        "k",
        "οδος",
        "paged 99",
        "accepted",
        "ccept",
        "accepted pl",
        "d built",
        "\ud800",
        "zzz",
        "lone",
        "a ".repeat(4000) + "proposed",
      ])
        for (const filter of [
          {},
          { owner: "Ölf" },
          { kind: "requirement" },
          { state: "accepted" },
          { state: "built" },
          { state: "proposed" },
          { conflicts: true },
        ])
          for (const page of [
            { offset: 0, limit: 100 },
            { offset: 995, limit: 10 },
          ]) {
            const filters = { ...filter, query, ...page };
            const ask = {
              ...filter,
              query: query.toLowerCase(),
              codeStatuses,
            };
            assert.deepEqual(
              await architectureRecordsPage(
                app.service.architecture,
                undefined,
                codeStatuses,
                filters,
              ),
              recordsPage(
                view.id,
                searchListingInIndexOrder(view, records),
                ask,
                page,
              ),
              JSON.stringify(filters) + JSON.stringify(codeStatuses),
            );
          }
    // SQL answers the native plan's pages (a document it would read
    // otherwise, or whose status a query could run across, is read whole as
    // it answers); a query holding a lone surrogate is read whole.
    assert.ok(
      (
        await architectureRecordsPage(
          app.service.architecture,
          undefined,
          {},
          {
            state: "proposed",
            query: "named like a property",
            offset: 0,
            limit: 100,
          },
        )
      ).items.some(
        (r) => r.id === "plan:constructor" && r.status === "proposed",
      ),
    );
    const answered = (query) =>
      records.searchRows({ query, codeStatuses: codes });
    const blocks = answered("paged");
    assert.ok(
      records.documents().some((path) => blocks?.(path)?.document === path),
    );
    assert.equal(answered("\ud800"), undefined);
  }));

test("invalid requests, missing content and busy stores return actionable errors", () =>
  withStudio(async ({ app, call, ok, root }) => {
    // With no design, the load Studio starts with makes no store.
    await app.designLoaded;
    assert.equal(existsSync(storagePath(root, "planning")), false);
    const plain = (r) =>
      assert.ok(
        !JSON.stringify(r.body).includes('\\"code\\"'),
        JSON.stringify(r.body),
      );
    const empty = async () =>
      assert.equal(
        (await queries.architectureOverview(app.service.architecture)).index,
        null,
      );
    for (const [path, data, status, error] of [
      ["code-graph/folder?dir=", undefined, 409, /pymtheg graph index/],
      [
        "implementation-check",
        { id: "x", options: { target: "cobol" } },
        400,
        /Invalid request:.*target/,
      ],
      [
        "architecture/history-preview",
        { schema: "not-an-archive" },
        400,
        /Nothing was imported/,
      ],
    ]) {
      const r = await call(path, data);
      assert.equal(r.status, status, path + JSON.stringify(r.body));
      assert.match(r.body.error, error);
      plain(r);
      await empty();
    }

    const saved = await ok("architecture/import", {
      label: "Docs",
      documents: [{ path: "readme.md", text: "# Hello" }],
    });
    const read = (path, params) =>
      call(
        `architecture/${path}?${new URLSearchParams({ revision: saved.id, q: "Hello", ...params })}`,
      );
    for (const path of ["document", "export", "search-page", "record"])
      assert.equal(
        (
          await read(path, {
            revision: "unknown",
            path: "readme.md",
            id: "missing",
          })
        ).status,
        404,
        path,
      );
    assert.equal((await read("document", { path: "missing.md" })).status, 404);
    for (const params of [
      { offset: -1 },
      { offset: "NaN" },
      { offset: 0.5 },
      { limit: 0 },
      { limit: 101 },
    ])
      assert.equal(
        (await read("search-page", params)).status,
        400,
        JSON.stringify(params),
      );
    assert.equal((await read("search-page", {})).status, 200);
    const quotaHistory = await ok("architecture/history");
    const hooks = studio.storageHooks,
      original = { ...hooks };
    try {
      hooks.exportArchitectureHistory = async () => {
        throw new HistoryArchiveTooLarge();
      };
      const quota = await call("architecture/history");
      assert.equal(quota.status, 413);
      assert.match(quota.body.error, /individual revision/);
      // One to import is measured in a worker thread, once its form is right.
      const part = "x".repeat(16 * 2 ** 20);
      const large = await call("architecture/history", {
        ...quotaHistory,
        blobs: quotaHistory.blobs.concat(
          Array.from({ length: 4 }, () => ({
            hash: "0".repeat(64),
            text: part,
          })),
        ),
      });
      assert.equal(large.status, 413, large.body.error);
      hooks.exportArchitectureHistory = async () => {
        throw new studio.StudioError(413, "Source exceeds 2 MiB");
      };
      const source = await call("architecture/history");
      assert.equal(source.status, 413);
      assert.equal(source.body.error, "Source exceeds 2 MiB");
      hooks.exportArchitectureHistory = async () => {
        throw Error("database is locked");
      };
      const busy = await call("architecture/history");
      assert.equal(busy.status, 503);
      assert.match(busy.body.error, /another writer.*Retry/);
    } finally {
      Object.assign(hooks, original);
    }
    // Studio's start-up load runs in a process of its own. One that stops
    // while it holds the design lock (killed) saved nothing: the reads that
    // shared it do not take it, and the next read loads the folder itself.
    // On a copy no Studio watches, with a document added to its folder.
    const { shareReadCheck, loadDesignTextForRead } = await import(
      "../dist/architecture/design-read.js"
    );
    const { forkDesignLoad, runDesignLoad } = await import(
      "../dist/studio/design-load-process.js"
    );
    const copy = await mkdtemp(join(tmpdir(), "pym-arch-killed-"));
    try {
      // Without the marks a watch writes and removes meanwhile (macOS).
      await cp(root, copy, {
        recursive: true,
        filter: (path) => !path.includes("watch-mark"),
      });
      await writeFile(
        join(copy, ".pymtheg/design/documents/later.md"),
        "# Later\n",
      );
      // The store's write lock, held: the load takes the design lock, then
      // waits for this one.
      const store = new DatabaseSync(storagePath(copy, "planning"));
      store.exec("BEGIN IMMEDIATE");
      const load = forkDesignLoad();
      const shared = shareReadCheck(copy, () =>
        runDesignLoad(load, copy, new AbortController().signal),
      );
      // Until the load holds the design lock: taking it fails.
      const designLock = new DatabaseSync(
        join(dirname(storagePath(copy, "planning")), "design.lock"),
      );
      designLock.exec("PRAGMA busy_timeout = 0");
      for (;;) {
        await turn();
        try {
          designLock.exec("BEGIN IMMEDIATE");
          designLock.exec("ROLLBACK");
        } catch {
          break;
        }
      }
      designLock.close();
      load.child.kill("SIGKILL");
      await assert.rejects(shared, /stopped before it ended/);
      store.exec("ROLLBACK");
      store.close();
      assert.equal(await loadDesignTextForRead(copy), "rebuilt");
      const held = new DatabaseSync(storagePath(copy, "planning"), {
        readOnly: true,
      });
      try {
        assert.ok(
          held.prepare("SELECT 1 FROM documents WHERE path = 'later.md'").get(),
        );
      } finally {
        held.close();
      }
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
    // The watch's reload of the whole folder runs in a process of its own
    // too. One killed while it holds the design lock (waiting on the store
    // held here) says nothing of the folder: no refusal, and the watch's
    // notice stays unhandled (no word for reads); the next read loads it.
    // The document comes in one rename: one notice, so no second load.
    const store = new DatabaseSync(storagePath(root, "planning"));
    store.exec("BEGIN IMMEDIATE");
    const handled = app.design.handled;
    const staged = join(root, "whole.md.part");
    await writeFile(staged, "# Whole\n");
    await rename(staged, join(root, ".pymtheg/design/documents/whole.md"));
    const designLock = new DatabaseSync(
      join(dirname(storagePath(root, "planning")), "design.lock"),
    );
    designLock.exec("PRAGMA busy_timeout = 0");
    let reload;
    for (;;) {
      await turn();
      reload = spawnSync(
        "pgrep",
        ["-P", String(process.pid), "-f", "design-load-child"],
        { encoding: "utf8" },
      ).stdout.trim();
      if (reload)
        try {
          designLock.exec("BEGIN IMMEDIATE");
          designLock.exec("ROLLBACK");
        } catch {
          break;
        }
    }
    designLock.close();
    process.kill(Number(reload.split("\n")[0]), "SIGKILL");
    // Released first: the watch's load announces what it found, which reads
    // the store.
    store.exec("ROLLBACK");
    store.close();
    while (app.design.loading) await app.design.loading;
    assert.notEqual(app.design.outcome, "refused");
    assert.equal(app.design.handled, handled);
    assert.ok(app.design.noticed > handled);
    assert.equal(await loadDesignTextForRead(root), "rebuilt");
    const loaded = new DatabaseSync(storagePath(root, "planning"), {
      readOnly: true,
    });
    try {
      assert.ok(
        loaded.prepare("SELECT 1 FROM documents WHERE path = 'whole.md'").get(),
      );
    } finally {
      loaded.close();
    }
    // More files changed than a contained edit takes, each named: the watch
    // sends the reload straight to a child, with no check here first, in
    // one load announced once. Written synchronously from this process
    // (Studio's), so their notices all arrive before its load begins. Far more
    // than needed: macOS drops events of a burst (watch.ts `burstEvents`).
    const { loadsUnlessFull } = await import(
      "../dist/architecture/design-load.js"
    );
    const { designLoadsForked } = await import(
      "../dist/studio/design-load-process.js"
    );
    while (app.design.loading) await app.design.loading;
    const planning = [];
    const listening = new AbortController();
    const events = await fetch(new URL("/api/events", app.url), {
      headers: { Authorization: "Bearer " + app.token },
      signal: listening.signal,
    });
    void (async () => {
      let text = "";
      for await (const chunk of events.body.pipeThrough(
        new TextDecoderStream(),
      ))
        for (text += chunk; text.includes("\n"); ) {
          const line = text.slice(0, text.indexOf("\n"));
          text = text.slice(line.length + 1);
          if (JSON.parse(line).kind === "planning") planning.push(line);
        }
    })().catch(() => {});
    const [checks, forked, loads] = [
      loadsUnlessFull(),
      designLoadsForked(),
      app.design.loads,
    ];
    for (let i = 0; i < 2000; i++)
      writeFileSync(
        join(root, ".pymtheg/design/documents", `many-${i}.md`),
        `# Many ${i}\n`,
      );
    while (app.design.loads === loads) await turn();
    while (app.design.loading) await app.design.loading;
    while (!planning.length) await turn();
    listening.abort();
    assert.deepEqual(
      {
        loads: app.design.loads - loads,
        checksHere: loadsUnlessFull() - checks,
        children: designLoadsForked() - forked,
        announced: planning.length,
      },
      { loads: 1, checksHere: 0, children: 1, announced: 1 },
    );
  }));

test("plan saves refuse source choices the user did not review and concurrent plan edits", () =>
  withStudio(
    async ({ app, call, ok, root }) => {
      // The first save is held to the planning rules too: two definitions
      // of one ID are refused.
      const duplicate = { ...newPlanItem("DUP"), owner: "team" };
      const twice = await call("architecture/document", {
        revision: "",
        label: "Duplicate IDs",
        path: "architecture/plan.json",
        createOnly: true,
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            { ...duplicate, title: "One definition" },
            { ...duplicate, title: "Another" },
          ],
        }),
      });
      assert.equal(twice.status, 409);
      assert.match(twice.body.error, /The ID DUP is already used/);
      const viewed = await ok("architecture/source-contracts");
      const target = JSON.stringify(viewed).match(/source:[^"]+#decide/)[0];
      await writeFile(
        join(root, "source.pym"),
        "flow decide() -> Bool {\n  return true;\n}",
      );
      const item = {
        ...newPlanItem("R1"),
        title: "Reviewed source",
        sourceSelectionSnapshot: viewed.snapshotId,
        links: [{ kind: "depends-on", target }],
      };
      const save = (data) =>
        call("architecture/plan", {
          revision: "",
          label: "Reviewed source",
          item,
          ...data,
        });
      const stale = await save();
      assert.equal(stale.status, 409);
      assert.equal(stale.body.conflictKind, "request");
      assert.match(stale.body.error, /Source changed since review/);
      item.sourceSelectionSnapshot = (
        await ok("architecture/source-contracts")
      ).snapshotId;
      const saved = await save();
      assert.equal(saved.status, 200, JSON.stringify(saved.body));

      const record = await queries.architectureRecord(
        app.service.architecture,
        saved.body.id,
        "plan:R1",
      );
      const edit = { document: record.entity.document, originalId: "R1" };
      const forged = await call("architecture/plan", {
        revision: saved.body.id,
        label: "Forged",
        target: edit,
        item: { ...record.data, sourceReviewSnapshot: "never-shown" },
      });
      assert.equal(forged.status, 409);
      assert.match(forged.body.error, /source choices expired/);
      await studio.savePlanItem(
        app.service,
        saved.body.id,
        { ...record.data, title: "Concurrent edit" },
        "Other editor",
        new AbortController().signal,
        edit,
      );
      const conflict = await call("architecture/plan", {
        revision: saved.body.id,
        label: "My edit",
        target: edit,
        item: { ...record.data, title: "My different edit" },
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.conflictKind, "architecture");
      // A stale code-graph form never reverts a note saved meanwhile: its
      // note is refused, its connection alone still applies.
      await studio.savePlanItem(
        app.service,
        await architectureHead(app.service.architecture),
        { ...newPlanItem("étape:2"), title: "Connection target" },
        "Add étape:2",
        new AbortController().signal,
      );
      const noteOf = async () =>
        (
          await queries.architectureRecord(
            app.service.architecture,
            await architectureHead(app.service.architecture),
            "plan:R1",
          )
        ).data;
      const shown = (await noteOf()).detail;
      await ok("code-graph/plan-edit", {
        item: "R1",
        note: "New note from tab A",
        noteBase: shown,
      });
      const staleNote = await call("code-graph/plan-edit", {
        item: "R1",
        note: "Note from tab B",
        noteBase: shown,
        connect: { kind: "depends-on", to: "étape:2" },
      });
      assert.equal(staleNote.status, 409);
      assert.match(staleNote.body.error, /changed elsewhere/);
      assert.ok(
        !(await noteOf()).links.some((l) => l.target === "plan:étape:2"),
      );
      await ok("code-graph/plan-edit", {
        item: "R1",
        connect: { kind: "depends-on", to: "étape:2" },
      });
      const after = await noteOf();
      assert.equal(after.detail, "New note from tab A");
      assert.ok(after.links.some((l) => l.target === "plan:étape:2"));
      // Two tabs save from one read while another write holds the design
      // lock: both wait their turn rather than being refused. A different
      // record lands on top of the first; the same record is a conflict.
      const atOnce = async (pairs) => {
        const base = await architectureHead(app.service.architecture);
        let release, locked;
        const isLocked = new Promise((resolve) => (locked = resolve)),
          holding = withDesignLock(
            root,
            () => (locked(), new Promise((resolve) => (release = resolve))),
          );
        await isLocked;
        const saves = [];
        let answered = false;
        for (const [id, title] of pairs) {
          const record = await queries.architectureRecord(
            app.service.architecture,
            base,
            "plan:" + id,
          );
          const save = call("architecture/plan", {
            revision: base,
            label: title,
            target: { document: record.entity.document, originalId: id },
            item: { ...record.data, title },
          });
          void save.finally(() => (answered = true));
          saves.push(save);
          // Queued in this order (or already answered: refused).
          await until(
            () =>
              app.service.architecture.architectureJobs.size === saves.length ||
              answered,
          );
        }
        release();
        await holding;
        return (await Promise.all(saves)).map((r) => r.status);
      };
      assert.deepEqual(
        await atOnce([
          ["R1", "Tab A title"],
          ["étape:2", "Tab B title"],
        ]),
        [200, 200],
      );
      assert.equal((await noteOf()).title, "Tab A title");
      assert.equal(
        (
          await queries.architectureRecord(
            app.service.architecture,
            await architectureHead(app.service.architecture),
            "plan:étape:2",
          )
        ).data.title,
        "Tab B title",
      );
      assert.deepEqual(
        await atOnce([
          ["R1", "Tab A again"],
          ["R1", "Tab B again"],
        ]),
        [200, 409],
      );
      assert.equal((await noteOf()).title, "Tab A again");
      // The connect form refuses a connection to the record itself, as a
      // plan batch does, and saves nothing.
      const self = await call("code-graph/plan-edit", {
        item: "R1",
        connect: { kind: "depends-on", to: "R1" },
      });
      assert.ok(self.status >= 400 && self.status < 500, JSON.stringify(self));
      assert.match(
        self.body.error,
        /R1 would have a depends-on connection to itself/,
      );
      assert.ok(!(await noteOf()).links.some((l) => l.target === "plan:R1"));
      // A save cancelled while another connection holds the store's write
      // lock returns at once, and nothing is written after the cancel (the
      // design stays marked as being written). The save marks the design
      // first; the other connection takes the lock just after that, and the
      // save is cancelled at its next wait for it. Every design file's stat
      // key is settled first (a fixed past time, then a write's check), so
      // the save's own check keeps none and takes no lock.
      const { readdirSync, utimesSync } = await import("node:fs");
      const { loadDesignText } = await import(
        "../dist/architecture/design-load.js"
      );
      const design = join(root, ".pymtheg/design");
      const past = new Date("2020-01-01T00:00:00Z");
      for (const entry of readdirSync(design, {
        recursive: true,
        withFileTypes: true,
      }))
        if (entry.isFile())
          utimesSync(join(entry.parentPath, entry.name), past, past);
      await loadDesignText(root);
      const head = await architectureHead(app.service.architecture);
      const held = await queries.architectureRecord(
        app.service.architecture,
        head,
        "plan:R1",
      );
      const other = new DatabaseSync(
        join(root, ".pymtheg/shared/architecture.sqlite"),
      );
      const marked = () =>
        other
          .prepare("SELECT value FROM meta WHERE key = 'design-text-dirty'")
          .get()?.value;
      const exec = DatabaseSync.prototype.exec;
      const cancelling = new AbortController();
      let locked = false;
      DatabaseSync.prototype.exec = function (sql) {
        let result;
        try {
          result = exec.call(this, sql);
        } catch (error) {
          if (
            this !== other &&
            sql === "BEGIN IMMEDIATE" &&
            /locked|busy/i.test(error.message)
          )
            cancelling.abort();
          throw error;
        }
        if (this !== other && sql === "COMMIT" && !locked && marked()) {
          locked = true;
          exec.call(other, "BEGIN IMMEDIATE");
        }
        return result;
      };
      try {
        await assert.rejects(
          studio.savePlanItem(
            app.service,
            head,
            { ...held.data, title: "Cancelled edit" },
            "Cancelled",
            cancelling.signal,
            { document: held.entity.document, originalId: "R1" },
          ),
          /write cancelled/,
        );
        assert.equal(locked, true);
        assert.equal(marked(), "1");
      } finally {
        DatabaseSync.prototype.exec = exec;
        if (locked) other.exec("ROLLBACK");
        other.close();
      }
      // The same through the plan API with its request's signal, as MCP
      // and the CLI call it: a `plan start` cancelled at its wait for the
      // lock returns at once. (The mark the cancelled save left is cleared
      // first, so the start's load of the design finds it current.)
      const second = new DatabaseSync(
        join(root, ".pymtheg/shared/architecture.sqlite"),
      );
      second.exec("DELETE FROM meta WHERE key = 'design-text-dirty'");
      const cancelStart = new AbortController();
      let blocked = false;
      DatabaseSync.prototype.exec = function (sql) {
        let result;
        try {
          result = exec.call(this, sql);
        } catch (error) {
          if (
            this !== second &&
            sql === "BEGIN IMMEDIATE" &&
            /locked|busy/i.test(error.message)
          )
            cancelStart.abort();
          throw error;
        }
        if (
          this !== second &&
          sql === "COMMIT" &&
          !blocked &&
          second
            .prepare("SELECT 1 FROM meta WHERE key = 'design-text-dirty'")
            .get()
        ) {
          blocked = true;
          exec.call(second, "BEGIN IMMEDIATE");
        }
        return result;
      };
      try {
        await assert.rejects(
          changePlanVersion({
            root,
            action: "start",
            id: "cancelled",
            noSync: true,
            signal: cancelStart.signal,
          }),
        );
        assert.equal(blocked, true);
        assert.equal(cancelStart.signal.aborted, true);
      } finally {
        DatabaseSync.prototype.exec = exec;
        if (blocked) second.exec("ROLLBACK");
        second.close();
      }
      // A record file the load refuses is to be fixed in the folder: the plan
      // is read as it was, with why, a save is refused by the file's name,
      // and once the file is fixed the overview loads it again.
      // (The plan is in one document here, or in record files.)
      const split = existsSync(join(design, "plan/records/R1.json"));
      const r1File = join(
          design,
          split ? "plan/records/R1.json" : "documents/architecture/plan.json",
        ),
        r1Text = await readFile(r1File, "utf8");
      const done = JSON.parse(r1Text);
      if (split) done.status = "done";
      else done.items.find((i) => i.id === "R1").status = "done";
      await writeFile(r1File, JSON.stringify(done));
      // (The overview's work panel reads the plan, so it loads the folder.)
      await ok(`architecture/work?revision=${head}`);
      assert.match(
        (await ok("last-plan")).refused,
        /(R1\.json is not valid:|plan\.json is not a valid plan: record R1,) status/,
      );
      await assert.rejects(
        studio.savePlanItem(
          app.service,
          head,
          { ...held.data, title: "Edited while refused" },
          "Edit",
          new AbortController().signal,
          { document: held.entity.document, originalId: "R1" },
        ),
        (error) =>
          error.status === 409 && /not valid.* status/.test(error.message),
      );
      // A file that does not parse is named with its line and column.
      await writeFile(r1File, r1Text.replace(/\}\s*$/, ",}"));
      await ok(`architecture/work?revision=${head}`);
      assert.match(
        (await ok("last-plan")).refused,
        /\.json is not valid JSON at line \d+, column \d+/,
      );
      // Repaired (with a new title), Load again's overview loads the folder.
      const repaired = JSON.parse(r1Text);
      if (split) repaired.title = "Repaired";
      else repaired.items.find((i) => i.id === "R1").title = "Repaired";
      const beforeRepair = await architectureHead(app.service.architecture);
      await writeFile(r1File, JSON.stringify(repaired, null, 2) + "\n");
      // Loaded by Load again, or by the folder's watch first (a load it
      // waits for under the design lock): either way, what Load again shows
      // holds the repaired folder.
      const loaded = await ok("architecture?summary=1&load=1");
      assert.notEqual(loaded.activeRevision, beforeRepair);
      assert.equal(
        (
          await ok(
            `architecture/record?revision=${loaded.activeRevision}&id=plan%3AR1`,
          )
        ).data.title,
        "Repaired",
      );
      await ok(`architecture/work?revision=${loaded.activeRevision}`);
      // The map has every record once, in the course that counts it.
      const map = await ok("architecture/plan-map"),
        slates = map.courses.flatMap((course) => course.slates);
      assert.ok(
        slates.some(
          ({ id, title }) => id === "plan:R1" && title === "Repaired",
        ),
      );
      assert.equal(new Set(slates.map(({ id }) => id)).size, map.total);
      for (const { name, total, counts, slates } of map.courses)
        assert.deepEqual(
          [counts.reduce((n, { count }) => n + count, 0), slates.length],
          [total, total],
          name,
        );
      // What goes with one is told from both ends, in one way for each.
      for (const { id, ties: count } of slates) {
        const around = await ok(
          `architecture/plan-map?record=${encodeURIComponent(id)}`,
        );
        assert.equal(around.ties.length, count, id);
        for (const tie of around.ties) {
          const back = await ok(
            `architecture/plan-map?record=${encodeURIComponent(tie.id)}`,
          );
          const other = { needs: "neededBy", neededBy: "needs" };
          assert.equal(
            back.ties.find((one) => one.id === id)?.how,
            other[tie.how] ?? tie.how,
            `${id} and ${tie.id}`,
          );
        }
      }
    },
    (root) =>
      writeFile(
        join(root, "source.pym"),
        "flow decide() -> Bool { return true; }",
      ),
  ));

test("a planning record shows its requirement links to code and their state after a re-index", async () => {
  await withStudio(async ({ app, call, ok, root }) => {
    const file = join(root, "total.ts");
    await writeFile(
      file,
      '/** Add "tax" here. */\nexport function total(n: number) { return n + 1; }\n',
    );
    // The first planning write made outside Studio after it starts is
    // announced: Studio serves no one before its watcher holds the state it
    // compares with. A request that may write makes it look before answering.
    const watching = new AbortController();
    const events = await fetch(new URL("/api/events", app.url), {
      headers: { Authorization: "Bearer " + app.token },
      signal: watching.signal,
    });
    const firstPlanning = (async () => {
      let text = "";
      for await (const chunk of events.body.pipeThrough(
        new TextDecoderStream(),
      ))
        for (text += chunk; text.includes("\n"); ) {
          const line = text.slice(0, text.indexOf("\n"));
          text = text.slice(line.length + 1);
          if (JSON.parse(line).kind === "planning") return true;
        }
      return false;
    })();
    await createRequirement({
      root,
      id: "R1",
      title: "Totals",
      trust: "source-only",
    });
    await fetch(new URL("/api/architecture/look", app.url), {
      method: "POST",
      headers: { Authorization: "Bearer " + app.token },
    });
    assert.equal(await firstPlanning, true);
    watching.abort();
    // Design files edited outside Studio (an editor, a checkout, the CLI)
    // reach open screens: Studio loads the folder and announces it. Titles
    // are read from the store alone, never by a checked read, so only
    // Studio's watch of the folder can have loaded an edit.
    const outside = new AbortController();
    const planningEvents = [];
    let heard = () => {};
    const eventStream = await fetch(new URL("/api/events", app.url), {
      headers: { Authorization: "Bearer " + app.token },
      signal: outside.signal,
    });
    void (async () => {
      let text = "";
      for await (const chunk of eventStream.body.pipeThrough(
        new TextDecoderStream(),
      ))
        for (text += chunk; text.includes("\n"); ) {
          const line = text.slice(0, text.indexOf("\n"));
          text = text.slice(line.length + 1);
          const event = JSON.parse(line);
          if (event.kind === "planning") {
            planningEvents.push(event);
            heard();
          }
        }
    })().catch(() => {});
    /** Resolves once more than `count` planning events were heard. */
    const planningAfter = (count) =>
      new Promise((resolve) => {
        heard = () => planningEvents.length > count && resolve();
        heard();
      });
    /** Resolves on a planning event after the first `count` that says what
     * a load of the design folder found (`designFiles`). */
    const designFilesAfter = (count, outcome) =>
      new Promise((resolve) => {
        heard = () =>
          planningEvents.slice(count).some((e) => e.designFiles === outcome) &&
          resolve();
        heard();
      });
    /** Waits, event by event, until `holds` is true of the store. */
    const storeHolds = async (holds) => {
      for (;;) {
        const count = planningEvents.length;
        if (await holds()) return;
        await planningAfter(count);
      }
    };
    const storedTitle = async (id) => {
      const reading = await openArchitectureStore(root, { readOnly: true });
      try {
        return planRecordsReader(
          reading.db,
          () => {
            throw Error("The rows are current");
          },
          storeNativePlan(reading, storeActiveRevisionId(reading)),
        ).record(id)?.title;
      } finally {
        closeArchitectureStore(reading);
      }
    };
    const recordFile = (id) =>
      join(root, ".pymtheg/design/plan/records", id + ".json");
    const original = await readFile(recordFile("R1"), "utf8");
    const retitle = (title) =>
      writeFile(
        recordFile("R1"),
        JSON.stringify({ ...JSON.parse(original), title }, null, 2) + "\n",
      );
    await retitle("Totals from outside");
    await storeHolds(
      async () => (await storedTitle("R1")) === "Totals from outside",
    );
    // A burst of edits ends with the last one loaded.
    for (let i = 1; i <= 20; i++) await retitle(`Totals ${i}`);
    await storeHolds(async () => (await storedTitle("R1")) === "Totals 20");
    // The latest saves say who made them and which records they changed, each
    // as many as the store keeps for it.
    {
      const { items } = (await ok("overview")).history;
      assert.deepEqual(
        [items[0].by, items[0].records],
        [
          "files",
          {
            total: 1,
            counts: { changed: 1 },
            first: [{ id: "R1", title: "Totals 20", change: "changed" }],
          },
        ],
      );
      const store = new DatabaseSync(storagePath(root, "planning"), {
        readOnly: true,
      });
      const kept = store.prepare(
        "SELECT count(*) AS n FROM plan_record_history WHERE checkpoint = ?",
      );
      assert.deepEqual(
        items.map(({ records }) => records.total),
        items.map(({ id }) => kept.get(id).n),
      );
      store.close();
    }
    // Someone was last here when the visit before this one ended: half an
    // hour away begins another, a reload does not.
    {
      const { absenceMs, here, visitAt } = await import(
        "../dist/studio/visit.js"
      );
      const first = visitAt(null, 1000);
      const reload = visitAt(first, 1000 + absenceMs - 1);
      const back = visitAt(reload, reload.seen + absenceMs);
      assert.deepEqual(
        [first.before, reload.before, back.before],
        [null, null, reload.seen],
      );
      assert.equal(visitAt(back, back.seen + 1).before, reload.seen);
      // Kept with the checkout, so another start of Studio knows it.
      const away = await mkdtemp(join(tmpdir(), "pym-visit-"));
      await initializeWorkspace(away);
      const seen = absenceMs,
        now = 3 * absenceMs;
      const file = storagePath(away, "visit");
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify({ seen, before: null }));
      assert.equal(here(away, now), new Date(seen).toISOString());
      assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
        seen: now,
        before: seen,
      });
      // How Studio looks is the person's choice, for every project and every
      // start: the page comes with it.
      const page = async () => {
        const text = await (await fetch(new URL("/", app.url))).text();
        return /<html[^>]*>/.exec(text)[0];
      };
      // Of the project it says a mark, to keep what was typed by, and not where
      // it is.
      assert.match(
        await page(),
        /^<html data-project="[0-9a-f]{16}" lang="en">$/,
      );
      // Another folder put in the place of one is another project, also before
      // either has an ID.
      const { markOf } = await import("../dist/studio/preferences.js");
      const place = await mkdtemp(join(tmpdir(), "pym-place-"));
      const [mark, still] = [await markOf(place), await markOf(place)];
      await rename(place, `${place}-aside`);
      await mkdir(place);
      const next = await markOf(place);
      for (const folder of [place, `${place}-aside`])
        await rm(folder, { recursive: true });
      assert.equal(still, mark);
      assert.notEqual(next, mark);
      const choose = (chosen) => post(app, "preferences", chosen);
      await Promise.all([
        choose({ theme: "dark" }),
        choose({ rail: "folded" }),
      ]);
      assert.equal((await choose({ theme: '"><script>' })).status, 400);
      const chosen = await page();
      assert.ok(chosen.includes('data-theme="dark"'), chosen);
      assert.ok(chosen.includes('data-rail="folded"'), chosen);
      // The address of an editor is free text: none that the page would run is
      // taken, and it cannot leave the place it has in the page.
      const editor = "editor://open?file={file}&line={line}&lt=$&$$";
      for (const address of [
        "javascript:open('{file}')",
        'editor://{file}"onload=x',
        "editor://nowhere",
        "/usr/bin/editor {file}",
      ])
        assert.equal((await choose({ editor: address })).status, 400, address);
      assert.equal((await choose({ editor })).status, 200);
      assert.ok(
        (await page()).includes(
          `data-editor="${editor.replaceAll("&", "&#38;")}"`,
        ),
      );
      for (const [file, path] of [
        ["/home/sam/a b/c#.ts", "/home/sam/a%20b/c%23.ts"],
        ["/home/sam/a\\b/{line}.ts", "/home/sam/a%5Cb/%7Bline%7D.ts"],
        // The page puts the project's folder before the file's own path.
        ["C:\\my shop/src/a.ts", "/C:/my%20shop/src/a.ts"],
      ])
        assert.equal(
          editorHref(editor, file, 7),
          `editor://open?file=${path}&line=7&lt=$&$$`,
        );
      await choose({ editor: "" });
      assert.ok(!(await page()).includes("data-editor"));
      // Settings kept elsewhere and linked here stay a link.
      const settings = join(process.env.PYMTHEG_CONFIG_HOME, "studio.json"),
        elsewhere = join(away, "studio.json");
      await rename(settings, elsewhere);
      await symlink(elsewhere, settings);
      await choose({ rail: "open" });
      assert.ok((await lstat(settings)).isSymbolicLink());
      assert.equal(JSON.parse(await readFile(elsewhere, "utf8")).rail, "open");
      await rm(elsewhere);
      await choose({ rail: "folded" });
      assert.equal(
        JSON.parse(await readFile(elsewhere, "utf8")).rail,
        "folded",
      );
      await rm(settings);
      // A clock set right by a little forgets no visit.
      assert.equal(visitAt(back, back.seen - 2000).before, reload.seen);
      // Who saved is said by the one that saves; "studio" only by Studio's
      // own page, never by default or of a history from another checkout.
      const pym = (...args) => {
        const { status, stdout, stderr } = spawnSync(
          process.execPath,
          [
            fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)),
            ...args,
            "--root",
            away,
          ],
          { encoding: "utf8" },
        );
        assert.equal(status, 0, stdout + stderr);
      };
      const latestOf = async (at) => {
        const planning = await openArchitectureStore(at, { readOnly: true });
        const saves = recentSaves(planning.db, 20, 2);
        closeArchitectureStore(planning);
        return saves;
      };
      const said = async () => {
        const [{ by, records }] = await latestOf(away);
        return [by, records.counts, records.first[0].title];
      };
      const add = (count, name, source) =>
        changePlanVersion({
          root: away,
          noSync: true,
          action: "plan",
          source,
          items: Array.from({ length: count }, (_, i) => ({
            item: name + i,
            title: `${name} ${i}`,
            kind: "requirement",
          })),
        });
      await changePlanVersion({
        root: away,
        noSync: true,
        action: "start",
        id: "v1",
      });
      await add(10, "Old", personInStudio);
      assert.deepEqual(await said(), ["studio", { added: 10 }, "Old 0"]);
      // The plan goes from one document into pages: no old record changed.
      await add(1500, "New");
      assert.deepEqual(await said(), [null, { added: 1500 }, "New 0"]);
      const from = new Date().toISOString();
      // Each kind of change is named, however many there are of another.
      await changePlanVersion({
        root: away,
        noSync: true,
        action: "plan",
        items: ["Old0", "Old1", "Next0", "Next1", "Next2"].map((item) => ({
          item,
          title: `${item} now`,
          kind: "requirement",
        })),
      });
      const [{ records: mixed }] = await latestOf(away);
      assert.deepEqual(
        [mixed.counts, mixed.first.map(({ id }) => id).toSorted()],
        [{ added: 3, changed: 2 }, ["Next0", "Next1", "Old0", "Old1"]],
      );
      pym("link", "requirement", "Q2", "--title", "Asked");
      assert.deepEqual(await said(), ["command", { added: 1 }, "Asked"]);
      pym("plan", "remove", "Q2");
      assert.deepEqual(await said(), ["command", { removed: 1 }, null]);
      const agent = new Client({ name: "saves", version: "1.0" });
      await agent.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [
            fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)),
            "mcp",
            away,
          ],
          stderr: "ignore",
        }),
      );
      await agent.callTool({
        name: "requirement_links",
        arguments: { action: "requirement", id: "Q3", title: "By an agent" },
      });
      // Its server says that it is there, and that it was once it has left.
      const isHere = () =>
        agentsHere(away).map(({ name, isOn }) => [name, isOn]);
      assert.deepEqual(isHere(), [["saves", true]]);
      await agent.close();
      assert.deepEqual(isHere(), [["saves", false]]);
      assert.deepEqual(await said(), ["agent", { added: 1 }, "By an agent"]);
      // What a time did to each record, once: also one that was changed back,
      // and one that came and went.
      await changePlanVersion({
        root: away,
        noSync: true,
        action: "plan",
        items: [{ item: "Old0", title: "Old 0", kind: "requirement" }],
      });
      // An answer is told by its question, and not again by the decision.
      const { askQuestion, answerQuestion } = await import(
        "../dist/architecture/questions-change.js"
      );
      const { question } = await askQuestion({
        root: away,
        noSync: true,
        by: { name: "Claude", is: "agent" },
        ask: { title: "How often?", situation: "" },
      });
      await answerQuestion({
        root: away,
        noSync: true,
        question,
        by: { name: "Sam", is: "person" },
        reply: { words: "Hourly" },
      });
      const { planChanges } = await import(
        "../dist/architecture/plan-changes.js"
      );
      const planning = await openArchitectureStore(away, { readOnly: true });
      const { items: since, counts } = planChanges(planning.db, {
        since: from,
      });
      assert.deepEqual(counts, {
        ...{ new: 5, changed: 1, back: 1, gone: 0, passed: 1 },
        isMore: false,
      });
      assert.deepEqual(
        since.map(({ id, change, times, title }) =>
          id === "Q2"
            ? `${title} ${change} ${times}`
            : `${id} ${change} ${times}`,
        ),
        [
          `${question} new 2`,
          "Old0 back 2",
          "Q3 new 1",
          "Asked passed 2",
          ...["Next2 new 1", "Next1 new 1", "Next0 new 1", "Old1 changed 1"],
        ],
      );
      assert.deepEqual(
        [since.at(-1).was.title, since.at(-1).now.title],
        ["Old 1", "Old1 now"],
      );
      assert.deepEqual(since[0].answer, { title: "Hourly", by: "Sam" });
      // Nothing saved since is counted as nothing, and not as not known.
      // Or no lines, the same count and the first by name.
      const few = planChanges(planning.db, { since: from, first: 1 });
      assert.deepEqual(
        [few.items, few.first.map(({ id }) => id), few.counts],
        [[], [since[0].id], counts],
      );
      const { counts: later } = planChanges(planning.db, {
        since: "9999-01-01T00:00:00.000Z",
      });
      assert.equal(later.changed, 0);
      // One record: what the time did to it, the plan before that, and each
      // of its changes, also from before.
      const { recordHistoryOf } = await import(
          "../dist/architecture/plan-changes.js"
        ),
        { takenBack } = await import("../dist/architecture/plan-compared.js");
      const old = recordHistoryOf(planning.db, "Old0", { since: from });
      assert.deepEqual(
        [old.change.change, old.steps.map(({ change }) => change)],
        ["back", ["changed", "changed", "new"]],
      );
      assert.equal(old.before, old.steps[1].before);
      assert.equal(old.steps[0].was.title, "Old0 now");
      // What going back there would do is seen by comparing the two versions,
      // and before it is refused which the open one still plans.
      const { gone, inUse, active, ...undone } = await takenBack(
        planning,
        old.before,
      );
      assert.deepEqual(undone, { changed: 1, back: 0, documents: 0 });
      assert.equal(gone.count, 6);
      assert.ok(gone.first.some(({ id }) => id === "plan:Next0"));
      assert.ok(inUse.some(({ id }) => id === "Next0"));
      // Of a catalogue's type of the same name nothing is asked.
      const { usesOf } = await import(
        "../dist/architecture/planning-integrity.js"
      );
      assert.deepEqual(
        usesOf(planning.db, ["type:Next0", "plan:Next0"]).map(({ id }) => id),
        ["plan:Next0"],
      );
      const same = await takenBack(planning, active);
      assert.deepEqual([same.changed, same.back, same.gone.count], [0, 0, 0]);
      assert.equal(await takenBack(planning, "none"), undefined);
      // Many that one save changed are one line, and read when it is opened.
      const whole = planChanges(planning.db, {}),
        many = whole.items.find((one) => one.is === "many");
      assert.deepEqual([many.count, many.isMore], [1000, true]);
      const opened = planChanges(planning.db, { save: many.save }),
        goesOn = planChanges(planning.db, {
          save: many.save,
          after: opened.next,
        });
      closeArchitectureStore(planning);
      assert.equal(
        new Set([...opened.items, ...goesOn.items].map(({ id }) => id)).size,
        80,
      );
      const colleague = await mkdtemp(join(tmpdir(), "pym-imported-"));
      await initializeWorkspace(colleague);
      const theirs = await openArchitectureStore(away, { readOnly: true }),
        ours = await openArchitectureStore(colleague);
      await importStoreHistory(ours, exportStoreHistory(theirs), null);
      closeArchitectureStore(theirs);
      closeArchitectureStore(ours);
      assert.deepEqual(
        [...new Set((await latestOf(colleague)).map(({ by }) => by))],
        [null],
      );
      await rm(colleague, { recursive: true, force: true });
      await rm(away, { recursive: true, force: true });
    }
    // The first read after an edit holds it, however late its notice comes.
    for (let i = 0; i < 10; i++) {
      await ok("overview");
      const title = i === 9 ? "Totals 20" : `At once ${i}`;
      await retitle(title);
      await ok(i % 2 ? "overview" : "architecture?summary=1&load=1");
      assert.equal(await storedTitle("R1"), title);
    }
    // The design folder replaced (moved aside and copied back, as a branch
    // switch or a restore does): the watch follows the folder now at its
    // path, so an edit made in it is still loaded.
    {
      const design = join(root, ".pymtheg/design"),
        aside = design + "-aside";
      await rename(design, aside);
      await cp(aside, design, { recursive: true });
      await rm(aside, { recursive: true, force: true });
      await retitle("Totals after the replace");
      await storeHolds(
        async () => (await storedTitle("R1")) === "Totals after the replace",
      );
      await retitle("Totals 20");
      await storeHolds(async () => (await storedTitle("R1")) === "Totals 20");
    }
    // A write takes the watch's word for the files it leaves alone, and
    // looks at its own itself. Here the watch misses every change: one to
    // another record stays on disk until the next full check loads it; one to
    // the record being written is loaded first, and the write refused or made
    // on top of it; a file that changes again meanwhile refuses the write.
    {
      const { vouchForReads, vouchedChecks } = await import(
        "../dist/architecture/design-vouch.js"
      );
      const { loadDesignText } = await import(
        "../dist/architecture/design-load.js"
      );
      const { loadDesignTextForRead } = await import(
        "../dist/architecture/design-read.js"
      );
      const { folderIdentity } = await import("../dist/shared/file-stat.js");
      const { planItemDetail } = await import(
        "../dist/architecture/plan-item-reads.js"
      );
      const deaf = await realpath(await mkdtemp(join(tmpdir(), "pym-deaf-")));
      const plan = (item) =>
        changePlanVersion({ root: deaf, action: "plan", items: [item] });
      const file = (path) => join(deaf, ".pymtheg/design", path);
      const outside = async (path, from, to) => {
        const text = await readFile(file(path), "utf8");
        assert.ok(text.includes(from), text);
        await writeFile(file(path), text.replace(from, to));
      };
      await changePlanVersion({ root: deaf, action: "start", id: "v1" });
      for (const item of ["R1", "R2"]) await plan({ item, title: item + " a" });
      let checked = () => {};
      const word = () => {
        checked();
        return {
          notices: 0,
          recursive: true,
          folders: new Map([["", folderIdentity(file(""))]]),
        };
      };
      const withdraw = vouchForReads(deaf, word, word, async () => true);
      try {
        await loadDesignTextForRead(deaf);
        const checks = vouchedChecks(deaf);
        const { contentHash } = await planItemDetail({
          root: deaf,
          item: "R2",
        });
        await outside("plan/records/R2.json", "R2 a", "R2 outside");
        await plan({ item: "R1", title: "R1 b" });
        await plan({ item: "R1", title: "R1 c" });
        assert.equal(vouchedChecks(deaf), checks);
        await assert.rejects(
          plan({ item: "R2", title: "R2 b", expectedHash: contentHash }),
          { code: "record-conflict" },
        );
        assert.equal(vouchedChecks(deaf), checks + 1);
        assert.match(
          await readFile(file("plan/records/R2.json"), "utf8"),
          /R2 outside/,
        );
        // Another record's change alone waits for the next full check.
        await outside("plan/records/R2.json", "R2 outside", "R2 again");
        await plan({ item: "R1", title: "R1 d" });
        await loadDesignText(deaf);
        for (const [item, title] of [
          ["R1", "R1 d"],
          ["R2", "R2 again"],
        ])
          assert.equal(
            (await planItemDetail({ root: deaf, item })).title,
            title,
          );
        // A version's file too; and once the full check is made, it changes
        // again: refused, the file as it was left.
        const entry = "versions/v1/entries/R1.json";
        await plan({ item: "R1", group: "One" });
        await outside(entry, '"One"', '"Two"');
        // The watch is asked as a full check starts, and as it ends.
        const before = vouchedChecks(deaf);
        let asked = 0;
        checked = () => {
          if (vouchedChecks(deaf) === before || ++asked < 2) return;
          checked = () => {};
          writeFileSync(
            file(entry),
            readFileSync(file(entry), "utf8").replace('"Two"', '"Three"'),
          );
        };
        await assert.rejects(plan({ item: "R1", group: "Four" }), {
          code: "record-conflict",
        });
        assert.match(await readFile(file(entry), "utf8"), /"Three"/);
        // A finish writes into a dropped entry too (the status its record
        // had): one changed meanwhile is loaded first, and both are kept.
        await loadDesignText(deaf);
        await changePlanVersion({
          root: deaf,
          action: "drop",
          item: "R2",
          reason: "Not now",
        });
        const dropped = "versions/v1/entries/R2.json";
        await outside(dropped, "Not now", "Not wanted");
        await changePlanVersion({
          root: deaf,
          action: "finish",
          next: { id: "v2" },
          rest: "drop",
        });
        const { reason, baseline } = JSON.parse(
          await readFile(file(dropped), "utf8"),
        );
        assert.deepEqual(
          [reason, baseline],
          ["Not wanted", { status: "proposed" }],
        );
        // Where the store cannot tell its own files from the folder's, the
        // whole folder is checked: in a fresh clone, whose store was built
        // from the folder, and where two names sort one way in the store and
        // another in the folder. What is said to be saved is on disk, beside
        // the change nobody heard of.
        for (const names of [[], ["設計😀.md", "設計（案）.md"]]) {
          const clone = await realpath(
            await mkdtemp(join(tmpdir(), "pym-clone-")),
          );
          const design = join(clone, ".pymtheg/design");
          const record = (id) => join(design, "plan/records", id + ".json");
          await cp(file(""), design, { recursive: true });
          await mkdir(join(design, "documents"), { recursive: true });
          for (const name of names)
            await writeFile(join(design, "documents", name), "# A\n");
          await loadDesignTextForRead(clone);
          const add = (item) =>
            changePlanVersion({
              root: clone,
              action: "plan",
              items: [{ item, title: item }],
            });
          if (names.length) await add("R8");
          const silent = () => ({
            notices: 0,
            recursive: true,
            folders: new Map([["", folderIdentity(design)]]),
          });
          const end = vouchForReads(clone, silent, silent, async () => true);
          try {
            await loadDesignTextForRead(clone);
            const text = await readFile(record("R2"), "utf8");
            assert.ok(text.includes("R2 again"));
            await writeFile(
              record("R2"),
              text.replace("R2 again", "R2 unheard"),
            );
            await add("R9");
            assert.match(await readFile(record("R9"), "utf8"), /"R9"/);
            assert.match(await readFile(record("R2"), "utf8"), /R2 unheard/);
            assert.equal(
              (await planItemDetail({ root: clone, item: "R2" })).title,
              "R2 unheard",
            );
          } finally {
            end();
            await rm(clone, { recursive: true, force: true });
          }
        }
      } finally {
        withdraw();
        await rm(deaf, { recursive: true, force: true });
      }
    }
    // A record saved in Studio: the watch takes the save's own notices as
    // no change; the save takes the vouch there is, checking its own files
    // alone, and carries it to the folder it wrote (design-vouch.ts). The
    // read after it is vouched, and past that vouch's lifetime renews it;
    // and the saved file then edited outside is loaded.
    {
      const { designCaughtUp } = await import("../dist/studio/design-watch.js");
      const {
        renewalEnded,
        setVouchClock,
        vouchLifetimeMs,
        vouchedChecks,
        vouchedReads,
      } = await import("../dist/architecture/design-vouch.js");
      let now = 0;
      const restoreClock = setVouchClock(() => now);
      try {
        await designCaughtUp(app.design);
        while (app.design.loading) await app.design.loading;
        await ok("overview");
        const head = (await ok("architecture")).index.id;
        const r1 = await ok(
          `architecture/record?revision=${head}&id=plan%3AR1`,
        );
        const checks = () => vouchedChecks(app.service.root),
          reads = () => vouchedReads(app.service.root);
        // Opening the graph uses the same verified folder as the overview.
        const beforeGraph = reads();
        await ok("code-graph/plan-level", {
          level: { type: "folder", dir: "", nodes: ["total.ts"] },
        });
        assert.ok(reads() > beforeGraph);
        const [checked, vouchedFor] = [checks(), reads()];
        now = vouchLifetimeMs - 1;
        await ok("architecture/plan", {
          revision: head,
          label: "Retitle R1 in Studio",
          target: { document: r1.entity.document, originalId: "R1" },
          item: { ...r1.data, title: "Saved in Studio" },
          answer: "saved",
        });
        assert.equal(checks(), checked);
        now = vouchLifetimeMs + 1;
        await ok("overview");
        assert.deepEqual([checks(), reads() > vouchedFor], [checked + 1, true]);
        assert.equal(await storedTitle("R1"), "Saved in Studio");
        const { items, since } = (await ok("overview")).history;
        const [latest] = items;
        // Nobody was here before this visit.
        assert.equal(since, null);
        assert.deepEqual(
          [latest.by, latest.records.first[0].title],
          ["studio", "Saved in Studio"],
        );
        await renewalEnded(app.service.root);
        now = 2 * vouchLifetimeMs - 1;
        await ok("overview");
        assert.equal(checks(), checked + 1);
        // A start-up load running many times the vouch's lifetime (100k
        // records) tells what it read of the folder as soon as it has: the
        // folder's stat keys are checked against that alongside it, and its
        // vouch is dated from that check's start. The read that waited for
        // the load checks nothing more, until twice a lifetime after that
        // check began. (Told only when no file was modified within the
        // racy window as it was read.)
        {
          const { shareReadCheck, loadDesignTextForRead } = await import(
            "../dist/architecture/design-read.js"
          );
          const { folderStats, noManifest, scanDesignFolder, stateDigest } =
            await import("../dist/architecture/design-folder.js");
          const { vouchChecksAlongside } = await import(
            "../dist/architecture/design-vouch.js"
          );
          const at = app.service.root;
          await until(async () => (await folderStats(at)) !== null);
          const folder = {
            digest: stateDigest(scanDesignFolder(at, noManifest(), false)),
            stats: await folderStats(at),
          };
          const ran = vouchChecksAlongside(at);
          let finish;
          const shared = shareReadCheck(at, (read) => {
            read(folder);
            return new Promise((done) => (finish = done));
          });
          now += 3 * vouchLifetimeMs;
          const waited = loadDesignTextForRead(at);
          await until(() => vouchChecksAlongside(at) > ran);
          finish({ result: "current", folders: [""] });
          assert.deepEqual(
            [await shared, await waited, checks()],
            ["current", "current", checked + 2],
          );
          now += 2 * vouchLifetimeMs;
          await ok("overview");
          assert.equal(checks(), checked + 3);
        }
        // A folder moved in whole is noticed before its watch is set, and no
        // read is vouched for while a walk sets its watches: not while the
        // walk is held at the folder, nor after a full check that ended with
        // the walk held at a folder below it, edited unwatched since. (One
        // watch of the whole tree makes no such walk.)
        if (!app.design.watch.recursive) {
          const { watchWalkHooks } = await import("../dist/graph/watch.js");
          const documents = join(root, ".pymtheg/design/documents");
          await mkdir(documents, { recursive: true });
          while (app.design.loading) await app.design.loading;
          await ok("overview");
          const moved = join(root, "moved-notes");
          await mkdir(join(moved, "deep"), { recursive: true });
          await writeFile(join(moved, "a.md"), "Moved in\n");
          await writeFile(join(moved, "deep/b.md"), "Deep\n");
          const watched = join(app.service.root, ".pymtheg/design");
          const gates = new Map();
          const gate = (path) => {
            const g = {};
            g.held = new Promise((done) => (g.release = done));
            g.reached = new Promise((done) => (g.reach = done));
            gates.set(path, g);
            return g;
          };
          const top = gate("documents/moved-notes"),
            below = gate("documents/moved-notes/deep");
          watchWalkHooks.set(watched, async (path) => {
            const g = gates.get(path);
            if (!g) return;
            g.reach();
            await g.held;
          });
          const spared = reads();
          try {
            await rename(moved, join(documents, "moved-notes"));
            await top.reached;
            await ok("overview");
            assert.equal(reads(), spared);
            top.release();
            await below.reached;
            now += vouchLifetimeMs;
            await ok("overview");
            await writeFile(
              join(documents, "moved-notes/deep/b.md"),
              "Edited unwatched\n",
            );
            await ok("overview");
            assert.equal(reads(), spared);
          } finally {
            watchWalkHooks.delete(watched);
            for (const g of gates.values()) g.release();
          }
        }
        // Another process's save since leaves the store holding another
        // folder: Studio's saved file is no longer its own, so a notice of
        // it counts, though the file still holds what Studio wrote.
        const { ownNotice } = await import(
          "../dist/architecture/design-vouch.js"
        );
        const codeLinks = new URL(
          "../dist/architecture/code-links.js",
          import.meta.url,
        ).href;
        const other = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { createRequirement } from ${JSON.stringify(codeLinks)}; await createRequirement({ root: ${JSON.stringify(root)}, id: "R2", title: "Another writer", trust: "source-only" });`,
          ],
          { encoding: "utf8" },
        );
        assert.equal(other.status, 0, other.stderr);
        assert.equal(
          ownNotice(app.service.root, "plan/records/R1.json", () => {}),
          false,
        );
        await retitle("Edited after the save");
        await storeHolds(
          async () => (await storedTitle("R1")) === "Edited after the save",
        );
      } finally {
        restoreClock();
      }
      await retitle("Totals 20");
      await storeHolds(async () => (await storedTitle("R1")) === "Totals 20");
    }
    // A file that does not parse mid-edit loads nothing: the store keeps the
    // last design it held, and the screens, told of the refusal, show that
    // one and read why. Nothing is saved meanwhile.
    // Undoing the edit (the same bytes again) changes no store, and is
    // announced too, so the error clears.
    const good = await readFile(recordFile("R1"));
    const before = planningEvents.length;
    await writeFile(recordFile("R1"), "{ unfinished");
    await designFilesAfter(before, "refused");
    const lastPlan = () => ok("last-plan");
    const refusal = (await lastPlan()).refused;
    assert.match(refusal, /R1\.json is not valid JSON/);
    assert.ok((await lastPlan()).shown);
    assert.equal((await ok("overview")).errors.design, undefined);
    assert.ok(
      (await ok("architecture/plan-list?view=all")).items.some(
        ({ name }) => name === "Totals 20",
      ),
    );
    assert.equal(
      (
        await call("plan-versions", {
          action: "plan",
          items: [{ item: "R1", group: "late" }],
        })
      ).status,
      409,
    );
    // A Studio started on it starts, and its first read reports the same.
    const refusedAtStart = await startStudio({ path: root });
    try {
      await refusedAtStart.designLoaded;
      const first = await fetch(new URL("/api/last-plan", refusedAtStart.url), {
        headers: { Authorization: "Bearer " + refusedAtStart.token },
      });
      assert.equal(first.status, 200);
      assert.equal((await first.json()).refused, refusal);
    } finally {
      await refusedAtStart.close();
    }
    assert.equal(await storedTitle("R1"), "Totals 20");
    assert.equal((await lastPlan()).refused, refusal);
    // Every answer says so itself, whether or not an event comes.
    const saidBeside = async () => {
      const answer = await fetch(
        new URL("/api/architecture/plan-list?view=all", app.url),
        { headers: { Authorization: "Bearer " + app.token } },
      );
      const said = answer.headers.get("x-pymtheg-last-plan");
      return JSON.parse(decodeURIComponent(said)).at(-1);
    };
    assert.equal(await saidBeside(), refusal);
    // Of a later release: there is nothing to mend, and the page says so.
    const formatFile = join(root, ".pymtheg/design/format.json");
    assert.equal((await lastPlan()).isLater, false);
    await writeFile(formatFile, '{ "format": 2 }');
    const tooNew = await lastPlan();
    assert.deepEqual(
      [tooNew.isLater, tooNew.shown, tooNew.refused],
      [
        true,
        true,
        "This plan needs a later Pymtheg. Upgrade with pymtheg upgrade; nothing was changed.",
      ],
    );
    await rm(formatFile);
    assert.equal((await lastPlan()).refused, refusal);
    const stranger = await fetch(new URL("/api/last-plan", app.url));
    assert.equal(stranger.status, 401);
    assert.equal(stranger.headers.get("x-pymtheg-last-plan"), null);
    const undone = planningEvents.length;
    await writeFile(recordFile("R1"), good);
    await designFilesAfter(undone, "loaded");
    assert.equal((await lastPlan()).refused, null);
    assert.equal(await saidBeside(), null);
    // Also when no load here saw the edit: a screen may have read it.
    const unseen = planningEvents.length;
    await writeFile(recordFile("R1"), good);
    await designFilesAfter(unseen, "loaded");
    await writeFile(recordFile("R1"), original);
    await storeHolds(async () => (await storedTitle("R1")) === "Totals");
    // A record deleted outside Studio, as a checkout deletes it (its file
    // and its line in the plan's order), is removed; its file alone leaves
    // the plan inconsistent, which the screens told of report.
    await createRequirement({
      root,
      id: "R9",
      title: "Removed outside",
      trust: "source-only",
    });
    await storeHolds(
      async () => (await storedTitle("R9")) === "Removed outside",
    );
    const beforeRemoval = planningEvents.length;
    await rm(recordFile("R9"));
    await designFilesAfter(beforeRemoval, "refused");
    assert.match(
      (await lastPlan()).refused,
      /plan\/order names R9 but plan\/records\/R9\.json is missing/,
    );
    assert.equal(await storedTitle("R9"), "Removed outside");
    const order = join(root, ".pymtheg/design/plan/order");
    await writeFile(
      order,
      (await readFile(order, "utf8")).replace(/^R9\n/m, ""),
    );
    await storeHolds(async () => (await storedTitle("R9")) === undefined);
    // Reads take the watch's word that the folder is unchanged since a
    // checked read; a design folder replaced whole, which the old folder's
    // watch does not see, is checked and loaded by the next read.
    await ok("overview");
    await ok("overview");
    const designFolder = join(root, ".pymtheg/design");
    const replacement = join(root, "design-replacement");
    await cp(designFolder, replacement, { recursive: true });
    await writeFile(
      join(replacement, "plan/records/R1.json"),
      JSON.stringify(
        { ...JSON.parse(original), title: "Replaced whole" },
        null,
        2,
      ) + "\n",
    );
    await rename(designFolder, designFolder + "-before");
    await rename(replacement, designFolder);
    await ok("overview");
    assert.equal(await storedTitle("R1"), "Replaced whole");
    // No watch follows it there: the next read checks it in full again.
    await writeFile(
      join(designFolder, "plan/records/R1.json"),
      JSON.stringify(
        { ...JSON.parse(original), title: "Replaced again" },
        null,
        2,
      ) + "\n",
    );
    await ok("overview");
    assert.equal(await storedTitle("R1"), "Replaced again");
    await rm(designFolder, { recursive: true, force: true });
    await rename(designFolder + "-before", designFolder);
    await ok("overview");
    assert.equal(await storedTitle("R1"), "Totals");
    // The design lock, held by another connection, keeps its order when a
    // queued waiter stops: A polls it, B queues and stops, C queues behind
    // A (it does not poll beside it), and A has it before C.
    const { withDesignLock, designLockWaiters, designLockWaited } =
      await import("../dist/architecture/design-lock.js");
    const lockHolder = new DatabaseSync(
      join(dirname(storagePath(root, "planning")), "design.lock"),
    );
    lockHolder.exec("BEGIN IMMEDIATE");
    const lockOrder = [];
    const a = withDesignLock(root, async () => lockOrder.push("A"));
    await designLockWaited(root, (w) => w.polling === 1);
    const stopB = new AbortController();
    const b = withDesignLock(
      root,
      async () => lockOrder.push("B"),
      stopB.signal,
    );
    await designLockWaited(root, (w) => w.queued === 1);
    stopB.abort();
    await assert.rejects(b);
    const c = withDesignLock(root, async () => lockOrder.push("C"));
    await designLockWaited(root, (w) => w.queued + w.polling === 2);
    assert.deepEqual(designLockWaiters(root), { queued: 1, polling: 1 });
    lockHolder.exec("ROLLBACK");
    await Promise.all([a, c]);
    assert.deepEqual(lockOrder, ["A", "C"]);
    // Closing Studio ends a load waiting for the design lock another
    // process holds, and starts no other: a second Studio's load waits
    // (both Studios' loads are waiting, as the lock says), the planning
    // store changes meanwhile, and the second Studio closes.
    const second = await startStudio({ path: root });
    await second.designLoaded;
    // Its watch's first load may still be telling its screens, by a read: held
    // up with the lock, that read and a page's would be one wait, not two.
    await until(() => !app.design.loading && !second.design.loading);
    const headBefore = await architectureHead(app.service.architecture);
    let closing;
    try {
      lockHolder.exec("BEGIN IMMEDIATE");
      await retitle("Held");
      await designLockWaited(root, (w) => w.queued + w.polling === 2);
      const touch = new DatabaseSync(storagePath(root, "planning"));
      touch.exec("INSERT INTO meta VALUES ('test-touch', '1')");
      touch.exec("DELETE FROM meta WHERE key = 'test-touch'");
      touch.close();
      // Writes waiting for that lock are told why they were not made, also
      // when closing has come to its end before their answers are ready.
      const link = "link:closing";
      let answered = false;
      const writes = Object.entries({
        plan: {
          revision: headBefore,
          label: "Closing",
          item: { ...newPlanItem("closing"), title: "Closing", owner: "a" },
        },
        "code-links/add": { record: "plan:R1", selector: "closing" },
        "code-links/remove": { link },
        "code-links/refresh": { link },
      }).map(async ([name, data]) => {
        const response = await post(second, `architecture/${name}`, data);
        answered = true;
        return [name, response.status, (await response.json()).error];
      });
      const refused = Promise.all(writes);
      // A page's reads of the edited design wait for it too, and end with it.
      const reads = Promise.allSettled(
        ["overview", "architecture", "architecture/entities"].map((path) =>
          fetch(new URL(`/api/${path}`, second.url), {
            headers: { Authorization: `Bearer ${second.token}` },
          }),
        ),
      );
      refused.catch(() => (answered = true));
      await until(() => {
        const { queued, polling } = designLockWaiters(root);
        // The reads share one wait.
        return answered || queued + polling === 3 + writes.length;
      });
      assert.equal(answered, false);
      const { planning } = second.design;
      const open = second.service;
      planning.looking = planning.looking.then(async () => {
        await until(
          () => open.closed && !open.architecture.architectureJobs.size,
        );
        for (let turn = 0; turn < 100; turn++)
          await new Promise((resolve) => setImmediate(resolve));
      });
      closing = second.close();
      for (const [name, status, error] of await refused) {
        assert.equal(status, 409, `${name}: ${error}`);
        assert.match(error, /cancelled/, name);
      }
      await Promise.all([closing, reads]);
      // Only the first Studio's load waits still.
      await designLockWaited(root, (w) => w.queued + w.polling === 1);
    } finally {
      await (closing ?? second.close());
      lockHolder.exec("ROLLBACK");
      lockHolder.close();
    }
    await storeHolds(async () => (await storedTitle("R1")) === "Held");
    // A Studio started while the folder holds an edit not yet loaded loads
    // it at start, waiting for the design lock as any load does; a second
    // started then shares that load. Each closes while the lock is still
    // held: the second stops waiting for the shared load, and the first's
    // load stops waiting for the lock. In another Studio, a read arriving
    // while its start-up load waits takes that load's outcome, and no second
    // check runs.
    const { loadDesignTextForRead } = await import(
      "../dist/architecture/design-read.js"
    );
    const { vouchedChecks, setVouchClock } = await import(
      "../dist/architecture/design-vouch.js"
    );
    const startLock = new DatabaseSync(
      join(dirname(storagePath(root, "planning")), "design.lock"),
    );
    startLock.exec("BEGIN IMMEDIATE");
    await retitle("At start");
    await designLockWaited(root, (w) => w.queued + w.polling === 1);
    const firstAtStart = await startStudio({ path: root });
    await designLockWaited(root, (w) => w.queued + w.polling === 2);
    const secondAtStart = await startStudio({ path: root });
    // A write whose answer never comes does not hold the closing.
    secondAtStart.design.planning.looking = new Promise(() => {});
    const unanswered = assert.rejects(
      post(secondAtStart, "architecture/plan", {}),
    );
    await until(() => secondAtStart.design.planning.writes === 1);
    await secondAtStart.close();
    await secondAtStart.designLoaded;
    await unanswered;
    await firstAtStart.close();
    await firstAtStart.designLoaded;
    const waiters = designLockWaiters(root);
    assert.equal(waiters.queued + waiters.polling, 1);
    // On a stopped clock, so the shared load is never too old to take.
    const restoreClock = setVouchClock(() => 0);
    const warm = await startStudio({ path: root });
    try {
      await designLockWaited(root, (w) => w.queued + w.polling === 2);
      const read = loadDesignTextForRead(warm.service.root);
      startLock.exec("ROLLBACK");
      await read;
      await warm.designLoaded;
      assert.equal(vouchedChecks(warm.service.root), 1);
      assert.equal(await storedTitle("R1"), "At start");
    } finally {
      await warm.close();
      startLock.close();
      restoreClock();
    }
    await writeFile(recordFile("R1"), original);
    await storeHolds(async () => (await storedTitle("R1")) === "Totals");
    // A port already in use leaves no watch behind.
    const watches = () =>
      process.getActiveResourcesInfo().filter((r) => r === "FSEventWrap")
        .length;
    const watchesBefore = watches();
    await assert.rejects(
      startStudio({
        path: root,
        port: Number(new URL(app.url).port),
        autoSync: true,
      }),
      /EADDRINUSE/,
    );
    assert.equal(watches(), watchesBefore);
    outside.abort();
    // Before any code index exists the record simply has no linked code.
    assert.deepEqual(
      (await ok("architecture/code-links?record=plan:R1")).links,
      [],
    );
    const indexStatus = "code-graph/status?only=exists";
    assert.deepEqual(await ok(indexStatus), { indexExists: false });
    // An unreadable index is an error. A newly created file is not ready yet.
    const indexPath = storagePath(root, "graph", true);
    await writeFile(indexPath, "not a database");
    assert.equal((await call(indexStatus)).status, 500);
    await writeFile(indexPath, "");
    assert.equal((await ok("code-graph/status")).indexExists, false);
    assert.deepEqual(await ok(indexStatus), { indexExists: false });
    // Re-index from Studio: one run, followed until it reports done.
    const reindex = async () => {
      let run = await ok("code-index", {});
      while (run.state === "running") run = await ok("code-index");
      assert.equal(run.state, "complete", JSON.stringify(run));
      return run;
    };
    const indexed = await reindex();
    assert.equal(indexed.counts.files, 1);
    assert.deepEqual(await ok(indexStatus), { indexExists: true });
    assert.deepEqual((await ok("code-graph/status")).counts, indexed.counts);
    assert.ok(Number.isSafeInteger(indexed.completedRevision));
    // With no code link, Needs attention makes no code checks (nothing to
    // check, no record with code for drift) and takes no kept answer's key:
    // no graph is read for them.
    const { codeAttentionHooks } = await import(
      "../dist/studio/code-attention.js"
    );
    const needsAttention = async () =>
      (
        await ok(
          "architecture/work?limit=1000&revision=" +
            (await ok("architecture")).index.id,
        )
      ).items;
    let madeBefore = codeAttentionHooks.made;
    const keyedBefore = codeAttentionHooks.keyed;
    assert.deepEqual(
      (await needsAttention()).filter((i) =>
        ["linked-code", "plan-drift"].includes(i.kind),
      ),
      [],
    );
    assert.equal(codeAttentionHooks.made, madeBefore);
    assert.equal(codeAttentionHooks.keyed, keyedBefore);
    // Link from Studio: find the declaration in the code graph, link the hit.
    const declarations = await ok("code-graph/search?text=total");
    assert.ok(declarations.every((h) => h.node.type === "symbol"));
    const hit = declarations.find((h) => h.name === "total");
    // A name with its path, as the list shows it, in either spelling.
    for (const typed of ["total.total", "total::total", "total total"])
      assert.equal(
        (await ok("search?in=code&q=" + encodeURIComponent(typed))).items.find(
          (h) => h.exact,
        )?.id,
        hit.node.id,
      );
    // Its place, as it is copied or with the end of its path, and its ID name
    // it as well. Where nothing is declared it is the file, and no file has a
    // line 0.
    const [{ at }] = await ok(
      "code-graph/search?scope=selector&text=" + hit.node.id,
    );
    const pasted = async (typed) =>
      (await ok("search?in=code&q=" + encodeURIComponent(typed))).items.map(
        ({ id, file, exact }) => [id ?? file, exact],
      );
    assert.match(at, /^total\.ts:\d+:\d+$/);
    for (const typed of [at, at.replace(/:\d+$/, ""), hit.node.id])
      assert.deepEqual(await pasted(typed), [[hit.node.id, true]], typed);
    assert.deepEqual(await pasted("total.ts:9999"), [["total.ts", true]]);
    assert.deepEqual(await pasted("total.ts:0"), []);
    // After a miss, what is called nearly so.
    assert.deepEqual(
      (await ok("search?in=code&q=old.total")).items.map((h) => [
        h.id,
        h.similar,
      ]),
      [[hit.node.id, true]],
    );
    // The search over everything: the ID, the declaration and its file.
    const found = async (kind, q) => ok(`search?in=${kind}&q=${q}`);
    assert.equal((await found("records", "r1")).items[0].id, "plan:R1");
    const inCode = await found("code", "TOTAL");
    assert.equal(inCode.index, "current");
    assert.deepEqual(
      inCode.items.filter((h) => !h.text).map((h) => h.id ?? h.file),
      ["total.ts", hit.node.id],
    );
    const quoted = await ok("code-graph/search?scope=notes&text=x%22");
    assert.deepEqual(
      quoted.map((h) => h.node),
      [hit.node],
    );
    assert.equal(
      (
        await ok("architecture/code-links/add", {
          record: "R1",
          selector: hit.node.id,
        })
      ).status,
      "created",
    );
    // A link added: the next read makes the code checks.
    madeBefore = codeAttentionHooks.made;
    await needsAttention();
    assert.equal(codeAttentionHooks.made, madeBefore + 1);
    const shown = await ok("architecture/code-links?record=plan:R1");
    assert.deepEqual(
      shown.links.map((l) => [l.name, l.path, l.state, l.recordChanged]),
      [["total", "total.ts", "ok", false]],
    );
    // A code item linked to the code shows built at the head; an earlier
    // revision shows the status it stored, as MCP's reads do.
    await ok("architecture/plan", {
      revision: (await ok("architecture")).index.id,
      label: "Plan total",
      item: { ...newPlanItem("F1"), kind: "function", title: "total" },
    });
    const { title } = await ok("architecture/code-links/add", {
      record: "F1",
      selector: hit.node.id,
    });
    assert.equal(title, "total");
    const linkedAt = (await ok("architecture")).index.id;
    const shownF1 = async (revision) =>
      (
        await ok(
          "architecture/records-page?kind=function" +
            (revision ? "&revision=" + revision : ""),
        )
      ).items.find((r) => r.id === "plan:F1").status;
    assert.equal(await shownF1(linkedAt), "built");
    const linkOfR1 = async () =>
      (await ok("architecture/code-links?record=plan:R1")).links[0];
    // Accepting the record changes where it is in its life, not what it
    // says: its links are not marked for review.
    const accepting = (await ok("architecture")).index.id;
    const toAccept = await ok(
      "architecture/record?revision=" + accepting + "&id=plan:R1",
    );
    await ok("architecture/plan", {
      revision: accepting,
      label: "Accept",
      target: { document: toAccept.entity.document, originalId: "R1" },
      item: { ...toAccept.data, status: "accepted" },
    });
    const acceptedAt = (await ok("architecture")).index.id;
    assert.deepEqual(
      [await shownF1(linkedAt), await shownF1(acceptedAt), await shownF1()],
      ["proposed", "built", "built"],
    );
    assert.deepEqual(
      [
        await ok("architecture/code-status?revision=" + linkedAt),
        (await ok("architecture/code-status?revision=" + acceptedAt)).F1,
      ],
      [{}, "built"],
    );
    // The statuses are read from the records of the kinds given one, which
    // the rows give by kind: the same records, in the same order, as every
    // record's filtered.
    const reading = await openArchitectureStore(root, { readOnly: true });
    try {
      const records = planRecordsReader(
        reading.db,
        () => {
          throw Error("The rows are current");
        },
        storeNativePlan(reading, storeActiveRevisionId(reading)),
      );
      const ofKinds = [...records.ofKinds(statusKinds)];
      assert.deepEqual(
        ofKinds,
        [...records.all()].filter((item) => statusKinds.has(item.kind)),
      );
      assert.ok(ofKinds.some((item) => item.id === "F1"));
      // An earlier version's write after the reader opened (its rows of
      // another rule, without the fact columns) leaves its facts and counts
      // as the records' bodies give them.
      const facts = () => [
        records.kindStatusCounts(),
        ofKinds.map((item) => records.progressFacts(item.id)),
        ofKinds.map((item) =>
          records.near(ofKinds.map((i) => i.id)).progressFacts(item.id),
        ),
      ];
      const before = facts();
      const writer = new DatabaseSync(storagePath(root, "planning"));
      const rule = writer
        .prepare("SELECT value FROM meta WHERE key = 'plan_rows_rule'")
        .get().value;
      writer.exec(
        "UPDATE meta SET value = 'earlier' WHERE key = 'plan_rows_rule'; UPDATE plan_records SET status = NULL, requires = NULL",
      );
      try {
        assert.deepEqual(facts(), before);
      } finally {
        writer
          .prepare("UPDATE meta SET value = ? WHERE key = 'plan_rows_rule'")
          .run(rule);
        writer.exec(
          "UPDATE plan_records SET status = json_extract(COALESCE(exact, body), '$.status'), requires = json_extract(COALESCE(exact, body), '$.requires')",
        );
        writer.close();
      }
    } finally {
      closeArchitectureStore(reading);
    }
    assert.equal((await linkOfR1()).recordChanged, false);
    // A link recorded before then holds the record's full hash, status
    // included: it is not marked either.
    const store = await openArchitectureStore(root);
    try {
      const [row] = storeCodeLinkRows(store).filter((r) => !r.removed);
      await writeStoreCodeLink(store, row.key, {
        ...JSON.parse(row.body),
        reviewedRecordHash:
          planningRecordsReader(store).get("plan:R1").contentHash,
      });
    } finally {
      await closeArchitectureStore(store);
    }
    assert.equal((await linkOfR1()).recordChanged, false);
    // Editing the record after linking marks its links for review.
    const head = (await ok("architecture")).index.id;
    const record = await ok(
      "architecture/record?revision=" + head + "&id=plan:R1",
    );
    await ok("architecture/plan", {
      revision: head,
      label: "Retitle",
      target: { document: record.entity.document, originalId: "R1" },
      item: { ...record.data, title: "Totals are shown" },
    });
    assert.equal(
      (await ok("architecture/code-links?record=plan:R1")).links[0]
        .recordChanged,
      true,
    );
    await writeFile(
      file,
      "export function total(n: number) { return n + 2; }\n",
    );
    await reindex();
    assert.deepEqual(await ok("code-graph/search?scope=notes&text=x%22"), []);
    // A graph store copied in place over another with the same project and
    // completion sequence is read as itself, not as the record kept from
    // the one it replaced.
    {
      const { keptCheckpoint } = await import("../dist/graph/query-floor.js");
      const { readCheckpoint } = await import(
        "../dist/graph/command-checkpoint.js"
      );
      const graphCopies = await mkdtemp(join(tmpdir(), "pym-graph-copy-"));
      // First indexes of two trees under one project: each publishes its
      // completion at the same sequence. The second graph is larger.
      const graphOf = async (name, functions) => {
        const tree = join(graphCopies, name);
        await mkdir(tree);
        await writeFile(
          join(tree, "a.ts"),
          Array.from(
            { length: functions },
            (_, i) => `export function f${i}() { return ${i}; }\n`,
          ).join(""),
        );
        const path = storagePath(tree, "graph", true);
        graphStore.close(graphStore.openSqliteGraphStore(path, "copied"));
        const index = await executeGraph({ command: "index", root: tree });
        assert.equal(index.sync.complete, true);
        return readFileSync(path);
      };
      const target = join(graphCopies, "store.sqlite");
      const read = (bytes) => {
        writeFileSync(target, bytes);
        const store = graphStore.openSqliteGraphStore(target, undefined, {
          readOnly: true,
        });
        try {
          return [
            graphStore.completionSequence(store),
            keptCheckpoint(store),
            readCheckpoint(store),
          ];
        } finally {
          graphStore.close(store);
        }
      };
      const [sequence, kept] = read(await graphOf("before", 1));
      const [copied, keptAfter, stored] = read(await graphOf("after", 100));
      assert.equal(copied, sequence);
      assert.notDeepEqual(stored, kept);
      assert.deepEqual(keptAfter, stored);
      await rm(graphCopies, { recursive: true, force: true });
    }
    // A request that opened the reader keeps reading it after another
    // request replaced it (the planning store, a write-ahead-log backup,
    // changed meanwhile): the old reader closes only when the first ends.
    {
      const readers = await import("../dist/architecture/access.js");
      const copy = await mkdtemp(join(tmpdir(), "pym-reader-"));
      const planning = storagePath(copy, "planning", true);
      const live = new DatabaseSync(storagePath(root, "planning"), {
        readOnly: true,
      });
      live.exec(`VACUUM INTO '${planning}'`);
      live.close();
      const write = (sql) => {
        const db = new DatabaseSync(planning);
        db.exec(sql);
        db.close();
      };
      write("PRAGMA journal_mode=WAL");
      const access = readers.createArchitectureAccess(copy, {
        isClosed: () => false,
        firstWrite: () => ({ initialize: false, trust: undefined }),
      });
      try {
        let opened, resume;
        const holding = new Promise((resolve) => (opened = resolve));
        const going = new Promise((resolve) => (resume = resolve));
        const first = readers.withReaderLeases(async () => {
          const reader = await readers.openReader(access);
          opened(reader);
          await going;
          return storeActiveRevisionId(reader);
        });
        const held = await holding;
        write("CREATE TABLE changed(x)");
        const second = await readers.withReaderLeases(() =>
          readers.openReader(access),
        );
        assert.notEqual(second, held);
        resume();
        assert.equal(await first, storeActiveRevisionId(second));
        // Work a request left running when it answered reads in a scope of
        // its own, released when that work ends: the next refresh closes
        // the reader it read.
        let later, answered;
        const after = new Promise((resolve) => (answered = resolve));
        await readers.withReaderLeases(async () => {
          await readers.openReader(access);
          later = after.then(() =>
            readers.withReaderLeases(() => readers.openReader(access)),
          );
        });
        write("CREATE TABLE changed_again(x)");
        answered();
        const left = await later;
        write("CREATE TABLE changed_last(x)");
        await readers.withReaderLeases(() => readers.openReader(access));
        assert.equal(left.closed, true);
        // One request reads one snapshot: the work issues of the head it
        // read (as the overview's checks read them) come from the reader it
        // read the head from, though the store was replaced meanwhile by one
        // without that revision (an older backup).
        const service = studio.createStudioService(copy);
        try {
          await readers.withReaderLeases(async () => {
            // Read without loading the design folder, which the copy lacks.
            await readers.openReader(service.architecture);
            const head = await architectureHead(service.architecture);
            write(
              `PRAGMA foreign_keys=OFF; DELETE FROM checkpoints WHERE id='${head}'`,
            );
            const { issues } = await queries.architectureWorkIssues(
              service.architecture,
              service.sources,
              head,
              undefined,
              true,
            );
            assert.ok(Array.isArray([...issues]));
          });
        } finally {
          await studio.close(service);
        }
        // A planning database without a write-ahead log is read in place:
        // the reader notices one restored by renaming it over the file, and
        // a request whose first read a command makes (`withStore`) reads that
        // store throughout, as does Studio in the same request.
        const plain = await mkdtemp(join(tmpdir(), "pym-plain-"));
        const plainFile = storagePath(plain, "planning", true);
        const restore = (name, head) => {
          const source = new DatabaseSync(planning, { readOnly: true });
          source.exec(`VACUUM INTO '${plainFile}${name}'`);
          source.close();
          const db = new DatabaseSync(plainFile + name);
          db.exec("PRAGMA journal_mode=DELETE");
          if (head)
            db.exec(`UPDATE meta SET value='${head}' WHERE key='active'`);
          db.close();
          if (name) renameSync(plainFile + name, plainFile);
        };
        restore("");
        const plainAccess = readers.createArchitectureAccess(plain, {
          isClosed: () => false,
          firstWrite: () => ({ initialize: false, trust: undefined }),
        });
        const studioHead = () =>
          readers.withReaderLeases(async () =>
            storeActiveRevisionId(await readers.openReader(plainAccess)),
          );
        try {
          const original = await studioHead();
          restore(".next", "restored");
          assert.notEqual(original, "restored");
          assert.equal(await studioHead(), "restored");
          const { withReadStore } = await import(
            "../dist/architecture/code-links-store.js"
          );
          const plainRoot = await realpath(plain);
          const command = () =>
            withReadStore(plainRoot, { designLoaded: true }, (s) => s);
          const first = await readers.withReaderLeases(async () => {
            const read = await command();
            restore(".again", "again");
            assert.equal(await command(), read);
            assert.equal(storeActiveRevisionId(read), "restored");
            assert.equal(await readers.openReader(plainAccess), read);
            return read;
          });
          assert.equal(first.closed, true);
        } finally {
          await readers.close(plainAccess);
          await rm(plain, { recursive: true, force: true });
        }
      } finally {
        await readers.close(access);
        await rm(copy, { recursive: true, force: true });
      }
    }
    const after = await ok("architecture/code-links?record=plan:R1");
    assert.equal(after.links[0].state, "changed");
    const staleReview = await call("architecture/code-links/refresh", {
      link: after.links[0].id,
      expectedTarget: after.links[0].target,
      expectedSource: shown.links[0].sourceDigest,
    });
    assert.equal(staleReview.status, 409);
    // The record someone else changed since is no more reviewed than the code.
    const otherRecord = await call("architecture/code-links/refresh", {
      link: after.links[0].id,
      expectedTarget: after.links[0].target,
      expectedSource: after.links[0].sourceDigest,
      expectedRecord: "0".repeat(64),
    });
    assert.equal(otherRecord.status, 409);
    assert.match(otherRecord.body.error, /The record changed/);
    const attention = (
      await ok(
        "architecture/work?limit=1000&revision=" +
          (await ok("architecture")).index.id,
      )
    ).items;
    assert.ok(
      attention.some((i) => i.kind === "linked-code" && i.id === "plan:R1"),
      JSON.stringify(attention),
    );
    // The plan's list says it on the record's one line, wherever that is.
    for (const view of ["all", "attention"]) {
      const { items } = await ok("architecture/plan-list?view=" + view);
      const lines = items.filter((r) => r.id === "plan:R1");
      assert.equal(lines.length, 1);
      assert.match(lines[0].trouble.brief, /^its code \w+ changed$/);
    }
    // And so does whoever else tells how it stands: its own page, the search,
    // and the page of a record that is connected with it.
    const standsOn = (id) => ok("architecture/record-in-version?id=plan:" + id);
    const own = await standsOn("R1");
    const { items: met } = await ok("search?in=records&id=plan:R1");
    assert.deepEqual([own.drift, met[0].drift], [true, true]);
    await ok("architecture/plan", {
      revision: (await ok("architecture")).index.id,
      label: "Beside it",
      item: {
        ...newPlanItem("BESIDE"),
        kind: "component",
        title: "Beside it",
        links: [{ kind: "depends-on", target: "plan:R1" }],
      },
    });
    const { around } = await standsOn("BESIDE");
    assert.deepEqual(around["plan:R1"], { state: "accepted", drift: true });
    // Several states are asked for as one: the rows and their count are of all.
    const standing = (...some) =>
      ok(
        "architecture/plan-list?view=all" +
          some.map((state) => "&state=" + state).join(""),
      );
    const [one, other] = (await standing()).statuses,
      both = await standing(one, other);
    assert.ok(other);
    assert.equal(
      both.total,
      (await standing(one)).total + (await standing(other)).total,
    );
    assert.equal(both.items.length, both.total);
    // In full on the record, and nothing of another one's.
    const ofR1 = await ok("architecture/record-issues?id=plan:R1");
    assert.deepEqual(
      ofR1,
      attention
        .filter((i) => i.id === "plan:R1")
        .toSorted(
          (x, y) =>
            ofR1.findIndex((i) => i.message === x.message) -
            ofR1.findIndex((i) => i.message === y.message),
        ),
    );
    const change = await ok(
      "architecture/code-link-difference?link=" + after.links[0].id,
    );
    assert.equal(change.available, true);
    assert.ok(
      change.rows.some((r) => r.kind === "added" && /n \+ 2/.test(r.text)),
    );
    // The code checks are kept between reads only while a watch of the tree
    // has every change it noticed in the index, and the store and the index
    // are as they were: with nothing watching, each read makes them.
    const { startProjectSync, stopProjectSync } = await import(
      "../dist/mcp/graph-sync.js"
    );
    const { autoSyncStatus } = await import("../dist/graph/auto-sync.js");
    const workPage = async () =>
      (
        await ok(
          "architecture/work?limit=1000&revision=" +
            (await ok("architecture")).index.id,
        )
      ).items;
    let made = codeAttentionHooks.made;
    assert.deepEqual(await workPage(), attention);
    assert.equal(codeAttentionHooks.made, made + 1);
    process.env.PYMTHEG_AUTO_SYNC = "1";
    const local = await startProjectSync(root);
    process.env.PYMTHEG_AUTO_SYNC = "0";
    const settled = () => {
      const status = autoSyncStatus(local.autoSync);
      return status.mode === "watching" && !status.pending;
    };
    // A hang backstop, counted in polls rather than timed: a wait that can
    // never end fails with what it saw last.
    const awaited = async (condition, what) => {
      let polls = 0;
      await until(() => condition() || ++polls > 30_000);
      if (!condition())
        assert.fail(
          `${what} never held: ${JSON.stringify(autoSyncStatus(local.autoSync))}`,
        );
    };
    try {
      await awaited(settled, "auto-sync settled");
      await workPage();
      made = codeAttentionHooks.made;
      assert.deepEqual(await workPage(), attention);
      assert.equal(codeAttentionHooks.made, made);
      // A kept answer is given as copies: a caller that changes an issue
      // does not change what the next read gives.
      const { keptCodeAttention } = await import(
        "../dist/studio/code-attention.js"
      );
      const studioRoot = await realpath(root);
      const reader = await openArchitectureStore(studioRoot, {
        readOnly: true,
      });
      try {
        (await keptCodeAttention(studioRoot, reader))[0].message = "changed";
      } finally {
        closeArchitectureStore(reader);
      }
      assert.deepEqual(await workPage(), attention);
      assert.equal(codeAttentionHooks.made, made);
      // An answer a part of which failed (drift, once) is given, not kept:
      // the next read makes the checks again, and that one is kept.
      // The store before the link's change is accepted (a backup).
      const backup = join(await mkdtemp(join(tmpdir(), "pym-backup-")), "b");
      const live = new DatabaseSync(storagePath(root, "planning"), {
        readOnly: true,
      });
      live.exec(`VACUUM INTO '${backup}'`);
      live.close();
      const { index } = await ok("architecture");
      const record = await ok(
        `architecture/record?id=plan:R1&revision=${index.id}`,
      );
      await ok("architecture/code-links/refresh", {
        link: after.links[0].id,
        expectedTarget: after.links[0].target,
        expectedSource: after.links[0].sourceDigest,
        expectedRecord: record.entity.contentHash,
      });
      await awaited(settled, "auto-sync settled");
      codeAttentionHooks.beforeDrift = () => {
        codeAttentionHooks.beforeDrift = undefined;
        throw Error("drift failed once");
      };
      made = codeAttentionHooks.made;
      await workPage();
      await workPage();
      await workPage();
      assert.equal(codeAttentionHooks.made, made + 2);
      made = codeAttentionHooks.made;
      // A source edit the watch notices, indexed or not yet: made again.
      const noticed = local.autoSync.source.notices();
      await writeFile(join(root, "other.ts"), "export const other = 1;\n");
      await awaited(
        () => local.autoSync.source.notices() > noticed,
        "the edit noticed",
      );
      // A reader another request closes while the checks run (a refreshed
      // backup): the answer is given and not kept, so the next read makes
      // the checks again.
      await awaited(settled, "auto-sync settled");
      const closing = await openArchitectureStore(studioRoot, {
        readOnly: true,
      });
      codeAttentionHooks.beforeDrift = () => {
        codeAttentionHooks.beforeDrift = undefined;
        closeArchitectureStore(closing);
      };
      await keptCodeAttention(studioRoot, closing);
      await workPage();
      assert.equal(codeAttentionHooks.made, made + 2);
      // The code index's file gone while the key reads it: no key, so the
      // checks are made and given, and the read does not fail.
      const graphFile = storagePath(root, "graph");
      codeAttentionHooks.afterGraphSequence = () => {
        codeAttentionHooks.afterGraphSequence = undefined;
        renameSync(graphFile, graphFile + ".aside");
        queueMicrotask(() => renameSync(graphFile + ".aside", graphFile));
      };
      await workPage();
      assert.equal(codeAttentionHooks.made, made + 3);
      // Or replaced by something that cannot be opened as the key opens it.
      codeAttentionHooks.beforeGraphOpen = () => {
        codeAttentionHooks.beforeGraphOpen = undefined;
        renameSync(graphFile, graphFile + ".aside");
        mkdirSync(graphFile);
        queueMicrotask(() => {
          rmdirSync(graphFile);
          renameSync(graphFile + ".aside", graphFile);
        });
      };
      await workPage();
      assert.equal(codeAttentionHooks.made, made + 4);
      // One request reads one snapshot: the code checks read the reader the
      // request holds, never the store that replaced it meanwhile (the
      // backup, which still has the link's change), so no answer of the
      // replacement is kept under the key of the store it holds.
      {
        const readers = await import("../dist/architecture/access.js");
        const access = readers.createArchitectureAccess(studioRoot, {
          isClosed: () => false,
          firstWrite: () => ({ initialize: false, trust: undefined }),
        });
        const planningFile = storagePath(root, "planning");
        const linked = (issues) =>
          issues.some((i) => i.kind === "linked-code" && i.id === "plan:R1");
        try {
          await readers.withReaderLeases(async () => {
            const held = await readers.openReader(access);
            renameSync(planningFile, planningFile + ".aside");
            renameSync(backup, planningFile);
            try {
              assert.equal(
                linked(await keptCodeAttention(studioRoot, held, true)),
                false,
              );
            } finally {
              renameSync(planningFile, backup);
              renameSync(planningFile + ".aside", planningFile);
            }
          });
        } finally {
          await readers.close(access);
          await rm(dirname(backup), { recursive: true, force: true });
        }
      }
      // The link refreshed above (accepting the change after review, a link
      // edit) took the linked-code issue away.
      assert.ok(
        !(await workPage()).some(
          (i) => i.kind === "linked-code" && i.id === "plan:R1",
        ),
      );
    } finally {
      await stopProjectSync(local);
    }
    const accepted = (await ok("architecture/code-links?record=plan:R1"))
      .links[0];
    assert.deepEqual([accepted.state, accepted.recordChanged], ["ok", false]);
    // An index run from outside Studio that cannot publish a completion (an
    // unreadable file) tells open screens when it has finished, not only when
    // it started writing: held after its claim it is announced once, and
    // again, with the same revision, once it has finished.
    const locked = join(root, "locked.ts");
    await writeFile(
      locked,
      "/** Another example. */\nexport const locked = 1;\n",
    );
    await chmod(locked, 0);
    await writeFile(
      file,
      "export function total(n: number) { return n + 3; }\n",
    );
    const listening = new AbortController();
    const stream = await fetch(new URL("/api/events", app.url), {
      headers: { Authorization: "Bearer " + app.token },
      signal: listening.signal,
    });
    const announced = [];
    void (async () => {
      let text = "";
      for await (const chunk of stream.body.pipeThrough(
        new TextDecoderStream(),
      )) {
        text += chunk;
        for (let end; (end = text.indexOf("\n")) >= 0; ) {
          const event = JSON.parse(text.slice(0, end));
          text = text.slice(end + 1);
          if (event.kind === "code") announced.push(event);
        }
      }
    })().catch(() => {});
    const go = root + ".go";
    const index = spawn(
      process.execPath,
      [
        "--import",
        new URL("./fixtures/graph-cli/stop-points.mjs", import.meta.url).href,
        fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)),
        ...["graph", "index", "--root", root, "--json"],
      ],
      {
        env: {
          ...process.env,
          PYM_TEST_STOP_POINT: "after-claim",
          PYM_TEST_STOP_GO: go,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    let said = "";
    index.stderr.on("data", (chunk) => (said += chunk));
    const exited = new Promise((resolve) => index.once("exit", resolve));
    try {
      await until(() => said.includes("stop point after-claim"));
      const store = graphStore.openSqliteGraphStore(
        storagePath(root, "graph"),
        undefined,
        { readOnly: true },
      );
      const claimed = graphStore.indexRevision(store);
      graphStore.close(store);
      // Its end is told too, at a revision of its own: it publishes nothing.
      const runEvents = () => announced.filter((e) => e.revision >= claimed);
      await until(() => runEvents().length === 1);
      await writeFile(go, "");
      await exited;
      await until(() => runEvents().length === 2);
      assert.deepEqual(
        runEvents().map((e) => [e.revision - claimed, e.unfinished]),
        [
          [0, true],
          [1, false],
        ],
      );
    } finally {
      listening.abort();
      index.kill();
      await rm(go, { force: true });
      await chmod(locked, 0o600);
    }
    assert.equal(
      (await ok("architecture/code-links?record=plan:R1")).links[0].state,
      "changed",
    );
    await ok("architecture/code-links/remove", { link: after.links[0].id });
    const removed = await call("architecture/code-links/refresh", {
      link: after.links[0].id,
    });
    assert.equal(removed.status, 409);
    assert.deepEqual(
      (await ok("architecture/code-links?record=plan:R1")).links,
      [],
    );
    // The statuses read above are kept for this project while it is open.
    assert.equal(keptProjects(), 1);
    // An accepted function with no code is planned, a superseded one stays
    // superseded. What was judged before is not reused once the saves below
    // land.
    const stateOf = async (id) =>
      // The text finds the hash of a link too, where the ID is in that.
      (await ok("architecture/plan-list?view=all&query=" + id)).items.find(
        (row) => row.id === "plan:" + id,
      )?.status;
    assert.equal(await stateOf("F3"), undefined);
    for (const [id, title, status] of [
      ["F2", "later", "accepted"],
      ["F3", "older", "superseded"],
    ])
      await ok("architecture/plan", {
        revision: (await ok("architecture")).index.id,
        label: "Plan " + title,
        item: { ...newPlanItem(id), kind: "function", title, status },
      });
    assert.deepEqual(
      [await stateOf("F2"), await stateOf("F3")],
      ["planned", "superseded"],
    );
    // Next to build in the order Plan versions gives: N1 waits for N2.
    await changePlanVersion({
      root,
      action: "start",
      id: "v1",
      items: [
        {
          item: "N1",
          title: "first planned",
          kind: "function",
          connections: [{ kind: "depends-on", to: "N2" }],
        },
        { item: "N2", title: "second planned", kind: "function" },
      ],
    });
    const readyWork = await ok("plan-versions/next?readiness=ready");
    const waitingWork = await ok("plan-versions/next?readiness=waiting");
    assert.deepEqual(
      readyWork.items.map((i) => i.item),
      ["N2"],
    );
    assert.deepEqual(
      waitingWork.items.map((i) => i.item),
      ["N1"],
    );
    assert.equal(waitingWork.items[0].waitsFor[0].item, "N2");
    assert.equal(waitingWork.orderDigest, readyWork.orderDigest);
    // A view refuses what it cannot do rather than leaving it out.
    for (const asks of ["view=next&state=built", "view=attention&conflicts=1"])
      assert.equal((await call("architecture/plan-list?" + asks)).status, 400);
    assert.equal(
      (await ok("architecture/plan-list?view=all&group=None")).total,
      0,
    );
    // The list shows the same order, filtered without changing it.
    const nextRows = async (query) =>
      (await ok("architecture/plan-list?view=next&query=" + query)).items.map(
        (r) => [r.id, r.trouble?.brief],
      );
    assert.deepEqual(await nextRows(""), [
      ["plan:N2", undefined],
      ["plan:N1", "waits for second planned"],
    ]);
    assert.deepEqual(await nextRows("first"), [
      ["plan:N1", "waits for second planned"],
    ]);
    // The record says it too, by name.
    const inVersion = async (id) => {
      const { place, waitsFor, waits, next } = await ok(
        "architecture/record-in-version?id=plan:" + id,
      );
      assert.deepEqual([place.version, place.group], ["v1", ""]);
      return { waitsFor, waits, next };
    };
    assert.deepEqual(await inVersion("N1"), {
      waitsFor: [{ id: "plan:N2", name: "second planned" }],
      waits: 1,
      next: { do: "wait" },
    });
    assert.deepEqual(await inVersion("N2"), {
      waitsFor: [],
      waits: 0,
      next: { do: "build" },
    });
    // Progress and what to build next are one reading of the entries: a
    // dropped entry leaves both together. N1 still needs N2.
    await changePlanVersion({ root, action: "drop", item: "N2" });
    const { version: shownVersion, items: afterDrop } = await ok(
      "architecture/plan-list?view=next",
    );
    assert.deepEqual(
      [shownVersion, afterDrop.map((r) => [r.id, r.trouble?.brief])],
      [
        {
          id: "v1",
          title: "",
          open: true,
          total: 1,
          done: 0,
          unchecked: 0,
          dropped: 1,
          carried: 0,
          leftOut: 0,
        },
        [["plan:N1", "waits for second planned"]],
      ],
    );
    const [waiting] = (await ok("plan-versions/next")).items;
    assert.equal(waiting.ready, false);
    assert.deepEqual(waiting.waitsFor, [
      {
        item: "N2",
        title: "second planned",
        because: "depends-on",
        outOfScope: "dropped",
      },
    ]);
    // Home asks for the list without questions, by whatever ID: what is left
    // out is told and not counted, and the list it leads to is the same.
    const clock = "which-clock-does-the-first-one-read";
    await changePlanVersion({
      root,
      action: "plan",
      items: [
        { item: clock, title: "Which clock?", kind: "question" },
        { item: "Q8", title: "Which zone?", kind: "question" },
        {
          item: "N3",
          title: "third planned",
          kind: "function",
          connections: [{ kind: "depends-on", to: clock }],
        },
        {
          item: "N4",
          title: "fourth planned",
          kind: "function",
          connections: [{ kind: "depends-on", to: "N3" }],
        },
        // Two that wait for each other, one of them for the answer too.
        {
          item: "N5",
          title: "fifth planned",
          kind: "function",
          connections: [{ kind: "depends-on", to: "N6" }],
        },
        {
          item: "N6",
          title: "sixth planned",
          kind: "function",
          connections: ["N5", clock].map((to) => ({ kind: "depends-on", to })),
        },
        // Taken back: in the version, and none of its work.
        {
          item: "Q9",
          title: "Which wall?",
          kind: "question",
          status: "superseded",
        },
      ],
    });
    for (const view of ["next", "attention"]) {
      const whole = await ok(`architecture/plan-list?view=${view}`),
        short = await ok(
          `architecture/plan-list?view=${view}&withoutQuestions=1&limit=1`,
        );
      const others = whole.items.filter((r) => r.kind !== "question");
      assert.deepEqual(
        [short.questions, short.total, short.items.map((r) => r.id)],
        [2, others.length, others.slice(0, 1).map((r) => r.id)],
      );
      assert.equal(whole.questions, undefined);
    }
    assert.equal(
      (
        await ok("architecture/plan-list?view=next&withoutQuestions=1")
      ).items.find((r) => r.id === "plan:N3").trouble.waitsForAnswer,
      clock,
    );
    // For who looks it begins with the questions that are theirs, and has none
    // of others; nobody begins with a choice or with what waits.
    const nextFor = async (yours) => {
      const { items, sections, ready } = await ok(
        "architecture/plan-list?view=next",
        { yours },
      );
      let row = 0;
      const parts = sections.map(({ name, rows }) => [
        name,
        items.slice(row, (row += rows)),
      ]);
      assert.equal(row, items.length);
      assert.equal(ready, new Map(parts).get("You can begin")?.length ?? 0);
      return new Map(parts);
    };
    const forMe = await nextFor([clock]);
    assert.deepEqual(
      forMe.get("Waits for you").map((r) => [r.id, r.trouble.brief]),
      [["plan:" + clock, "holds up 4 records"]],
    );
    assert.ok(forMe.get("After others").every((r) => r.trouble.waits));
    assert.equal((await nextFor([])).get("Waits for you"), undefined);
    // Its roof knows who waits for an answer, also behind another record, as
    // the question itself counts them.
    const { roof, version } = await ok(
      "architecture/plan-list?view=next&withRoof=1",
    );
    const held = roof.courses
      .flatMap(({ slates }) => slates)
      .filter((one) => one.waitsForAnswers?.includes(clock));
    assert.deepEqual(held.map(({ id }) => id).toSorted(), [
      "plan:N3",
      "plan:N4",
      "plan:N5",
      "plan:N6",
      "plan:" + clock,
    ]);
    assert.equal(
      (await ok("questions/one?question=" + clock)).holdsUp.total,
      held.length - 1,
    );
    assert.equal(
      roof.counts.reduce((sum, { count }) => sum + count, 0),
      version.total,
    );
    assert.equal(
      roof.courses.reduce((sum, { done }) => sum + done, 0),
      version.done,
    );
    // All records are listed by the version's groups, a page like the whole,
    // those that are not in it last, and each says what it waits for.
    const every = await ok("architecture/plan-list?view=all&limit=1000"),
      later = await ok("architecture/plan-list?view=all&offset=2&limit=3");
    assert.deepEqual(
      later.items.map(({ id }) => id),
      every.items.slice(2, 5).map(({ id }) => id),
    );
    let row = 0;
    for (const { name, rows } of every.sections)
      for (const end = row + rows; row < end; row++)
        assert.equal(every.items[row].group, name ?? "");
    assert.equal(row, every.total);
    assert.equal(every.sections.at(-1).name, null);
    assert.deepEqual(
      every.items.find(({ id }) => id === "plan:N4").waitsForAnswers,
      [clock],
    );
    // So does what needs attention, read first after the plan was changed.
    await changePlanVersion({
      root,
      action: "plan",
      items: [
        {
          item: "DN",
          title: "Who winds it?",
          kind: "decision",
          connections: [{ kind: "depends-on", to: "N3" }],
        },
      ],
    });
    const wrong = await ok("architecture/plan-list?view=attention&limit=1000");
    assert.deepEqual(
      wrong.items.find(({ id }) => id === "plan:DN").waitsForAnswers,
      [clock],
    );
    await changePlanVersion({ root, action: "drop", item: "DN" });
    const asked = await ok("questions?limit=1&first=1");
    assert.deepEqual(asked.yours.map((one) => one.question).toSorted(), [
      "Q8",
      clock,
    ]);
    // Why it is so: what is open, and what was decided in whose words.
    const { saved } = await ok("questions/ask", {
      by: "Robin",
      ask: {
        title: "How often does it read?",
        for: "person",
        choices: [
          { title: "Weekly", means: "Little to read." },
          { title: "Daily" },
        ],
        pick: { choice: "a", why: "It is due on Monday." },
        about: [{ of: "record", id: "N3" }],
      },
    });
    // Who it waits for is told what it is about.
    const { yours } = await ok("questions?limit=1&first=1");
    assert.deepEqual(
      yours.find((one) => one.question === saved.question).records,
      ["N3"],
    );
    // It is in no version, and waits for whoever answers it all the same.
    const { items: listed } = await ok(
      "architecture/plan-list?view=all&limit=1000",
    );
    assert.deepEqual(
      listed.find(({ id }) => id === "plan:" + saved.question).waitsForAnswers,
      [saved.question],
    );
    assert.deepEqual(
      (
        await ok("architecture/record-in-version?id=plan:" + saved.question)
      ).asks.map(({ id }) => id),
      ["plan:" + saved.question],
    );
    // The map says of each record what the list says of it, in the version or
    // not, and what is in the version without a group is not called outside.
    const question = "plan:" + saved.question;
    await ok("architecture/plan", {
      revision: (await ok("architecture")).index.id,
      label: "Plan N10",
      item: {
        ...newPlanItem("N10"),
        kind: "function",
        title: "outside",
        links: [{ kind: "depends-on", target: question }],
      },
    });
    const { courses } = await ok("architecture/plan-map"),
      onMap = courses.flatMap(({ slates }) => slates),
      inList = (await ok("architecture/plan-list?view=all&limit=1000")).items;
    const standsAs = (rows, state) =>
      rows
        .filter((row) => row.id.startsWith("plan:"))
        .map((row) => [row.id, row[state], row.waitsForAnswers])
        .toSorted(([a], [b]) => (a < b ? -1 : 1));
    assert.deepEqual(standsAs(onMap, "state"), standsAs(inList, "status"));
    for (const id of [question, "plan:N10"])
      assert.deepEqual(onMap.find((one) => one.id === id).waitsForAnswers, [
        saved.question,
      ]);
    const courseOf = (id) =>
      courses.find(({ slates }) => slates.some((one) => one.id === id));
    assert.deepEqual(
      ["plan:N1", "plan:N10"].map((id) => [
        courseOf(id).of,
        courseOf(id).isOpen,
      ]),
      [
        ["ungrouped", true],
        ["loose", undefined],
      ],
    );
    // The file of a record's code is the one its links are found in now.
    const withCode = listed.find(({ code }) => code);
    assert.equal(
      withCode.code,
      (await ok("architecture/code-links?record=" + withCode.id)).links[0].path,
    );
    // That a design calls itself accepted is not what the plan has done: it is
    // in the list, and neither in "Built", whose groups stay, nor counted.
    const done = async () => {
      const built = await ok("architecture/plan-list?view=built&limit=1000"),
        next = await ok("architecture/plan-list?view=next&withRoof=1");
      return [built.total, built.sections, next.version, next.roof.counts];
    };
    const doneByPlan = await done();
    assert.ok(doneByPlan[0] && doneByPlan[1]);
    await ok("architecture/import", {
      label: "A design",
      documents: [
        {
          path: "claims.json",
          text: JSON.stringify({
            types: {},
            functions: [
              { id: "claims", name: "claims", owner: "x", status: "accepted" },
            ],
          }),
        },
      ],
    });
    assert.equal(
      (await ok("architecture/plan-list?view=all&kind=function&state=accepted"))
        .items[0].name,
      "claims",
    );
    assert.deepEqual(await done(), doneByPlan);
    await ok("questions/answer", {
      by: "Sam",
      question: saved.question,
      seen: 0,
      reply: {
        choice: "a",
        title: "On Mondays",
        words: "Nobody looks sooner.",
      },
    });
    // A question asked from a place in the code is found there again.
    const { place } = await ok(
      "questions/why?about=" + encodeURIComponent("total.ts:1"),
    );
    const [firstLine] = (await readFile(join(root, "total.ts"), "utf8")).split(
      "\n",
    );
    assert.deepEqual(place.asks, {
      line: 1,
      text: firstLine.trim(),
    });
    // Changed since it was indexed, the file as a whole is asked about: never
    // the line where another one like it stands.
    const guard = join(root, "guard.ts"),
      allowed = "  allowed() { return false; }",
      guest = ["class Guest {", allowed, "}"],
      member = ["class Member {", allowed, "}"],
      placeOf = async (about) =>
        (await ok("questions/why?about=" + about)).place;
    await writeFile(guard, guest.join("\n"));
    await reindex();
    const { asks, symbolId } = await placeOf("Guest.allowed");
    assert.deepEqual(asks, { line: 2, text: allowed.trim() });
    guest[1] = allowed.replace("false", "true");
    await writeFile(guard, [...guest, ...member].join("\n"));
    assert.equal((await placeOf("Guest.allowed")).asks, undefined);
    // Its name in the graph stays: what was begun there is not found elsewhere.
    await reindex();
    assert.equal((await placeOf("Guest.allowed")).symbolId, symbolId);
    assert.notEqual((await placeOf("Member.allowed")).symbolId, symbolId);
    await rm(guard);
    await reindex();
    const why = await ok("questions/why?about=N3");
    assert.deepEqual(
      [
        why.reasons.map(({ because, means, said }) => [because, means, said]),
        why.reasons[0].pick,
        why.reasons[0].tookPick,
        why.reasons[0].notTaken,
        why.undecided.map((one) => one.id),
      ],
      [
        [
          [
            "On Mondays",
            "Little to read.",
            [{ by: "Sam", words: "Nobody looks sooner." }],
          ],
        ],
        // The choice taken is known by its ID, whatever the answer calls it.
        {
          by: "Robin",
          title: "Weekly",
          why: "It is due on Monday.",
        },
        true,
        [{ title: "Daily" }],
        [clock],
      ],
    );
    // A later offer nobody has answered changes none of that; and what the
    // plan says since is not what was recommended, though it has the same name.
    const offered = async () => {
      const { reasons } = await ok("questions/why?about=N3");
      const { because, pick, tookPick, notTaken } = reasons[0];
      return [because, pick.why, tookPick, notTaken];
    };
    await ok("questions/answer", {
      by: "Robin",
      question: saved.question,
      seen: 1,
      reply: {
        choices: [{ id: "h", title: "Hourly" }, { title: "Yearly" }],
        pick: { choice: "h", why: "It is new." },
      },
    });
    const stillSo = ["On Mondays", "It is due on Monday."];
    assert.deepEqual(await offered(), [...stillSo, true, [{ title: "Daily" }]]);
    for (const fields of [{ note: "At noon." }, { status: "accepted" }])
      await changePlanVersion({
        root,
        action: "plan",
        items: [{ item: `${saved.question}-answer`, ...fields }],
      });
    assert.deepEqual((await offered()).slice(0, 3), [...stillSo, undefined]);
    // What was asked about a decision counts as for any record, after what it
    // says itself; and the question it answers is told once.
    await changePlanVersion({
      root,
      action: "plan",
      items: ["proposed", "accepted"].map((status, i) => ({
        item: `RULE${i}`,
        title: `Read on the ${status} day`,
        kind: "decision",
        status,
      })),
    });
    const then = (await ok("architecture")).index.id;
    const { saved: rule } = await ok("questions/ask", {
      by: "Robin",
      ask: {
        title: "Why this day?",
        for: "person",
        about: [0, 1].map((i) => ({ of: "record", id: `RULE${i}` })),
      },
    });
    // An earlier plan is listed and filtered in the same words: of a decision
    // that it was decided, and of none that it was only accepted.
    const thenIn = async (state) =>
      (
        await ok(
          `architecture/plan-list?view=all&revision=${then}&state=${state}`,
        )
      ).items.flatMap((row) => (/^plan:RULE/.test(row.id) ? row : []));
    assert.deepEqual(
      (await thenIn("decided")).map(({ id, status }) => [id, status]),
      [["plan:RULE1", "decided"]],
    );
    assert.deepEqual(await thenIn("accepted"), []);
    await ok("questions/answer", {
      by: "Sam",
      question: rule.question,
      seen: 0,
      reply: { words: "The shop is shut then" },
    });
    const told = async (about) => {
      const { reasons, undecided, fallen } = await ok(
        "questions/why?about=" + about,
      );
      return [reasons, undecided, fallen].map((some) =>
        some.map((one) => one.question ?? one.decision ?? one.id),
      );
    };
    assert.deepEqual(await told("RULE0"), [[rule.question], [], ["RULE0"]]);
    assert.deepEqual(await told("RULE1"), [["RULE1", rule.question], [], []]);
    for (const about of [rule.question, `${rule.question}-answer`])
      assert.deepEqual(await told(about), [[rule.question], [], []]);
    // Drift is read one page at a time (100 of a kind, a hang backstop):
    // the gaps it lists say how many there are in all. D0 supports 101
    // records, each with its own code, and no code connects them.
    // Keep enough on line one to exceed the selector limit. Give the
    // last 21 declarations a note to go just past the note limit.
    await writeFile(
      join(root, "drift.ts"),
      Array.from({ length: 121 }, (_, i) => {
        const note = i >= 100 ? "\n/** Drift example. */\n" : "";
        return `${note}export function d${i}() { return ${i}; }`;
      }).join(" "),
    );
    await reindex();
    for (const [query, limit] of [
      ["scope=selector&text=drift.ts:1", 40],
      ["scope=names&text=d", 40],
      ["scope=notes&text=example", 20],
    ]) {
      const matches = await ok("code-graph/search?" + query);
      assert.equal(matches.length, limit);
      assert.equal(matches.at(-1).moreMatches, true);
    }
    const lastPage = await ok("code-graph/file?path=drift.ts&page=2");
    // What the reader refuses keeps its status on the way from its thread.
    assert.equal((await call("code-graph/file?path=../x")).status, 400);
    assert.deepEqual(
      lastPage.symbols.map((s) => s.name),
      ["d120"],
    );
    assert.equal(lastPage.more, 120);
    const anchor = encodeURIComponent(lastPage.symbols[0].id);
    assert.equal(
      (await ok("code-graph/file?path=drift.ts&anchor=" + anchor)).page,
      2,
    );
    // Prefix hits in drift.ts must not crowd out the substring in locked.ts.
    const filtered = await ok("code-graph/search?scope=names&text=d&path=LOCK");
    assert.ok(filtered.some((hit) => hit.name === "locked"));
    assert.ok(filtered.every((hit) => hit.file === "locked.ts"));
    const notes = await ok(
      "code-graph/search?scope=notes&text=example&path=LOCK",
    );
    assert.deepEqual(
      notes.map((hit) => hit.file),
      ["locked.ts"],
    );
    await changePlanVersion({
      root,
      action: "plan",
      items: Array.from({ length: 102 }, (_, i) => ({
        item: `D${i}`,
        title: `d${i}`,
        kind: "module",
        code: i === 0 ? ["d0", "total"] : [`d${i}`],
        ...(i === 0
          ? {
              connections: Array.from({ length: 101 }, (_, j) => ({
                kind: "supports",
                to: `D${j + 1}`,
              })),
            }
          : {}),
      })),
    });
    const lastDrift = await ok("plan-versions/drift?offset=100");
    assert.deepEqual(
      [lastDrift.offset, lastDrift.missingTotal, lastDrift.missing.length],
      [100, 101, 1],
    );
    // D0 has links in both files, but the graph shows the record once.
    const focus = await ok("code-graph/plan-level", {
      level: {
        type: "declarations",
        nodes: ["drift.ts\u0000d0", "total.ts\u0000total"],
      },
    });
    assert.deepEqual(
      Object.values(focus.nodes).flatMap((n) => n.list.map((i) => i.item)),
      ["D0"],
    );
    // The folder's arrows include records beyond the first 12 shown.
    const folderPlan = await ok("code-graph/plan-level", {
      level: { type: "folder", dir: "", nodes: ["drift.ts", "total.ts"] },
    });
    assert.deepEqual(
      folderPlan.connections.flatMap(({ kinds }) => kinds.supports ?? []),
      [101],
    );
    // Linked records are ordered by ID, including the final short page.
    const lastLinks = await ok(
      "code-graph/planned-for?path=drift.ts&offset=100",
    );
    assert.deepEqual(
      [lastLinks.total, lastLinks.items, lastLinks.titles],
      [102, ["D98", "D99"], { D98: "d98", D99: "d99" }],
    );
    const revision = (await ok("architecture")).index.id;
    // Needs attention is read a page at a time, each origin's with every
    // kind's count and shared advice; MCP's work pages are the same list.
    // Both are what the whole list gives, built here in the test only.
    const whole = await queries.architectureWork(
      app.service.architecture,
      app.service.sources,
      revision,
    );
    const drift = whole.filter((i) => i.kind === "plan-drift");
    assert.deepEqual(
      [drift.length, [...new Set(drift.map((i) => i.kindTotal))]],
      [100, [101]],
    );
    const kindsOf = (list) => {
      const kinds = new Map();
      for (const i of list) {
        const k = kinds.get(i.kind);
        if (!k)
          kinds.set(i.kind, {
            kind: i.kind,
            count: 1,
            total: i.kindTotal ?? 0,
            message: i.message,
          });
        else {
          k.count++;
          k.total = Math.max(k.total, i.kindTotal ?? 0);
          if (k.message !== i.message) k.message = null;
        }
      }
      return [...kinds.values()].map(({ kind, count, total, message }) => ({
        kind,
        count,
        ...(total > count ? { kindTotal: total } : {}),
        ...(message !== null ? { message } : {}),
      }));
    };
    for (const origin of ["authored", "imported"]) {
      const list = whole.filter((i) => i.origin === origin);
      const pages = [];
      for (let offset = 0; offset !== null; ) {
        const page = await ok(
          `architecture/work?revision=${revision}&origin=${origin}&offset=${offset}&limit=40`,
        );
        pages.push(page);
        offset = page.nextOffset;
      }
      assert.deepEqual(
        pages.flatMap((p) => p.items),
        list,
        origin,
      );
      for (const page of pages)
        assert.deepEqual(
          [page.revision, page.origin, page.total, page.kinds],
          [revision, origin, list.length, kindsOf(list)],
        );
    }
    assert.ok(whole.length > 100, String(whole.length));
    const { InMemoryTransport } = await import("@modelcontextprotocol/server");
    const { createAgentServer } = await import("../dist/mcp/server.js");
    const { createAgentWorkspace } = await import("../dist/mcp/workspace.js");
    const server = createAgentServer(createAgentWorkspace(root)),
      client = new Client({ name: "work-pages", version: "1" }),
      [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(left);
    await client.connect(right);
    try {
      // An agent reads of each record the state the plan's list shows, in a
      // page, found by that word, and alone.
      const agent = async (args) => {
        const read = await client.callTool({
          name: "read_architecture",
          arguments: args,
        });
        assert.ok(
          read.structuredContent && !read.isError,
          JSON.stringify(read),
        );
        return read.structuredContent;
      };
      const { items: listed } = await ok(
        "architecture/plan-list?view=all&limit=1000",
      );
      const shown = new Map(listed.map((r) => [r.id, r]));
      // The list tells besides what is decided, and what no version has.
      for (const query of ["", "planned"]) {
        const { items } = await agent({ section: "records", query, limit: 50 });
        const read = items.filter((e) => shown.has(e.id));
        assert.ok(read.some((e) => e.status === "planned"));
        for (const { id, status } of read) {
          const row = shown.get(id);
          assert.ok(
            [false, true].some(
              (isOpen) => studioState(status, row.kind, isOpen) === row.status,
            ),
            `${id}: ${status}, ${row.status}`,
          );
        }
      }
      const { entity } = await agent({ section: "record", id: "plan:N1" });
      assert.equal(entity.status, "planned");
      for (const [offset, limit] of [
        [0, 40],
        [40, 50],
        [90, 50],
      ]) {
        const read = await client.callTool({
          name: "read_architecture",
          arguments: { section: "work", offset, limit },
        });
        const answer = read.structuredContent;
        assert.ok(answer && !read.isError, JSON.stringify(read));
        const common = Object.fromEntries(
          Object.entries(answer).filter(
            ([key]) =>
              !["total", "offset", "items", "nextOffset"].includes(key),
          ),
        );
        // Byte for byte the whole list paged, as MCP paged it.
        assert.equal(
          JSON.stringify(answer),
          JSON.stringify({
            ...common,
            total: whole.length,
            offset,
            items: whole.slice(offset, offset + limit),
            nextOffset: offset + limit < whole.length ? offset + limit : null,
          }),
        );
      }
    } finally {
      await client.close();
      await server.close();
    }
    // A later page carries the first page's key: after a save, the
    // revision's code checks read otherwise (it is no longer the head), so
    // the page is refused as stale rather than overlapping or skipping.
    const first = await ok(
      `architecture/work?revision=${revision}&origin=authored&limit=40`,
    );
    await changePlanVersion({
      root,
      action: "plan",
      items: [{ item: "D0", title: "d0 again" }],
    });
    const stale = await call(
      `architecture/work?revision=${revision}&origin=authored&offset=40&limit=40&key=${first.key}`,
    );
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.match(stale.body.error, /read it again from the start/);
    assert.notEqual(
      (await ok(`architecture/work?revision=${revision}&origin=authored`)).key,
      first.key,
    );
  });
  // A notice the kernel drops (a full event queue, which Node does not
  // report) leaves reads to the watch's word no longer than its lifetime:
  // within it a read is not checked, after it a read checks in full.
  // Held from before Studio starts, so its start-up load waits for it. The
  // vouch's clock is the test's from then on too, so every check the block
  // makes is timed on it (a vouch timed on the real clock would read as
  // fresh, however far the test's clock moves).
  const { setVouchClock } = await import(
    "../dist/architecture/design-vouch.js"
  );
  let startLock,
    startDocument,
    now = 0,
    restoreClock = () => {};
  await withStudio(
    async ({ app, ok, root }) => {
      const {
        vouchLifetimeMs,
        vouchedReads,
        vouchedChecks,
        renewalEnded,
        renewVouchWith,
        vouchRenewals,
      } = await import("../dist/architecture/design-vouch.js");
      const { written } = await import("../dist/architecture/design-marks.js");
      const { designLockWaited } = await import(
        "../dist/architecture/design-lock.js"
      );
      const { loadDesignTextForRead } = await import(
        "../dist/architecture/design-read.js"
      );
      // A notice arriving while Studio's start-up load runs (the document
      // edited again, which the watch's own load waits for the lock to
      // load): a read arriving then does not take the start-up load's
      // outcome, and checks on its own.
      await designLockWaited(root, (w) => w.queued + w.polling === 1);
      await writeFile(startDocument, "Edited while Studio started\n");
      await designLockWaited(root, (w) => w.queued + w.polling === 2);
      const startUp = vouchedChecks(app.service.root);
      const read = loadDesignTextForRead(app.service.root);
      startLock.exec("ROLLBACK");
      startLock.close();
      await read;
      // One that began after it. How many is not said: telling the screens of
      // the start-up load reads the head, which checks too if it comes before
      // the watch has handled the notice.
      assert.ok(vouchedChecks(app.service.root) > startUp);
      await app.designLoaded;
      while (app.design.loading) await app.design.loading;
      try {
        const titleOf = async () => {
          const reading = await openArchitectureStore(root, {
            readOnly: true,
          });
          try {
            return planRecordsReader(
              reading.db,
              () => {
                throw Error("The rows are current");
              },
              storeNativePlan(reading, storeActiveRevisionId(reading)),
            ).record("R1")?.title;
          } finally {
            closeArchitectureStore(reading);
          }
        };
        await ok("overview");
        // Past the lifetime with nothing changed, a read is answered at once
        // (vouched for) and starts the vouch's renewal, a read-only check off
        // the main thread: the read after it is vouched for, with no check.
        const counts = () => [
          vouchedChecks(app.service.root),
          vouchedReads(app.service.root),
        ];
        now = vouchLifetimeMs;
        const [checksAt, readsAt] = counts();
        await ok("overview");
        assert.deepEqual(counts(), [checksAt + 1, readsAt + 1]);
        await renewalEnded(app.service.root);
        await ok("overview");
        assert.deepEqual(counts(), [checksAt + 1, readsAt + 2]);
        // A renewal's answer, the folder found as the store holds it, renews
        // the vouch only when the watch counted nothing meanwhile and the
        // digest the folder was compared with is the vouch's.
        const heldNow = () => {
          const db = new DatabaseSync(storagePath(root, "planning"), {
            readOnly: true,
          });
          try {
            return String(
              db.prepare("SELECT value FROM meta WHERE key = ?").get(written)
                .value,
            );
          } finally {
            db.close();
          }
        };
        const renewsWith = async (meanwhile, digest = heldNow()) => {
          await ok("overview");
          const before = vouchRenewals(app.service.root);
          let answer;
          renewVouchWith(
            app.service.root,
            () => new Promise((resolve) => (answer = resolve)),
          );
          await meanwhile();
          answer({ matched: true, folders: [""], digest });
          await renewalEnded(app.service.root);
          return vouchRenewals(app.service.root) - before;
        };
        assert.equal(await renewsWith(async () => {}), 1);
        const record = join(root, ".pymtheg/design/plan/records/R1.json");
        assert.equal(
          await renewsWith(async () => {
            const noticed = app.design.noticed;
            await writeFile(record, await readFile(record, "utf8"));
            await until(() => app.design.noticed > noticed);
          }),
          0,
        );
        while (app.design.loading) await app.design.loading;
        assert.equal(await renewsWith(async () => {}, "another folder"), 0);
        // Not renewed: the next read checks in full, and vouches again.
        await ok("overview");
        // The watch's events lost, as a full kernel queue loses them. (A
        // watch of the whole tree that has ended is found out by the next
        // read, whose own mark does not come: there, only its notices are.)
        if (app.design.watch.recursive) app.design.watch.changed = () => {};
        else
          for (const watcher of app.design.watch.watchers.values())
            watcher.close();
        const r1 = join(root, ".pymtheg/design/plan/records/R1.json");
        await writeFile(
          r1,
          JSON.stringify(
            { ...JSON.parse(await readFile(r1, "utf8")), title: "Unnoticed" },
            null,
            2,
          ) + "\n",
        );
        await ok("overview");
        assert.equal(await titleOf(), "Kept");
        // Past the vouch's lifetime, a read it still holds for exactly is
        // answered at once and starts one renewal, which a read meanwhile
        // does not start again. The renewal never loads: the edit whose
        // notice was lost makes it withdraw the vouch, and the next read
        // checks in full and loads it.
        // (Both are begun at once: the second would wait for the watch while
        // the renewal ends.)
        now = 3 * vouchLifetimeMs - 1;
        const [checksBefore, readsBefore] = counts();
        assert.deepEqual(
          await Promise.all([
            loadDesignTextForRead(app.service.root),
            loadDesignTextForRead(app.service.root),
          ]),
          ["current", "current"],
        );
        assert.deepEqual(counts(), [checksBefore + 1, readsBefore + 2]);
        await renewalEnded(app.service.root);
        assert.equal(await titleOf(), "Kept");
        now = 3 * vouchLifetimeMs + 2000;
        await ok("overview");
        assert.equal(vouchedChecks(app.service.root), checksBefore + 2);
        assert.equal(await titleOf(), "Unnoticed");
        // One watch of the whole tree covers a folder made or replaced too.
        if (app.design.watch.recursive) return;
        // A folder made with its notice lost is read by the next full
        // check, but not watched: no read is vouched for while it is there.
        const design = join(root, ".pymtheg/design");
        const notes = join(design, "documents/notes");
        const noteText = async () => {
          const reading = await openArchitectureStore(root, {
            readOnly: true,
          });
          try {
            const head = storeActiveRevisionId(reading);
            return storeHasDocument(reading, "notes/a.md", head)
              ? readStoreDocument(reading, head, "notes/a.md").text
              : null;
          } finally {
            closeArchitectureStore(reading);
          }
        };
        await mkdir(notes);
        await writeFile(join(notes, "a.md"), "First\n");
        now = 5 * vouchLifetimeMs;
        await ok("overview");
        await renewalEnded(app.service.root);
        await ok("overview");
        assert.equal(await noteText(), "First\n");
        await writeFile(join(notes, "a.md"), "Second\n");
        await ok("overview");
        assert.equal(await noteText(), "Second\n");
        await rm(notes, { recursive: true });
        await ok("overview");
        assert.equal(await noteText(), null);
        // With every folder watched again a read is vouched for; a folder
        // then replaced unnoticed is not watched, and the next read checks.
        const spared = vouchedReads(root);
        await ok("overview");
        assert.equal(vouchedReads(root), spared + 1);
        const records = join(design, "plan/records");
        const copy = join(root, "records-copy");
        await cp(records, copy, { recursive: true });
        await writeFile(
          join(copy, "R1.json"),
          JSON.stringify(
            {
              ...JSON.parse(await readFile(join(copy, "R1.json"), "utf8")),
              title: "Swapped",
            },
            null,
            2,
          ) + "\n",
        );
        await rename(records, join(root, "records-before"));
        await rename(copy, records);
        await ok("overview");
        assert.equal(await titleOf(), "Swapped");
      } finally {
        restoreClock();
      }
    },
    async (root) => {
      await createRequirement({
        root,
        id: "R1",
        title: "Kept",
        trust: "source-only",
      });
      // A document the store does not hold yet, so the start-up load needs
      // the lock.
      startDocument = join(root, ".pymtheg/design/documents/at-start.md");
      await mkdir(dirname(startDocument), { recursive: true });
      await writeFile(startDocument, "Added before Studio started\n");
      startLock = new DatabaseSync(
        join(dirname(storagePath(root, "planning")), "design.lock"),
      );
      startLock.exec("BEGIN IMMEDIATE");
      restoreClock = setVouchClock(() => now);
    },
  );
  restoreClock();
  // Closing Studio drops the project's kept code statuses; however many
  // projects are read in turn, at most a few keep answers.
  assert.equal(keptProjects(), 0);
  for (let i = 0; i <= keptProjectLimit + 2; i++)
    keptAnswer(
      `/project-${i}`,
      "code statuses",
      () => "state",
      () => i,
    );
  assert.equal(keptProjects(), keptProjectLimit);
  for (let i = 0; i <= keptProjectLimit + 2; i++)
    await forgetKeptAnswers(`/project-${i}`);
});

/** A plan whose records are found by accents, tickets and what they say. */
const manyNames = JSON.stringify({
  schema: "pymtheg.plan/v1",
  items: [
    { ...newPlanItem("P1"), title: "Kept" },
    ...["Café", "Größe", "Résumé"].map((title, n) => ({
      ...newPlanItem("N" + n),
      title,
    })),
    {
      ...newPlanItem("K1"),
      title: "Give money back",
      tickets: ["SHOP-11", "SHOP-1", "#7"],
    },
    {
      ...newPlanItem("K2"),
      title: "Pay",
      tickets: ["SHOP-14"],
    },
    {
      ...newPlanItem("K3"),
      title: "Told",
      detail: "As shop-1 has it.",
    },
    {
      ...newPlanItem("K4"),
      title: "As it was",
      tickets: "[issue](link)",
    },
    ...Array.from({ length: 24 }, (_, n) => ({
      ...newPlanItem("W" + n),
      title: "Thing " + n,
      tickets: ["-" + n, `-${n}0`].map(
        (name) => (n < 8 ? "APP" : "WEB") + name,
      ),
    })),
    ...Array.from({ length: 14 }, (_, n) => ({
      ...newPlanItem("T" + n),
      title: "Note " + n,
      detail: "In a cafe, with a grosse, to resume.",
    })),
  ],
});
test("the overview lists the newest revisions and pages older ones from the store", () =>
  withStudio(
    async ({ app, ok, root }) => {
      const overview = await ok("architecture");
      assert.equal(overview.revisions.length, 100);
      assert.equal(overview.revisionTotal, 101);
      assert.equal(overview.revisionNextOffset, 100);
      assert.equal(overview.revisions[0].label, "r100");
      // A name typed without its accents is found before the many records that
      // only say that word, more of them than an answer holds.
      const search = (q) => ok("search?in=records&q=" + encodeURIComponent(q));
      for (const [typed, name] of [
        ["cafe", "Café"],
        ["grosse", "Größe"],
        ["resume", "Résumé"],
      ])
        assert.equal((await search(typed)).items[0]?.name, name);
      // A ticket leads to its record: the whole of it before all that only
      // says it, and its beginning as well. It is told which one it was.
      for (const [typed, found] of [
        [
          "shop-1",
          [["plan:K1", "SHOP-1", "whole"], ["plan:K2", "SHOP-14"], ["plan:K3"]],
        ],
        ["SHOP-14", [["plan:K2", "SHOP-14", "whole"]]],
        ["#7", [["plan:K1", "#7", "whole"]]],
        ["K1", [["plan:K1"]]],
      ])
        assert.deepEqual(
          (await search(typed)).items.map(({ id, ticket, exact }) => [
            id,
            ...(ticket ? [ticket] : []),
            ...(exact ? ["whole"] : []),
          ]),
          found,
          typed,
        );
      // Each record counts once, however many of its tickets begin so. (One
      // record there uses the field for a text, and stops no search.)
      for (const [typed, count, more] of [
        ["app-", 8, false],
        ["web-", 12, true],
        ["as it was", 1, false],
      ]) {
        const answer = await search(typed);
        assert.deepEqual(
          [new Set(answer.items.map(({ id }) => id)).size, answer.more],
          [count, more],
          typed,
        );
      }
      // Without its accent this is two words, and this one letter four.
      for (const typed of ["a¨b", "ﷺ", "a\0b"]) await search(typed);
      const older = await ok("architecture/revisions?offset=100&limit=100");
      assert.deepEqual(
        older.items.map((r) => r.label),
        ["r0"],
      );
      // A summary overtaken by another process's save (leaving the store in
      // WAL form, which Studio reads from a copy it checks) each time it
      // opens the store answers from the one store it opened.
      const store = new URL("../dist/architecture/store.js", import.meta.url),
        planning = storagePath(root, "planning"),
        // The plan the newest revision holds, kept by each save.
        plan = JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [{ ...newPlanItem("P1"), title: "Kept" }],
        });
      const host = app.service.architecture.host,
        isClosed = host.isClosed;
      let saves = 0;
      host.isClosed = () => {
        const saved = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import * as s from ${JSON.stringify(store.href)};
            const w = await s.openArchitectureStore(${JSON.stringify(root)});
            await s.saveStoreCheckpoint(w, "overtaking", "test", [
              { path: "notes.md", text: "overtaking ${++saves}\\n" },
              { path: "architecture/plan.json", text: ${JSON.stringify(plan)} },
            ]);
            s.closeArchitectureStore(w);
            const { DatabaseSync } = await import("node:sqlite");
            const db = new DatabaseSync(${JSON.stringify(planning)});
            db.exec("PRAGMA journal_mode=WAL");
            db.close();`,
          ],
          { encoding: "utf8" },
        );
        assert.equal(saved.status, 0, saved.stderr);
        return isClosed();
      };
      let overtaken;
      try {
        overtaken = await ok("architecture?summary=1");
      } finally {
        host.isClosed = isClosed;
      }
      assert.ok(saves > 0);
      assert.equal(overtaken.index.id, overtaken.activeRevision);
      // Reads of a revision whose view Studio keeps (its plan from the
      // rows) still answer it after another writer saves a new revision
      // and Studio reopens its reader.
      const shown = overtaken.index.id;
      const reads = () =>
        Promise.all(
          [
            `architecture/records-page?revision=${shown}&limit=100`,
            `architecture/records?revision=${shown}&scope=plan`,
            `architecture/entities?revision=${shown}&id=plan%3AP1`,
            `architecture/resolve?revision=${shown}&target=plan%3AP1`,
          ].map((path) => ok(path)),
        );
      const before = await reads();
      const writer = await openArchitectureStore(root);
      try {
        await saveStoreCheckpoint(writer, "elsewhere", "test", [
          { path: "notes.md", text: "saved elsewhere\n" },
        ]);
      } finally {
        await closeArchitectureStore(writer);
      }
      assert.notEqual((await ok("architecture")).activeRevision, shown);
      assert.deepEqual(await reads(), before);
      assert.equal(before[0].revision, shown);
      assert.ok(before[0].items.some((r) => r.id === "plan:P1"));
      const third = await openArchitectureStore(root);
      try {
        await saveStoreCheckpoint(third, "names again", "test", [
          { path: "architecture/plan.json", text: manyNames },
        ]);
      } finally {
        await closeArchitectureStore(third);
      }
      // For a version it finds what that does not have, also where more than an
      // answer holds are in it; without words, the first that are to do.
      const inIt = Array.from({ length: 23 }, (_, n) => ({ item: "W" + n }));
      for (const change of [
        { action: "start", id: "v1" },
        { action: "plan", items: inIt },
      ])
        assert.equal((await post(app, "plan-versions", change)).status, 200);
      const outside = async (q) => {
        const { items, ...rest } = await ok(
          `search?in=records&notInVersion=v1&q=${q}`,
        );
        return [items.map(({ id }) => id.slice(5)).join(" "), rest];
      };
      for (const typed of ["thing", "web-"])
        assert.deepEqual(await outside(typed), ["W23", { more: false }]);
      assert.deepEqual(await outside(""), [
        "P1 N0 N1 N2 K1 K2 K3 K4",
        { more: true, total: 23, settled: 0 },
      ]);
      // Another plan that was brought in has records one can add as well, but
      // for an ID that this one has: that is this one's. And a record keeps
      // its place in the list whatever is changed of it.
      await ok("architecture/import", {
        label: "Another plan",
        documents: [
          {
            path: "other/plan.json",
            text: JSON.stringify({
              schema: "pymtheg.plan/v1",
              items: [
                { ...newPlanItem("O1"), title: "Weighs the parcel" },
                { ...newPlanItem("K2"), title: "Pay another way" },
              ],
            }),
          },
        ],
      });
      await ok("architecture/plan", {
        revision: (await ok("architecture")).index.id,
        label: "Rename",
        target: { document: "architecture/plan.json", originalId: "N0" },
        item: { ...newPlanItem("N0"), title: "Café au lait" },
      });
      for (const [typed, found] of [
        ["parcel", "O1"],
        ["pay", "K2"],
        ["shop-14", "K2"],
        ["cafe au", "N0"],
      ])
        assert.equal((await outside(typed))[0], found, typed);
      assert.deepEqual(await outside(""), [
        "P1 N0 N1 N2 K1 K2 K3 K4",
        { more: true, total: 24, settled: 0 },
      ]);
      for (const item of ["O1", "K2"])
        assert.equal(
          (
            await post(app, "plan-versions", {
              action: "plan",
              items: [{ item, expectedEntry: null }],
            })
          ).status,
          200,
        );
      assert.equal((await outside("pay"))[0], "");
    },
    async (root) => {
      await initializeWorkspace(root, "Many revisions", {
        trust: "source-only",
      });
      const store = await openArchitectureStore(root);
      try {
        for (let i = 0; i <= 100; i++)
          await saveStoreCheckpoint(store, "r" + i, "test", [
            { path: "notes.md", text: "version " + i + "\n" },
            ...(i === 100
              ? [
                  {
                    path: "architecture/plan.json",
                    text: manyNames,
                  },
                ]
              : []),
          ]);
      } finally {
        await closeArchitectureStore(store);
      }
      const db = new DatabaseSync(storagePath(root, "planning"));
      db.exec("PRAGMA journal_mode=WAL");
      db.close();
    },
  ));

test("what changed in the plan goes by one rule, to one end, and says what is not known", async () => {
  const { planChanges } = await import("../dist/architecture/plan-changes.js");
  /** The tables it reads, and a save of `[id, change, words]` for each row. */
  const plan = () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE checkpoints(id TEXT, label TEXT, source TEXT, created TEXT);
      CREATE TABLE checkpoint_log(ordinal INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint TEXT);
      CREATE TABLE checkpoint_parents(checkpoint TEXT PRIMARY KEY, parent TEXT);
      CREATE TABLE plan_records(id TEXT, kind TEXT, title TEXT);
      CREATE TABLE plan_record_links(source TEXT, kind TEXT, target TEXT);
      CREATE TABLE plan_record_history(seq INTEGER PRIMARY KEY AUTOINCREMENT, checkpoint TEXT, id TEXT, change TEXT, body TEXT)`);
    let n = 0;
    const save = (rows) => {
      const id = `save${++n}`;
      db.prepare("INSERT INTO checkpoints VALUES (?, ?, '', ?)").run(
        ...[id, id, dayOf(n)],
      );
      db.prepare("INSERT INTO checkpoint_log(checkpoint) VALUES (?)").run(id);
      for (const [record, change, extra] of rows)
        db.prepare(
          "INSERT INTO plan_record_history(checkpoint, id, change, body) VALUES (?, ?, ?, ?)",
        ).run(
          ...[id, record, change],
          change === "removed"
            ? null
            : JSON.stringify({ id: record, title: record, ...extra }),
        );
    };
    return { db, save };
  };
  const dayOf = (n) => `2026-01-0${n}T00:00:00.000Z`;
  const ids = (n) => Array.from({ length: n }, (_, i) => `R${i}`),
    told = ({ items }) =>
      items
        .filter((one) => one.is === "record")
        .map(({ id, change, times }) => [id, change, times]),
    // Every save can be opened from its line, whatever is known of it.
    savesIn = ({ items }) =>
      items.flatMap(({ saves }) => saves?.map(({ label }) => label) ?? []);
  // A record that a save only writes into another document did not change: not
  // in a line, nor among many, nor in the counts.
  const moved = plan();
  moved.save(ids(1100).map((id) => [id, "added"]));
  moved.save([
    ...ids(1100).map((id) => [id, "removed"]),
    ...ids(1100).map((id) => [id, "added"]),
    ["New", "added"],
  ]);
  const since = planChanges(moved.db, { since: dayOf(2) });
  assert.deepEqual(told(since), [["New", "new", 1]]);
  assert.deepEqual([since.counts.new, since.counts.isMore], [1, false]);
  moved.save(
    ids(11).flatMap((id) => [
      [id, "removed"],
      [id, "added"],
    ]),
  );
  assert.deepEqual(told(planChanges(moved.db, { since: dayOf(3) })), []);
  assert.deepEqual(savesIn(planChanges(moved.db, { since: dayOf(3) })), [
    "save3",
  ]);
  // Taken out and put back the same: that happened, in two saves.
  moved.save([["New", "removed"]]);
  moved.save([["New", "added"]]);
  assert.deepEqual(told(planChanges(moved.db, { since: dayOf(4) })), [
    ["New", "back", 2],
  ]);
  const { recordHistoryOf } = await import(
    "../dist/architecture/plan-changes.js"
  );
  // Before a change is the version it was made on, not the branch that was
  // imported in between; where that was not recorded, none.
  const branched = plan();
  branched.save([["R", "added", { title: "Base" }]]);
  branched.save([["R", "changed", { title: "Local" }]]);
  branched.save([]);
  branched.save([["R", "changed", { title: "Local again" }]]);
  branched.db.exec(
    `INSERT INTO checkpoint_parents VALUES ('save2', 'save1'), ('save3', 'save1'), ('save4', 'save2');
    INSERT INTO meta VALUES ('imported-saves', '[[3,3]]');
    UPDATE checkpoints SET source = 'Saved over MCP (design_documents)' WHERE id = 'save1'`,
  );
  const ofR = (ask = {}) => recordHistoryOf(branched.db, "R", ask);
  assert.equal(ofR().steps[0].was.title, "Local");
  // What the import and the saves before it changed is not known: they are
  // listed all the same.
  assert.deepEqual(told(planChanges(branched.db, {})), [["R", "changed", 1]]);
  assert.deepEqual(savesIn(planChanges(branched.db, {})), [
    "save3",
    "save2",
    "save1",
  ]);
  assert.deepEqual(
    [ofR().steps[0].before, ofR({ since: dayOf(4) }).before],
    ["save2", "save2"],
  );
  // Up to a version it tells of nothing later; of a branch it knows nothing.
  branched.db.exec(
    "INSERT INTO meta VALUES ('active', 'save4'); INSERT INTO checkpoint_parents VALUES ('save1', NULL)",
  );
  // Once it is known which saves are the plan's own, all of them are known; the
  // branch is only there to be opened.
  const known = planChanges(branched.db, {});
  assert.deepEqual(
    [told(known), known.notKept],
    [[["R", "new", 3]], undefined],
  );
  assert.deepEqual(savesIn(known), ["save3"]);
  const upTo = (upToVersion) => ofR({ upToVersion });
  assert.deepEqual(
    upTo("save2").steps.map(({ revision }) => revision),
    ["save2", "save1"],
  );
  assert.deepEqual([upTo("save3").steps, upTo("save3").isNotKnown], [[], true]);
  branched.db.exec("DELETE FROM checkpoint_parents");
  assert.equal(ofR().steps[0].before, undefined);
  // One that is new was written down by who did that, whoever changed it since.
  branched.db.exec("UPDATE meta SET value = '[]' WHERE key = 'imported-saves'");
  assert.equal(ofR().change.change, "new");
  assert.deepEqual(ofR().made, { at: dayOf(1), by: "agent" });
  // An agent's program by the name it gave itself; a save that has none, and an
  // older version, know that it was one.
  branched.db.exec(
    "UPDATE checkpoints SET source = 'Saved by some-agent over MCP (plan_versions)' WHERE id = 'save1'",
  );
  assert.deepEqual(ofR().made, {
    ...{ at: dayOf(1), by: "agent", agent: "some-agent" },
  });
  assert.notEqual(ofR().change.by, "agent");
  // Up to a version, what else is spoken of has the name it had there.
  const renamed = plan();
  renamed.save([["Parent", "added", { title: "Original name" }]]);
  renamed.save([["Child", "added", { title: "Child", parent: "plan:Parent" }]]);
  renamed.save([["Parent", "changed", { title: "Future name" }]]);
  renamed.db.exec(
    `INSERT INTO checkpoint_parents VALUES ('save2', 'save1'), ('save3', 'save2');
    INSERT INTO meta VALUES ('active', 'save3');
    INSERT INTO plan_records VALUES ('Parent', 'requirement', 'Future name')`,
  );
  const parentIn = (upToVersion) =>
    recordHistoryOf(renamed.db, "Child", { upToVersion }).names["plan:Parent"];
  assert.deepEqual(
    [parentIn("save2"), parentIn("save3"), parentIn(undefined)],
    ["Original name", "Future name", "Future name"],
  );
  // One that got another ID has the changes from before with it, page by page;
  // where they cannot be found it says only that it had another one.
  const numbered = plan(),
    now = (title, ...previousIds) => ({
      title,
      ...(previousIds.length ? { previousIds } : {}),
    });
  numbered.save([["R1", "added", now("One")]]);
  numbered.save([["R1", "changed", now("One again")]]);
  numbered.save([
    ["R1", "removed"],
    ["R2", "added", now("One again", "R1")],
  ]);
  // Another one has its first ID by now.
  numbered.save([["R1", "added", now("Another")]]);
  numbered.save([
    ["R2", "removed"],
    ["R3", "added", now("One again", "R1", "R2")],
  ]);
  numbered.save([["R3", "changed", now("One at last", "R1", "R2")]]);
  numbered.save([["R9", "added", now("Came so", "R8")]]);
  const stepsOf = (id, before) =>
    recordHistoryOf(numbered.db, id, { before }).steps.map(
      ({ id, change, hadId, revision }) =>
        `${revision} ${id} ${change}${hadId ? ` was ${hadId}` : ""}`,
    );
  const all = [
    "save6 R3 changed",
    "save5 R3 changed was R2",
    "save3 R2 changed was R1",
    "save2 R1 changed",
    "save1 R1 new",
  ];
  assert.deepEqual(stepsOf("R3"), all);
  const seqOf = (id, checkpoint) =>
    numbered.db
      .prepare(
        "SELECT min(seq) AS n FROM plan_record_history WHERE id = ? AND checkpoint = ?",
      )
      .get(id, checkpoint).n;
  for (const [i, line] of all.entries()) {
    const [save, id] = line.split(" ");
    assert.deepEqual(stepsOf("R3", seqOf(id, save)), all.slice(i + 1), line);
  }
  assert.deepEqual(stepsOf("R9"), ["save7 R9 new was R8"]);
  const alone = recordHistoryOf(numbered.db, "R3", { since: dayOf(5) });
  assert.deepEqual(
    [alone.change.change, alone.change.hadId, alone.change.was.title],
    ["changed", "R2", "One again"],
  );
  // One that took an ID which another gave up has none of its changes, also
  // where it has a further one by now; one that was taken out and came back
  // has all of its own.
  numbered.save([["R1", "changed", now("Another now")]]);
  numbered.save([
    ["R1", "removed"],
    ["R4", "added", now("Another now", "R1")],
  ]);
  numbered.save([["R9", "removed"]]);
  numbered.save([["R9", "added", now("Came so")]]);
  assert.deepEqual(stepsOf("R4"), [
    "save9 R4 changed was R1",
    "save8 R1 changed",
    "save4 R1 new",
  ]);
  assert.deepEqual(
    stepsOf("R9").map((line) => line.split(" ").slice(2).join(" ")),
    ["new", "gone", "new was R8"],
  );
  // Before the time it stood under the ID of then, and from an earlier
  // version one comes back to the one it has now.
  numbered.db.exec(
    `INSERT INTO checkpoint_parents VALUES ('save1', NULL), ${Array.from({ length: 10 }, (_, i) => `('save${i + 2}', 'save${i + 1}')`).join()};
    INSERT INTO meta VALUES ('active', 'save11')`,
  );
  const inNumbered = (id, ask) => recordHistoryOf(numbered.db, id, ask);
  const {
    change: sum,
    before: earlier,
    idBefore,
  } = inNumbered("R3", {
    since: dayOf(2),
  });
  assert.deepEqual(
    [sum.times, sum.change, sum.hadId, earlier, idBefore],
    [4, "changed", "R1", "save1", "R1"],
  );
  assert.deepEqual(
    [
      inNumbered("R1", { upToVersion: "save2" }).idNow,
      inNumbered("R1", { upToVersion: "save4" }).idNow,
      inNumbered("R3", { upToVersion: "save5" }).idNow,
    ],
    ["R3", "R4", undefined],
  );
  // It is the same one also where it says still which ID it had, and where the
  // plan was taken back to before it got another one.
  numbered.save([["R4", "removed"]]);
  numbered.save([["R4", "added", now("Another now", "R1")]]);
  const cameBackAs = [
    "save13 R4 new",
    "save12 R4 gone",
    "save9 R4 changed was R1",
    "save8 R1 changed",
    "save4 R1 new",
  ];
  assert.deepEqual(stepsOf("R4"), cameBackAs);
  numbered.save([
    ["R4", "removed"],
    ["R1", "added", now("Another")],
  ]);
  assert.deepEqual(stepsOf("R1"), ["save14 R1 changed was R4", ...cameBackAs]);
  assert.equal(inNumbered("R1", { upToVersion: "save4" }).idNow, undefined);
  assert.equal(inNumbered("R4", { upToVersion: "save9" }).idNow, "R1");
  // What a record was part of is the one that had that ID then: another ID for
  // it is no change of where it belongs, whoever has the old one by now.
  const family = plan();
  family.save([
    ["R1", "added", now("Alpha")],
    ["C1", "added", { title: "Child", parent: "plan:R1" }],
  ]);
  family.save([
    ["R1", "removed"],
    ["R2", "added", now("Alpha", "R1")],
    ["C1", "changed", { title: "Child", parent: "plan:R2" }],
  ]);
  family.save([["R1", "added", now("Replacement")]]);
  const child = recordHistoryOf(family.db, "C1", { since: dayOf(2) });
  assert.deepEqual(child.names, { "plan:R2": "Alpha" });
  assert.deepEqual(
    [child.change, ...child.steps].map(({ was, now }) => [
      was?.parent,
      now.parent,
    ]),
    [
      ["plan:R2", "plan:R2"],
      ["plan:R2", "plan:R2"],
      [undefined, "plan:R2"],
    ],
  );
  assert.deepEqual(planChanges(family.db, { since: dayOf(2) }).names, {
    "plan:R2": "Alpha",
  });
  // The first are records, whatever else was saved in between.
  const mixed = plan();
  mixed.save([
    ["A", "added"],
    ["B", "added"],
    ["C", "added"],
  ]);
  mixed.save([]);
  mixed.save([["A", "changed", { title: "A now" }]]);
  assert.deepEqual(
    planChanges(mixed.db, { first: 3 }).first.map(({ id }) => id),
    ["A", "C", "B"],
  );
  // The first save was taken out and came back by an import: it has a later
  // number than those that were saved on it. What was before them is not known.
  const cameBack = plan();
  cameBack.save([["R", "added", { title: "First" }]]);
  cameBack.save([["R", "changed", { title: "Second" }]]);
  cameBack.save([["Other", "added"]]);
  cameBack.db.exec(
    `INSERT INTO checkpoint_parents VALUES ('save1', NULL), ('save2', 'save1'), ('save3', 'save2');
    INSERT INTO meta VALUES ('active', 'save3')`,
  );
  const firstOf = (upToVersion) => {
    const { steps, isNotKnown } = recordHistoryOf(cameBack.db, "R", {
      upToVersion,
    });
    return [steps.map(({ revision }) => revision), isNotKnown];
  };
  assert.deepEqual(firstOf("save1"), [["save1"], undefined]);
  cameBack.db.exec(
    `UPDATE checkpoint_log SET ordinal = 4 WHERE checkpoint = 'save1';
    DELETE FROM plan_record_history WHERE checkpoint = 'save1';
    INSERT INTO meta VALUES ('imported-saves', '[[4,4]]')`,
  );
  assert.deepEqual(firstOf("save1"), [[], true]);
  assert.deepEqual(
    [
      planChanges(cameBack.db, {}).notKept.lost,
      told(planChanges(cameBack.db, {})),
    ],
    [
      1,
      [
        ["Other", "new", 1],
        ["R", "changed", 1],
      ],
    ],
  );
  // A plan from before the changes of records were kept, which has none: its
  // saves are told all the same, each with the version it was made on.
  const none = plan();
  none.save([]);
  none.save([]);
  none.db.exec(
    "DROP TABLE plan_record_history; INSERT INTO checkpoint_parents VALUES ('save2', 'save1')",
  );
  const [line, ...others] = planChanges(none.db, {}).items;
  assert.deepEqual(
    [others.length, line.saves.map((one) => [one.label, one.before])],
    [
      0,
      [
        ["save2", "save1"],
        ["save1", undefined],
      ],
    ],
  );
  // Every page ends where the first one did, whatever is saved meanwhile.
  const pages = plan();
  for (let i = 0; i < 6; i++)
    pages.save(ids(8).map((id) => [`${id} of ${i}`, "added"]));
  const first = planChanges(pages.db, {});
  pages.save([["R0 of 0", "changed", { title: "Another" }]]);
  const second = planChanges(pages.db, {
    before: first.next,
    upTo: first.upTo,
  });
  assert.deepEqual([first.items.length, second.items.length], [40, 8]);
  assert.equal(second.items.at(-1).now.title, "R0 of 0");
  // It has the name of then, though the plan has another one by now.
  pages.db.exec(
    "INSERT INTO plan_records VALUES ('R0 of 0', 'requirement', 'Another')",
  );
  const goOn = { before: first.next, upTo: first.upTo };
  assert.equal(planChanges(pages.db, goOn).items.at(-1).title, "R0 of 0");
  // What an import brings meanwhile takes nothing from the pages before it.
  pages.save([]);
  pages.db.exec("INSERT INTO meta VALUES ('imported-saves', '[[8,8]]')");
  assert.equal(planChanges(pages.db, goOn).items.length, 8);
  // What is taken out meanwhile is said to be not known on a further page too.
  for (const table of ["checkpoint_log", "plan_record_history"])
    pages.db.exec(`DELETE FROM ${table} WHERE checkpoint = 'save1'`);
  const gone = planChanges(pages.db, goOn);
  assert.deepEqual([gone.items, gone.notKept.lost], [[], 1]);
  // What was settled before the time is no decision of it.
  const by = { name: "Sam", is: "person" },
    question = (...answers) => ({ kind: "question", asked: { by }, answers }),
    hourly = { by, at: dayOf(1), words: "Hourly" },
    choices = [
      { id: "a", title: "Weekly" },
      { id: "b", title: "Daily" },
    ];
  const asked = plan();
  asked.save([["Q", "added", question(hourly)]]);
  asked.save([
    [
      "Q",
      "changed",
      question(hourly, { by, at: dayOf(2), choices, words: "Or so?" }),
    ],
  ]);
  const [offer] = planChanges(asked.db, { since: dayOf(2) }).items;
  assert.deepEqual([offer.answer, offer.said], [undefined, 1]);
  assert.deepEqual(planChanges(asked.db, {}).items[0].answer, {
    title: "Hourly",
    by: "Sam",
  });
  // Known to be nothing, and not known: saves that were taken out, and those of
  // another checkout.
  assert.equal(planChanges(asked.db, { since: dayOf(3) }).notKept, undefined);
  const pruned = plan();
  for (const id of ids(5)) pruned.save([[id, "added"]]);
  for (const table of ["checkpoint_log", "plan_record_history"])
    pruned.db.exec(
      `DELETE FROM ${table} WHERE checkpoint IN ('save1','save2','save3','save4')`,
    );
  const left = planChanges(pruned.db, { since: dayOf(1) });
  assert.deepEqual(
    [left.counts.new, left.notKept],
    [1, { lost: 4, keptFrom: dayOf(5) }],
  );
  assert.equal(planChanges(pruned.db, { since: dayOf(6) }).notKept, undefined);
  const brought = plan();
  brought.save([]);
  brought.save([]);
  brought.db.exec("INSERT INTO meta VALUES ('imported-saves', '[[1,2]]')");
  assert.deepEqual(planChanges(brought.db, { since: dayOf(1) }).notKept, {
    lost: 2,
  });
  // Known is it from the plan's own next save on, though a branch was imported
  // before that one, with a time of its own.
  const both = plan();
  for (const rows of [[], [], [["R1", "added"]]]) both.save(rows);
  both.db.exec(
    `INSERT INTO checkpoint_parents VALUES ('save1', NULL), ('save2', 'save1'), ('save3', 'save1');
    INSERT INTO meta VALUES ('active', 'save3'), ('imported-saves', '[[1,1],[2,2]]')`,
  );
  assert.deepEqual(planChanges(both.db, {}).notKept, {
    ...{ lost: 1, keptFrom: dayOf(3) },
  });
  brought.save([["R1", "added"]]);
  assert.deepEqual(planChanges(brought.db, { since: dayOf(1) }).notKept, {
    ...{ lost: 2, keptFrom: dayOf(3) },
  });
  // One's own decision on a question that has no answer yet is one of its own.
  const own = plan();
  own.db
    .exec(`INSERT INTO plan_records VALUES ('Q', 'question', 'Q'), ('D', 'decision', 'D');
    INSERT INTO plan_record_links VALUES ('plan:D', 'satisfies', 'plan:Q')`);
  own.save([
    ["Q", "added", question()],
    ["D", "added", { kind: "decision" }],
  ]);
  assert.deepEqual(told(planChanges(own.db, {})), [
    ["D", "new", 1],
    ["Q", "new", 1],
  ]);
  // Two versions beside each other: what Pymtheg keeps for itself is no document
  // that somebody wrote, wherever it lies; what somebody wrote is one, wherever
  // it lies.
  const { planCompared, versionAt } = await import(
    "../dist/architecture/plan-compared.js"
  );
  const root = await mkdtemp(join(tmpdir(), "pym-arch-compared-")),
    store = await openArchitectureStore(root);
  try {
    const page = { path: "a.md", text: "One" },
      kept = (name, version) => ({
        path: `brought/${name}.json`,
        text: JSON.stringify({ schema: `pymtheg.${name}/v1`, version }),
      });
    const was = await saveStoreCheckpoint(store, "Was", "test", [
      ...[page, kept("import", 1)],
    ]);
    const now = await saveStoreCheckpoint(store, "Now", "test", [
      { ...page, text: "Two" },
      ...["import", "heading-identities"].map((name) => kept(name, 2)),
      { path: ".pymtheg-imports/mine.json", text: '{"mine": true}' },
      { path: "data-1.json", text: "[1]" },
    ]);
    const { documents, records, previous } = await planCompared(store, {
      ...{ current: now.id, previous: was.id, withRecords: false },
    });
    assert.deepEqual(
      [documents.count, documents.first.map(({ path }) => path)],
      [3, [".pymtheg-imports/mine.json", "a.md", "data-1.json"]],
    );
    assert.deepEqual([records, previous], [undefined, was.id]);
    // Of many so many are sent, and which one was the last at a time is known.
    const { documents: few } = await planCompared(store, {
      ...{ current: now.id, previous: was.id, withRecords: false, most: 1 },
    });
    assert.deepEqual([few.count, few.first.length], [3, 1]);
    assert.equal(versionAt(store, "2000-01-01T00:00:00.000Z"), undefined);
    assert.equal(versionAt(store, "9999-01-01T00:00:00.000Z"), now.id);
    // Records come with what is in them there and here: the first five.
    const planOf = (...items) => [
      {
        path: "architecture/plan.json",
        text: JSON.stringify({ schema: "pymtheg.plan/v1", items }),
      },
    ];
    const one = (id, more = {}) => ({ ...newPlanItem(id), title: id, ...more });
    const here = await saveStoreCheckpoint(store, "Here", "test", [
      ...planOf(one("Part"), one("R", { detail: "Three euros." }), one("Gone")),
    ]);
    const there = await saveStoreCheckpoint(store, "There", "test", [
      ...planOf(
        one("Part"),
        one("R", { detail: "Four euros.", parent: "plan:Part" }),
        ...ids(7).map((id) => one(`New${id}`)),
      ),
    ]);
    const both = await planCompared(store, {
      ...{ current: there.id, previous: here.id, withRecords: true },
    });
    const { added, changed, removed, names } = both.records;
    assert.deepEqual(
      changed.first.map(({ id, was, now }) => [id, was.detail, now.detail]),
      [["plan:R", "Three euros.", "Four euros."]],
    );
    assert.deepEqual(names, { was: {}, now: { "plan:Part": "Part" } });
    assert.deepEqual(
      [added.count, added.first.filter(({ now }) => now).length],
      [7, 5],
    );
    assert.deepEqual(
      [removed.first[0].was.id, removed.first[0].now],
      ["Gone", undefined],
    );
    assert.equal(both.documents.count, 0);
    // Another record can have another name there: each side has its own.
    const named = async (title, ...items) =>
        saveStoreCheckpoint(
          store,
          title,
          "test",
          planOf({ ...one("A"), title }, ...items),
        ),
      alpha = await named("Alpha", one("Child", { parent: "plan:A" })),
      beta = await named("Beta", one("Other", { parent: "plan:A" }));
    const sides = await planCompared(store, {
      ...{ current: beta.id, previous: alpha.id, withRecords: true },
    });
    assert.deepEqual(sides.records.names, {
      was: { "plan:A": "Alpha" },
      now: { "plan:A": "Beta" },
    });
    // Two arrive at the same plan: there is nothing to take from the other's
    // line, so nothing is written, nor that somebody looked at it.
    const own = await openArchitectureStore(await mkdtemp(join(root, "own-"))),
      { restoreCheckpoint } = await import(
        "../dist/architecture/plan-restore.js"
      );
    await importStoreHistory(own, exportStoreHistory(store));
    const same = planOf(one("Same")),
      theirs = await saveStoreCheckpoint(own, "Theirs", "test", same);
    await saveStoreCheckpoint(store, "Ours", "test", same);
    await importStoreHistory(store, exportStoreHistory(own));
    closeArchitectureStore(own);
    const before = [storeBranchCounts(store), storeActiveRevisionId(store)];
    assert.equal(before[0].unreviewed, 1);
    // Another's line, which came last, was never the plan here.
    assert.equal(versionAt(store, "9999-01-01T00:00:00.000Z"), before[1]);
    await restoreCheckpoint({ root, checkpoint: theirs.id, source: "test" });
    assert.deepEqual(
      [storeBranchCounts(store), storeActiveRevisionId(store)],
      before,
    );
  } finally {
    closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});
