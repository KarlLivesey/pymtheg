// SPDX-License-Identifier: MIT
// Importing and refreshing design sources: what is added, kept, removed or
// held for review, and which files a folder import takes.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeArchitectureImport as merge,
  withNativeDocuments,
  sourceRegistry,
} from "../dist/architecture/import-merge.js";
import {
  folderInventory,
  withImportInventory,
} from "../dist/architecture/import-policy.js";
import { indexArchitecture } from "../dist/architecture/model.js";
import { storedDocument } from "../dist/architecture/stored-document.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import {
  openArchitectureWork,
  newlyBrokenAuthoredLinks,
} from "../dist/architecture/work.js";

const source = { id: "folder:design", label: "Design", kind: "folder" };
const doc = (path, text) => ({ path, text });
const text = (result, path) =>
  (result.documents ?? result).find((d) => d.path === path)?.text;
const planPath = "architecture/plan.json";
const plans = (items) =>
  doc(planPath, JSON.stringify({ schema: "pymtheg.plan/v1", items }));
const resolve = (conflict, choice) => ({
  resolutions: [
    {
      path: conflict.path,
      localHash: conflict.localHash,
      incomingHash: conflict.incomingHash,
      choice,
    },
  ],
});

test("refreshing a source updates only its own files and keeps native plans and other sources", () => {
  let state = merge(
    [],
    [doc("a.md", "a"), doc("old.md", "old")],
    source,
    "refresh",
  ).documents;
  state = merge(state, [doc("meeting.md", "meeting")], {
    id: "upload:meeting",
    label: "Meeting",
    kind: "upload",
  }).documents;
  state = withNativeDocuments(
    [...state, doc(planPath, "native plan")],
    [planPath],
  );
  const result = merge(state, [doc("a.md", "updated")], source, "refresh");
  assert.equal(text(result, planPath), "native plan");
  assert.equal(text(result, "meeting.md"), "meeting");
  assert.equal(text(result, "old.md"), undefined);
  assert.deepEqual(result.summary.removed, ["old.md"]);
  assert.deepEqual(result.summary.changed, ["a.md"]);
  assert.throws(
    () => merge(result.documents, [doc("a.md", "other")], source),
    /already exists/,
  );
  assert.throws(
    () =>
      merge(result.documents, [doc(planPath, "replace")], source, "refresh"),
    /native planning/,
  );
});

test("a local edit is kept, and an upstream change to it waits for an explicit choice", () => {
  const first = merge([], [doc("a.md", "base")], source).documents;
  const local = first.map((d) =>
    d.path === "a.md" ? doc("a.md", "local") : d,
  );
  const same = merge(local, [doc("a.md", "base")], source, "refresh");
  assert.equal(text(same, "a.md"), "local");
  assert.deepEqual(same.summary.keptLocal, ["a.md"]);
  assert.equal(
    sourceRegistry(same.documents).sources[0].documents[0].baselineHash,
    sourceRegistry(first).sources[0].documents[0].baselineHash,
  );
  assert.throws(
    () => merge(local, [doc("a.md", "remote")], source, "refresh"),
    /changed both/,
  );
  assert.throws(() => merge(local, [], source, "refresh"), /edited locally/);

  const conflict = merge(local, [doc("a.md", "remote")], source, "refresh", {
    collectConflicts: true,
  }).conflicts[0];
  assert.throws(
    () =>
      merge(
        local.map((d) => (d.path === "a.md" ? doc("a.md", "newer") : d)),
        [doc("a.md", "remote")],
        source,
        "refresh",
        resolve(conflict, "keep-both"),
      ),
    /changed since conflict review/,
  );

  // Keep both: the local file stays, and an upstream copy tracks later refreshes.
  const both = merge(
    local,
    [doc("a.md", "remote")],
    source,
    "refresh",
    resolve(conflict, "keep-both"),
  );
  const copy = both.documents.find((d) => d.path.startsWith("imports/")).path;
  assert.equal(text(both, "a.md"), "local");
  assert.equal(text(both, copy), "remote");
  const next = merge(both.documents, [doc("a.md", "v3")], source, "refresh", {
    collectConflicts: true,
  });
  assert.deepEqual(next.conflicts, []);
  assert.equal(text(next, copy), "v3");
  assert.equal(text(next, "a.md"), "local");
  assert.ok(!sourceRegistry(next.documents).nativeDocuments.includes("a.md"));
  const copyEdited = next.documents.map((d) =>
    d.path === copy ? doc(copy, "edit") : d,
  );
  assert.ok(
    merge(copyEdited, [doc("a.md", "v4")], source, "refresh", {
      collectConflicts: true,
    }).conflicts[0].choices.includes("take-incoming"),
  );

  // An upstream deletion of a locally edited file offers keep or remove.
  const removed = merge(local, [], source, "refresh", {
    collectConflicts: true,
  }).conflicts[0];
  assert.equal(removed.incoming, null);
  for (const choice of removed.choices)
    assert.equal(
      text(
        merge(local, [], source, "refresh", resolve(removed, choice)),
        "a.md",
      ) !== undefined,
      choice === "keep-local",
      choice,
    );

  // Native planning can be kept or duplicated, never replaced.
  const native = withNativeDocuments([doc(planPath, "local plan")], [planPath]);
  const planConflict = merge(
    native,
    [doc(planPath, "incoming")],
    source,
    "add",
    {
      collectConflicts: true,
    },
  ).conflicts[0];
  assert.deepEqual(planConflict.choices, ["keep-local", "keep-both"]);
  assert.throws(
    () =>
      merge(
        native,
        [doc(planPath, "incoming")],
        source,
        "add",
        resolve(planConflict, "take-incoming"),
      ),
    /protected/,
  );
});

