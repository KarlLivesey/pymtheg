// SPDX-License-Identifier: MIT
// Requirement links point at headings. A heading keeps its identity (and its
// links) only when it is clearly the same section; otherwise links break
// visibly and possible moves are suggested.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { indexArchitecture } from "../dist/architecture/model.js";
import { prepareHeadingIdentities } from "../dist/architecture/heading-identities.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  readStoreDocument,
  readStoreIndex,
  storeActiveRevisionId,
  storeDocumentPaths,
} from "../dist/architecture/store.js";
import { linkedHeadings } from "../dist/architecture/prepared-save.js";
import { storedDocument } from "../dist/architecture/stored-document.js";
import { hash } from "../dist/shared/identity.js";

const doc = (text, path = "REQ.md") => ({ path, text });
const headings = (docs) =>
  indexArchitecture(docs).entities.filter((e) => e.kind === "heading");
const idOf = (docs, text) =>
  headings(docs).find((h) => h.summary.includes(text))?.id;
const moveWarning = (docs) =>
  indexArchitecture(docs).warnings.some((w) =>
    /possible move.*Backups/i.test(w),
  );
const signal = new AbortController().signal;

test("a heading keeps its identity only when it is clearly the same section", () => {
  const long =
    "This detailed text is a copied template, not evidence of an unchanged decision.\n";
  const cases = [
    // [name, before, after, text identifying the section afterwards, kept]
    [
      "requirement key renamed",
      "## R03 Keep writes\nOld\n",
      "## R03 Keep accepted writes\nNew\n",
      "New",
      true,
    ],
    [
      "custom key renamed",
      "## NFR-7 Latency\nOld\n",
      "## NFR-7 Response budget\nNew\n",
      "New",
      true,
    ],
    [
      "explicit anchor renamed",
      "## Notes {#why}\nUnique\n",
      "## Rationale {#why}\nUnique\n",
      "Unique",
      true,
    ],
    [
      "earlier same title inserted",
      "## Notes\nExisting\n",
      "## Notes\nUnrelated\n## Notes\nExisting\n",
      "Existing",
      true,
    ],
    [
      "earlier insertion is new",
      "## Notes\nExisting\n",
      "## Notes\nUnrelated\n## Notes\nExisting\n",
      "Unrelated",
      false,
    ],
    [
      "placeholder body, new title",
      "## Caching\nTBD\n",
      "## Authentication\nTBD\n",
      "TBD",
      false,
    ],
    [
      "copied long body, new title",
      "## Caching\n" + long,
      "## Authentication\n" + long,
      "copied",
      false,
    ],
    [
      "ambiguous changed duplicates",
      "## Notes\nFirst\n## Notes\nSecond\n",
      "## Notes\nChanged one\n## Notes\nChanged two\n",
      "Changed one",
      false,
    ],
  ];
  for (const [name, before, after, text, kept] of cases) {
    const old = [doc(before)],
      ids = new Set(headings(old).map((h) => h.id)),
      id = idOf(prepareHeadingIdentities(old, [doc(after)]), text);
    assert.ok(id, name);
    assert.equal(ids.has(id), kept, name);
  }
  // A removed section's identity is not reused by a later unrelated one.
  const first = prepareHeadingIdentities([], [doc("## Notes\nOriginal\n")]),
    removed = prepareHeadingIdentities(first, [doc("No headings\n")]),
    again = prepareHeadingIdentities(removed, [doc("## Notes\nOther\n")]);
  assert.notEqual(headings(again)[0].id, headings(first)[0].id);
});

