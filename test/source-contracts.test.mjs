// SPDX-License-Identifier: MIT
// Plans linked to source declarations: captured identities, read-only pages,
// change review, stale-save refusal and replacement suggestions.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import {
  sourceCatalogue,
  affectedSourceContracts,
} from "../dist/architecture/source-contracts.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as sourceCatalogues from "../dist/studio/service-source-catalogue.js";
import { sourceContractDetail } from "../dist/studio/service-source-detail.js";

const signal = new AbortController().signal;
async function withService(use) {
  const root = mkdtempSync(join(tmpdir(), "pym-source-contracts-"));
  const box = { service: studio.createStudioService(root) };
  try {
    return await use(root, box);
  } finally {
    await studio.close(box.service);
    rmSync(root, { recursive: true, force: true });
  }
}
const plan = (id, targets, extra = {}) => ({
  ...newPlanItem(id),
  title: id,
  links: targets.map((target) => ({ kind: "depends-on", target })),
  ...extra,
});
const edit = (record, id) => ({
  document: record.entity.document,
  originalId: id,
});
const hasWork = (work, id, kind, target) =>
  work.some(
    (w) => w.id === id && w.kind === kind && (!target || w.target === target),
  );

test("source planning identities and hashes follow semantics rather than positions", () => {
  const root = mkdtempSync(join(tmpdir(), "pym-source-links-"));
  try {
    const file = join(root, "pay.pym");
    const source =
      "type Order = { amount: Nat }; flow pay(order: Order) -> Bool { return order.amount > 0; } flow unrelated() -> Bool { return true; }";
    const capture = (text) => {
      writeFileSync(file, text);
      return sourceCatalogue(analyseFile(file, () => {}, { root }).ir, root);
    };
    const before = capture(source);
    assert.equal(
      before.entries.find((e) => e.name === "pay").id,
      "source:pay.pym#pay",
    );
    const formatted = capture(
      "// Comment changes do not change the design\n" +
        source.replaceAll(";", ";\n"),
    );
    assert.deepEqual([...affectedSourceContracts(before, formatted)], []);
    const affected = affectedSourceContracts(
      before,
      capture(source.replace("amount: Nat", "amount: Int")),
    );
    assert.ok(affected.has("source:pay.pym#Order"));
    assert.ok(affected.has("source:pay.pym#pay"));
    assert.ok(!affected.has("source:pay.pym#unrelated"));
    assert.ok(
      affectedSourceContracts(
        before,
        capture(source.replace("order.amount > 0", "order.amount > 1")),
      ).has("source:pay.pym#pay"),
    );
    const broken = capture("flow pay( {");
    assert.deepEqual(broken.incompleteFiles, ["pay.pym"]);
    assert.ok(broken.diagnostics.some((d) => d.code === "P002"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("source catalogue pages are read-only snapshots, stable across edits and filterable by file", () =>
  withService(async (root, { service }) => {
    const file = join(root, "source.pym");
    writeFileSync(
      file,
      Array.from({ length: 60 }, (_, i) => `op work${i}(n: Nat) -> Unit;`).join(
        "\n",
      ),
    );
    writeFileSync(
      join(root, "selected.pym"),
      "flow chosen(stock: Map<String, Nat>) -> Nat { return stock.size; }",
    );
    const first = await sourceCatalogues.page(
      service.sources,
      { limit: 20 },
      signal,
    );
    assert.equal(first.total, 61);
    assert.equal(first.items.length, 20);
    assert.equal(first.nextOffset, 20);
    writeFileSync(file, "op replacement() -> Unit;");
    const page = await sourceCatalogues.page(
      service.sources,
      { snapshotId: first.snapshotId, offset: 20, limit: 20 },
      signal,
    );
    assert.equal(page.total, 61);
    assert.ok(page.items.every((e) => e.name !== "replacement"));
    const fresh = await sourceCatalogues.page(service.sources, {}, signal);
    assert.equal(fresh.total, 2);
    assert.notEqual(first.snapshotId, fresh.snapshotId);
    assert.deepEqual(
      (
        await sourceCatalogues.page(
          service.sources,
          { file: "selected.pym" },
          signal,
        )
      ).items.map((e) => e.name),
      ["chosen"],
    );
    await assert.rejects(
      sourceCatalogues.page(service.sources, { offset: 20 }, signal),
      /snapshotId/,
    );
    await assert.rejects(
      readFile(join(root, ".pymtheg/shared/architecture.sqlite")),
    );
  }));

test("a source-linked plan keeps its identity and snapshot; live review is read-only and acceptance clears it", () =>
  withService(async (root, box) => {
    const file = join(root, "pay.pym");
    writeFileSync(
      file,
      "type Order = { amount: Nat }; flow charge(order: Order) -> Bool { return order.amount > 0; }",
    );
    const saved = await studio.savePlanItem(
      box.service,
      "",
      plan("R1", ["source:pay.pym#charge"]),
      "Link source",
      signal,
    );
    const record = await queries.architectureRecord(
      box.service.architecture,
      saved.id,
      "plan:R1",
    );
    assert.ok(record.data.sourceExpectations["source:pay.pym#charge"]);
    assert.ok(record.data.sourceExpectations["source:pay.pym#Order"]);
    assert.ok(
      (
        await queries.architectureOverview(box.service.architecture, saved.id)
      ).index.edges.some(
        (e) =>
          e.from === "plan:R1" &&
          e.to === "source:pay.pym#charge" &&
          !e.unresolved,
      ),
    );
    const source = await queries.architectureRecord(
      box.service.architecture,
      saved.id,
      "source:pay.pym#charge",
    );
    assert.match(source.data.source, /flow charge/);
    await studio.close(box.service);
    box.service = studio.createStudioService(root);
    const service = box.service;
    const database = join(root, ".pymtheg/shared", "architecture.sqlite");
    const bytes = await readFile(database);
    writeFileSync(
      file,
      "type Order = { amount: Nat }; flow charge(order: Order) -> Bool { return order.amount > 0; } flow unrelated() -> Bool { return false; }",
    );
    assert.ok(
      !hasWork(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          saved.id,
        ),
        "plan:R1",
        "changed-target",
      ),
    );
    writeFileSync(
      file,
      "type Order = { amount: Int }; flow charge(order: Order) -> Bool { return order.amount > 0; }",
    );
    assert.ok(
      hasWork(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          saved.id,
        ),
        "plan:R1",
        "changed-target",
        "source:pay.pym#Order",
      ),
    );
    assert.deepEqual(await readFile(database), bytes, "review is read-only");
    const fresh = await sourceCatalogues.capture(service.sources, signal);
    const reviewed = await studio.savePlanItem(
      service,
      saved.id,
      { ...record.data, sourceReviewSnapshot: fresh.snapshotId },
      "Accept source change",
      signal,
      edit(record, "R1"),
    );
    assert.ok(
      !hasWork(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          reviewed.id,
        ),
        "plan:R1",
        "changed-target",
      ),
    );
    writeFileSync(file, "flow charge( {");
    assert.ok(
      hasWork(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          reviewed.id,
        ),
        "plan:R1",
        "unknown-link-review",
      ),
    );
  }));

test("stale source choices are refused, and no plan or new link acknowledges another link's change", () =>
  withService(async (root, { service }) => {
    const file = join(root, "pay.pym");
    const original =
      "flow charge(amount: Nat) -> Bool { return amount > 0; }\nflow other() -> Bool { return false; }";
    writeFileSync(file, original);
    const first = await sourceCatalogues.page(service.sources, {}, signal);
    // An unrelated declaration edit does not invalidate the displayed component.
    writeFileSync(file, original.replace("return false", "return true"));
    let saved = await studio.savePlanItem(
      service,
      "",
      plan("A", ["source:pay.pym#charge"], {
        sourceSelectionSnapshot: first.snapshotId,
      }),
      "A",
      signal,
    );
    saved = await studio.savePlanItem(
      service,
      saved.id,
      plan("B", ["source:pay.pym#charge"]),
      "B",
      signal,
    );
    const a = await queries.architectureRecord(
      service.architecture,
      saved.id,
      "plan:A",
    );
    const changedText = original.replace("> 0", "> 1");
    writeFileSync(file, changedText);
    await assert.rejects(
      studio.savePlanItem(
        service,
        saved.id,
        plan("C", ["source:pay.pym#charge"], {
          sourceSelectionSnapshot: first.snapshotId,
        }),
        "stale",
        signal,
      ),
      /Source changed/,
    );
    const changed = await sourceCatalogues.page(service.sources, {}, signal);
    // A links a fresh selection of `other` while reviewing; B is untouched.
    saved = await studio.savePlanItem(
      service,
      saved.id,
      {
        ...a.data,
        sourceReviewSnapshot: changed.snapshotId,
      },
      "review A",
      signal,
      edit(a, "A"),
    );
    const b = await queries.architectureRecord(
      service.architecture,
      saved.id,
      "plan:B",
    );
    const target = "source:pay.pym#other";
    saved = await studio.savePlanItem(
      service,
      saved.id,
      {
        ...b.data,
        links: [...b.data.links, { kind: "depends-on", target }],
        sourceSelections: {
          [target]: sourceCatalogues.selection(
            service.sources,
            changed.snapshotId,
            [target],
          ),
        },
      },
      "B adds a link",
      signal,
      edit(b, "B"),
    );
    const work = await queries.architectureWork(
      service.architecture,
      service.sources,
      saved.id,
    );
    assert.ok(!hasWork(work, "plan:A", "changed-target"));
    assert.ok(
      hasWork(work, "plan:B", "changed-target", "source:pay.pym#charge"),
    );
    const detail = await sourceContractDetail(
      service.sources,
      service.architecture,
      {
        id: "source:pay.pym#charge",
        snapshotId: changed.snapshotId,
        revision: saved.id,
        expectations: b.data.sourceExpectations,
      },
      signal,
    );
    assert.equal(detail.current.source, changedText.split("\n")[0]);
    assert.deepEqual(detail.changedDependencies, ["source:pay.pym#charge"]);
    // A displayed review cannot capture different bytes, even when semantics match.
    const viewed = await sourceCatalogues.page(service.sources, {}, signal);
    writeFileSync(file, changedText.replace("{ return", "{\n  return"));
    await assert.rejects(
      studio.savePlanItem(
        service,
        saved.id,
        plan("D", ["source:pay.pym#charge"], {
          sourceSelectionSnapshot: viewed.snapshotId,
        }),
        "displayed",
        signal,
      ),
      /Source changed since review/,
    );
  }));

test("source detail limits changes to the selected component", () =>
  withService(async (root, { service }) => {
    const file = join(root, "source.pym");
    const source =
      "flow stable() -> Bool { return true; }\nflow changed() -> Bool { return false; }";
    writeFileSync(file, source);
    const saved = await studio.savePlanItem(
      service,
      "",
      plan("Both", ["source:source.pym#stable", "source:source.pym#changed"]),
      "Link both",
      signal,
    );
    const record = await queries.architectureRecord(
      service.architecture,
      saved.id,
      "plan:Both",
    );
    writeFileSync(file, source.replace("return false", "return true"));
    const fresh = await sourceCatalogues.page(service.sources, {}, signal);
    const detail = (name) =>
      sourceContractDetail(
        service.sources,
        service.architecture,
        {
          id: "source:source.pym#" + name,
          snapshotId: fresh.snapshotId,
          revision: saved.id,
          expectations: record.data.sourceExpectations,
          sourceHashes: record.data.sourceHashes,
        },
        signal,
      );
    assert.deepEqual((await detail("stable")).changedDependencies, []);
    assert.deepEqual((await detail("changed")).changedDependencies, [
      "source:source.pym#changed",
    ]);
  }));

test("removed source: a status edit keeps the broken expectation, and a new plan cannot link it", () =>
  withService(async (root, { service }) => {
    writeFileSync(
      join(root, "pay.pym"),
      "flow refund() -> Bool { return true; }",
    );
    const initial = await studio.savePlanItem(
      service,
      "",
      plan("B", ["source:pay.pym#refund"]),
      "Plan refund",
      signal,
    );
    const record = await queries.architectureRecord(
      service.architecture,
      initial.id,
      "plan:B",
    );
    unlinkSync(join(root, "pay.pym"));
    const updated = await studio.savePlanItem(
      service,
      initial.id,
      { ...record.data, status: "superseded" },
      "Retire refund",
      signal,
      edit(record, "B"),
    );
    const saved = await queries.architectureRecord(
      service.architecture,
      updated.id,
      "plan:B",
    );
    assert.equal(saved.data.status, "superseded");
    assert.deepEqual(
      saved.data.sourceExpectations,
      record.data.sourceExpectations,
    );
    assert.ok(
      hasWork(
        await queries.architectureWork(
          service.architecture,
          service.sources,
          updated.id,
          signal,
        ),
        "plan:B",
        "broken-link",
        "source:pay.pym#refund",
      ),
    );
    await assert.rejects(
      studio.savePlanItem(
        service,
        updated.id,
        plan("new", ["source:pay.pym#refund"]),
        "New missing link",
        signal,
      ),
      /missing|unavailable|removed|renamed/,
    );
  }));

test("moved and renamed source is only suggested, and a replacement keeps the other expectations", () =>
  withService(async (root, { service: s }) => {
    await writeFileSync(
      join(root, "old.pym"),
      "flow charge() -> Bool { return true; }\nflow unchanged() -> Bool { return true; }",
    );
    const saved = await studio.savePlanItem(
      s,
      "",
      plan("R1", ["source:old.pym#charge", "source:old.pym#unchanged"]),
      "Links",
      signal,
    );
    writeFileSync(
      join(root, "old.pym"),
      "flow unchanged() -> Bool { return false; }",
    );
    writeFileSync(
      join(root, "new.pym"),
      "flow capture() -> Bool { return true; }\nflow decoy() -> Bool { return false; }",
    );
    const page = await sourceCatalogues.page(s.sources, {}, signal);
    const detail = await sourceContractDetail(
      s.sources,
      s.architecture,
      {
        id: "source:old.pym#charge",
        snapshotId: page.snapshotId,
        revision: saved.id,
        planId: "plan:R1",
      },
      signal,
    );
    assert.equal(detail.current, null);
    assert.deepEqual(
      detail.replacements.map((c) => c.id),
      ["source:new.pym#capture"],
    );
    assert.match(detail.replacements[0].reason, /Only its name is different/);
    const record = await queries.architectureRecord(
      s.architecture,
      saved.id,
      "plan:R1",
    );
    assert.equal(record.data.links[0].target, "source:old.pym#charge");
    const replacement = "source:new.pym#capture";
    const repaired = await studio.savePlanItem(
      s,
      saved.id,
      {
        ...record.data,
        links: [
          { kind: "depends-on", target: replacement },
          record.data.links[1],
        ],
        sourceSelections: {
          [replacement]: sourceCatalogues.selection(
            s.sources,
            page.snapshotId,
            [replacement],
          ),
        },
      },
      "Reviewed replacement",
      signal,
      edit(record, "R1"),
    );
    const work = await queries.architectureWork(
      s.architecture,
      s.sources,
      repaired.id,
    );
    assert.ok(
      hasWork(work, "plan:R1", "changed-target", "source:old.pym#unchanged"),
    );
    assert.ok(!work.some((w) => w.target === "source:old.pym#charge"));
    await rename(join(root, "new.pym"), join(root, "moved.pym"));
    const moved = await sourceCatalogues.page(s.sources, {}, signal);
    const movedDetail = await sourceContractDetail(
      s.sources,
      s.architecture,
      {
        id: replacement,
        snapshotId: moved.snapshotId,
        revision: repaired.id,
        planId: "plan:R1",
      },
      signal,
    );
    assert.ok(
      movedDetail.replacements.some((c) => c.id === "source:moved.pym#capture"),
    );
  }));