test("import review names authored links an upstream change breaks, ahead of imported gaps", () => {
  const catalogue = (functions) =>
    doc(
      "catalogue.json",
      JSON.stringify({
        types: {},
        functions: functions.map((f) => ({ owner: "api", args: {}, ...f })),
      }),
    );
  const native = plans([
    {
      ...newPlanItem("R1"),
      title: "Retain capture",
      acceptance: "observable",
      links: [{ kind: "depends-on", target: "function:capture" }],
    },
    {
      ...newPlanItem("R2"),
      title: "Old gap",
      acceptance: "observable",
      links: [{ kind: "depends-on", target: "already-missing" }],
    },
  ]);
  const before = withNativeDocuments(
    [native, catalogue([{ id: "capture", name: "capture", returns: "Unit" }])],
    [planPath],
  );
  const after = withNativeDocuments(
    [
      native,
      catalogue(
        Array.from({ length: 20 }, (_, i) => ({
          id: `f${i}`,
          name: `f${i}`,
          returns: `Missing${i}`,
        })),
      ),
    ],
    [planPath],
  );
  const index = indexArchitecture(after);
  assert.deepEqual(
    newlyBrokenAuthoredLinks(indexArchitecture(before), index, after),
    [{ id: "plan:R1", name: "Retain capture", target: "function:capture" }],
  );
  const issues = openArchitectureWork(index, new Map(), after);
  assert.deepEqual(
    issues
      .slice(0, 2)
      .map((i) => [i.id, i.origin, i.kind])
      .sort(),
    [
      ["plan:R1", "authored", "broken-link"],
      ["plan:R2", "authored", "broken-link"],
    ],
  );
  assert.ok(
    issues
      .slice(2)
      .every((i) => i.origin === "imported" && i.kind === "unresolved-type"),
  );
});

test("a folder import takes text documents, records exclusions and enforces size limits", () => {
  const result = folderInventory([
    { path: "design/API.JSON", bytes: 50 },
    { path: "README.md", bytes: 10 },
    { path: "node_modules/lib/readme.md", bytes: 300 },
    { path: ".git/config.json", bytes: 20 },
    { path: ".hidden.md", bytes: 12 },
    { path: "logo.png", bytes: 99 },
  ]);
  assert.deepEqual(result.included, ["README.md", "design/API.JSON"]);
  assert.equal(result.bytes, 60);
  const docs = withImportInventory(
    [{ path: ".pymtheg-import.json", text: "original metadata" }],
    "selected folder",
    result.excluded,
  );
  assert.equal(docs[0].text, "original metadata");
  assert.equal(docs[1].path, ".pymtheg-imports/selected%20folder.json");
  assert.deepEqual(JSON.parse(docs[1].text).excluded, [
    "logo.png (outside text-document import formats)",
  ]);
  // Any number of entries: the ledger lists a sample and counts the rest.
  const many = folderInventory([
    { path: "README.md", bytes: 10 },
    ...Array.from({ length: 100001 }, (_, i) => ({
      path: `img/${i}.png`,
      bytes: 1,
    })),
  ]);
  assert.deepEqual(many.included, ["README.md"]);
  assert.equal(many.excluded.length + many.excludedOmitted, 100001);
  assert.ok(many.excluded.length <= 1000);
  const ledger = withImportInventory(
    [],
    "big folder",
    many.excluded,
    "big folder",
    many.excludedOmitted,
  );
  assert.equal(
    JSON.parse(ledger[0].text).excludedOmitted,
    many.excludedOmitted,
  );
  const big = 16 * 1024 * 1024;
  // A full import still leaves room for the native plan. Use stored
  // document sizes so the check needs none of the 128 MiB of text.
  const full = Array.from({ length: 8 }, (_, i) =>
    storedDocument(i + ".txt", "a".repeat(64), big, () => assert.fail()),
  );
  const page = doc(
    "architecture/plan/00001.json",
    plans([{ ...newPlanItem("F1"), title: "Compute" }]).text,
  );
  assert.equal(
    indexArchitecture([...full, page]).measurements.bytes,
    8 * big + Buffer.byteLength(page.text),
  );
  assert.throws(
    () => indexArchitecture([...full, doc(page.path, "{}")]),
    /128 MiB/,
  );
  assert.throws(
    () => folderInventory([{ path: "huge.md", bytes: big + 1 }]),
    /16 MiB/,
  );
  assert.throws(
    () =>
      folderInventory(
        Array.from({ length: 9 }, (_, i) => ({ path: i + ".md", bytes: big })),
      ),
    /128 MiB/,
  );
  const tooMany = Array.from({ length: 4096 }, (_, i) => ({
    path: i + ".md",
    text: "",
    bytes: 0,
  }));
  assert.throws(() => folderInventory(tooMany), /4,095.*inventory/);
  assert.throws(() => withImportInventory(tooMany, "source", []), /4,095/);
  // Hidden documents imported earlier are kept on refresh.
  const original = merge(
    [],
    [doc("README.md", "# Hi"), doc(".hidden.md", "Keep me")],
    source,
  ).documents;
  assert.equal(
    text(
      merge(original, [doc("README.md", "# Hi")], source, "refresh"),
      ".hidden.md",
    ),
    "Keep me",
  );
});