test("moved documents keep links on the original content; edited moves are suggested, not rebound", () => {
  for (const anchor of ["", " {#backups}"]) {
    const original = doc(
        `## Backups${anchor}\nKeep daily backups.\n`,
        "ops.md",
      ),
      first = prepareHeadingIdentities([], [original]),
      id = headings(first)[0].id,
      replacement = doc(`## Backups${anchor}\nNo backups.\n`, "ops.md");
    for (const next of [
      [{ ...original, path: "legacy/ops.md" }, replacement],
      [replacement, { ...original, path: "legacy/ops.md" }],
    ]) {
      const moved = headings(prepareHeadingIdentities(first, next));
      assert.equal(moved.find((e) => e.document === "legacy/ops.md").id, id);
      assert.notEqual(moved.find((e) => e.document === "ops.md").id, id);
    }
  }

  const original = doc("# Ops\n## Backups\nKeep backups 30 days.\n", "ops.md"),
    before = prepareHeadingIdentities([], [original]),
    target = headings(before).find((h) => h.name === "Backups").id,
    edited = doc(original.text.replace("30", "31"), "legacy/ops.md"),
    replaced = doc("# Ops\n## Backups\nNo backups.\n", "ops.md");
  for (const next of [
    [edited],
    [edited, replaced],
    [
      { ...original, path: "legacy/ops.md" },
      { ...original, path: "archive/ops.md" },
      replaced,
    ],
  ]) {
    const docs = prepareHeadingIdentities(before, next);
    assert.ok(!indexArchitecture(docs).entities.some((e) => e.id === target));
    assert.ok(moveWarning(docs), JSON.stringify(next.map((d) => d.path)));
  }
  // A suggestion clears once no destination holds the title any more.
  const suggested = prepareHeadingIdentities(before, [edited]);
  assert.ok(moveWarning(suggested));
  const retitled = doc(
    edited.text.replace("## Backups", "## Retention"),
    edited.path,
  );
  assert.ok(!moveWarning(prepareHeadingIdentities(suggested, [retitled])));

  // Sections edited in place keep their identities, with no suggestion,
  // though a new document has a heading of the same title.
  const acceptance = (path, ...cases) =>
    doc(
      `# ${path}\n## Acceptance\n${cases.map((c) => `- ${c}\n`).join("")}`,
      path,
    );
  const idsOf = (docs) =>
    headings(docs)
      .filter((h) => h.name === "Acceptance" && h.document !== "c.md")
      .map((h) => [h.document, h.id]);
  const kept = prepareHeadingIdentities(
    [],
    [acceptance("a.md", "Sign in."), acceptance("b.md", "Export.")],
  );
  const appended = prepareHeadingIdentities(kept, [
    acceptance("a.md", "Sign in.", "Sign out."),
    acceptance("b.md", "Export.", "Exports are CSV."),
    acceptance("c.md", "Search finds records."),
  ]);
  assert.ok(
    !indexArchitecture(appended).warnings.some((w) => /possible move/i.test(w)),
  );
  assert.deepEqual(idsOf(appended), idsOf(kept));
  // A tie stays where it is: the new document repeats the one line each
  // section kept, and a heading never leaves a path that still holds it.
  const smoke = prepareHeadingIdentities(
    [],
    [
      acceptance("a.md", "[ ] Run smoke tests."),
      acceptance("b.md", "[ ] Run smoke tests."),
    ],
  );
  const tied = prepareHeadingIdentities(smoke, [
    acceptance("a.md", "[ ] Run smoke tests.", "[ ] Sign in."),
    acceptance("b.md", "[ ] Run smoke tests.", "[ ] Export."),
    acceptance("c.md", "[ ] Run smoke tests.", "[ ] Search."),
  ]);
  assert.ok(
    !indexArchitecture(tied).warnings.some((w) => /possible move/i.test(w)),
  );
  assert.deepEqual(idsOf(tied), idsOf(smoke));

  // The suggestion outlives later unrelated saves and clears once the plan
  // link is repaired.
  const plan = (target) =>
    doc(
      JSON.stringify({
        schema: "pymtheg.plan/v1",
        items: [
          {
            ...newPlanItem("R1"),
            title: "Backup policy",
            links: [{ kind: "depends-on", target }],
          },
        ],
      }),
      "architecture/plan.json",
    );
  const linked = prepareHeadingIdentities(before, [original, plan(target)]),
    moved = prepareHeadingIdentities(linked, [edited, plan(target)]),
    later = prepareHeadingIdentities(moved, [
      ...moved,
      doc("## Other\n", "x.md"),
    ]);
  assert.ok(moveWarning(later));
  const newId = headings(later).find((h) => h.name === "Backups").id,
    repaired = prepareHeadingIdentities(later, [
      ...later.filter((d) => d.path !== "architecture/plan.json"),
      plan(newId),
    ]);
  assert.ok(!moveWarning(repaired));
});

