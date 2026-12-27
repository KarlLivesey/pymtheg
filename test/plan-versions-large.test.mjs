// SPDX-License-Identifier: MIT
// A plan with more records than any page shows. It computes for long, which
// tests in the same process would wait for: it has a file of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { packedText, unpackText } from "../dist/storage/packed-text.js";
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { storagePath } from "../dist/storage/local.js";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequirement } from "../dist/architecture/code-links.js";
import {
  changePlanVersion,
  planItemDetail,
  planVersionStatus,
} from "../dist/architecture/plan-versions-store.js";
import { progressContext } from "../dist/architecture/plan-progress.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import {
  registryDocument,
  sourceRegistry,
} from "../dist/architecture/import-merge.js";
import * as studio from "../dist/studio/service.js";
import * as edits from "../dist/architecture/edits.js";
import { startVersion as startVersionRows } from "../dist/architecture/plan-versions-table.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  readStoreDocument,
  readStoreIndex,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeDocumentPaths,
} from "../dist/architecture/store.js";
import { factsRule } from "../dist/architecture/plan-rows.js";
import { nativeRecordsOfRows } from "../dist/architecture/native-rows.js";
import { planVisits } from "../dist/architecture/model-documents.js";
import { storeNativePlan } from "../dist/architecture/plan-pages.js";
import { fullNext } from "../dist/architecture/design-next.js";
import { loadDesignText } from "../dist/architecture/design-load.js";
import {
  scanDesignFolder,
  stateDigest,
  streamedDigest,
} from "../dist/architecture/design-folder.js";
import { writer, project } from "./code-links-fixture.ts";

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