test("Studio keeps a section's links and evidence through anchored renames and edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-heading-links-")),
    app = studio.createStudioService(root);
  try {
    let text =
      "## Notes\nTBD\n## R03 Keep writes\nDurability rule.\n### Detail\nfsync before ack\n## R04 Read rules\nOriginal sibling\n";
    let state = await imports.importArchitecture(
      app.architecture,
      "Initial",
      [doc(text)],
      signal,
    );
    const notes = state.entities.find((e) => e.name === "Notes").id,
      r03 = state.entities.find((e) => e.key === "R03").id;
    const r03Text = (
      await queries.architectureRecord(app.architecture, state.id, r03)
    ).data;
    assert.match(r03Text, /fsync before ack/, "child sections belong to R03");
    assert.doesNotMatch(r03Text, /Original sibling/);
    state = await studio.savePlanItem(
      app,
      state.id,
      {
        ...newPlanItem("D1"),
        kind: "test",
        title: "Follow these sections",
        owner: "design",
        status: "reviewed",
        acceptance: "Acknowledge only durable writes",
        evidence: "Reviewed requirement",
        evidenceRevision: state.id,
        links: [
          { kind: "depends-on", target: notes },
          { kind: "tests", target: r03 },
        ],
      },
      "Link",
      signal,
    );
    // A later save finds the headings its plan links to without reading an
    // unchanged plan page: the rows give its links.
    {
      const store = await openArchitectureStore(root, { readOnly: true });
      try {
        const head = storeActiveRevisionId(store);
        const reads = new Map();
        const documents = storeDocumentPaths(store, head).map((path) => {
          const { text } = readStoreDocument(store, head, path);
          return storedDocument(
            path,
            hash(text),
            Buffer.byteLength(text),
            () => {
              reads.set(path, (reads.get(path) ?? 0) + 1);
              return text;
            },
          );
        });
        assert.deepEqual(
          [
            new Set(linkedHeadings(store, head, documents, documents)),
            reads.get("architecture/plan.json") ?? 0,
          ],
          [new Set([notes, r03]), 0],
        );
      } finally {
        closeArchitectureStore(store);
      }
    }
    // The saved revision's index, as a read gives it (the edit returns
    // only the new revision).
    const edit = async (from, to, label) => {
      const saved = await edits.editArchitectureDocument(
        app.architecture,
        state.id,
        "REQ.md",
        (text = text.replace(from, to)),
        label,
        signal,
      );
      const store = await openArchitectureStore(root, { readOnly: true });
      try {
        return readStoreIndex(store, saved.id);
      } finally {
        closeArchitectureStore(store);
      }
    };
    const stale = async () =>
      (
        await queries.architectureWork(app.architecture, app.sources, state.id)
      ).some((i) => i.id === "plan:D1" && i.kind === "stale-evidence");

    state = await edit("Original sibling", "Changed sibling", "Sibling");
    assert.equal(
      await stale(),
      false,
      "a sibling change does not stale R03 evidence",
    );
    state = await edit("fsync before ack", "NO fsync; ack early", "Child");
    assert.equal(
      await stale(),
      true,
      "a child section change stales R03 evidence",
    );
    await assert.rejects(
      edits.editArchitectureDocument(
        app.architecture,
        state.id,
        "REQ.md",
        text.replace("## Notes\nTBD", "## New notes\nDifferent"),
        "Unsafe rename",
        signal,
      ),
      /first add an explicit/,
    );
    state = await edit("## Notes\n", "## Notes {#stable-notes}\n", "Anchor");
    state = await edit(
      "## Notes {#stable-notes}\nTBD",
      "## Notes and caveats {#stable-notes}\nDecided.",
      "Rename",
    );
    assert.equal(
      state.entities.find((e) => e.id === notes).name,
      "Notes and caveats",
    );
    state = await edit(
      "## R03 Keep writes",
      "## R03 Keep accepted writes",
      "Rename R03",
    );
    assert.equal(state.entities.find((e) => e.key === "R03").id, r03);
    for (const id of [notes, r03])
      assert.ok(
        state.edges.some(
          (e) => e.from === "plan:D1" && e.to === id && !e.unresolved,
        ),
      );
  } finally {
    await studio.close(app);
    await rm(root, { recursive: true, force: true });
  }
});
