// SPDX-License-Identifier: MIT
// Shared by the architecture runs: the designs the architecture view is
// checked on, and the check itself (a view answers as its index does).
import assert from "node:assert/strict";
import { indexArchitecture } from "../dist/architecture/model.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { hash } from "../dist/shared/identity.js";
import type {
  ArchitectureDocument,
  ArchitectureIndex,
  PlanItem,
} from "../dist/architecture/model.js";
import type { ArchitectureView } from "../dist/architecture/view.js";

// Numbers JavaScript cannot hold exactly, written as their literals (the
// index keeps them as `$exactNumber` records): a decimal, and an integer
// past 2^53 that a double would round.
const exact = { estimateHours: 1.5, size: "@big@" };
const json = (path: string, value: unknown) => ({
  path,
  text: JSON.stringify(value).replaceAll('"@big@"', "9007199254740993"),
});
// Designs the architecture view is checked on (view.ts): a full index and
// the view of it give the same records, edges and lookups. They cover what
// the index derives from native plan records: their links (resolved,
// unresolved, to headings), parents, owners, a catalogue review naming a
// record by its title (once, and a title two records share), an ID repeated
// in the native plan, an imported plan document repeating a native ID, and
// a plan kept in pages.
export const planDocument = (path: string, items: PlanItem[]) =>
  json(path, { schema: "pymtheg.plan/v1", items });
export const planRecord = (id: string, fields: Partial<PlanItem> = {}) => ({
  ...newPlanItem(id),
  ...fields,
});
// The imported R1's ID once its conflict with the native R1 renames it.
export const crafted =
  "plan:R1@" + hash(JSON.stringify(["docs/imported-plan.json", ["items", 0]]));
// The native R1's ID (at position 1) once an import repeats R1.
export const nativeConflictId =
  "plan:R1@" + hash(JSON.stringify(["architecture/plan.json", ["items", 1]]));
const registry = (imported: string) =>
  json(".pymtheg-sources.json", {
    schema: "pymtheg.sources/v1",
    sources: [
      {
        id: "folder:elsewhere",
        label: "elsewhere",
        kind: "folder",
        documents: [{ path: imported, baselineHash: "x" }],
      },
    ],
    nativeDocuments: [],
    divergedDocuments: [],
  });
export const viewFixtures = () => {
  const headings = {
    path: "REQ.md",
    text: "# Requirements\n\n## Login\n\nUsers sign in.\n",
  };
  const heading = indexArchitecture([headings]).entities.find(
    (e) => e.kind === "heading" && e.name === "Login",
  )!.id;
  const native = [
    planRecord("R1", {
      title: "Login works",
      owner: "auth",
      links: [
        { kind: "satisfies", target: "plan:R2" },
        { kind: "supports", target: heading },
      ],
    }),
    planRecord("R2", {
      title: "Sign in",
      owner: "auth",
      parent: "plan:R1",
      ...exact,
    }),
    planRecord("R3", {
      title: "Shared title",
      owner: "data",
      links: [{ kind: "depends-on", target: "plan:R9" }],
    }),
    planRecord("R4", { title: "Shared title", owner: "data" }),
    // Records naming earlier revisions, and one whose fields for them are
    // present but empty.
    planRecord("R5", {
      title: "Reviewed",
      evidence: "Checked by hand",
      evidenceRevision: "rev-evidence",
      linkReviewRevision: "rev-review",
    }),
    planRecord("R6", {
      title: "Fields empty",
      evidenceRevision: "rev-without-evidence",
      originRevision: "",
      linkReviewRevision: "",
      linkBaselines: {},
    }),
    planRecord("R7", {
      title: "Linked later",
      originRevision: "rev-origin",
      links: [{ kind: "depends-on", target: "plan:R1" }],
      linkBaselines: { "plan:R1": "rev-baseline" },
    }),
  ];
  const reviews = json("contracts/reviews.json", {
    functions: [],
    types: {},
    reviewFindings: [
      { id: "RV1", targets: ["Login works"] },
      { id: "RV2", targets: ["Shared title", "Nothing by this name"] },
    ],
  });
  return {
    plan: [headings, reviews, planDocument("architecture/plan.json", native)],
    repeated: [
      planDocument("architecture/plan.json", [
        planRecord("R1", { title: "First" }),
        planRecord("R1", { title: "Second" }),
        planRecord("R2", { title: "Other", parent: "plan:R1" }),
        // An ID of its own holding `@`, as a conflict's does.
        planRecord("R1@v2", { title: "Its own" }),
      ]),
    ],
    imported: [
      planDocument("architecture/plan.json", native.slice(0, 2)),
      planDocument("docs/imported-plan.json", [
        planRecord("R1", { title: "Imported R1" }),
        planRecord("R7", {
          title: "Imported only",
          links: [{ kind: "depends-on", target: "plan:R2" }],
        }),
      ]),
      registry("docs/imported-plan.json"),
    ],
    // A native ID made to equal the imported R1's conflict ID: the index
    // lists that ID twice (native first), and readers keep the last.
    repeatedIndexed: [
      planDocument("architecture/plan.json", [
        planRecord("R1", { title: "Native R1" }),
        planRecord(crafted.slice(5), {
          title: "Crafted",
          links: [{ kind: "depends-on", target: "plan:R9" }],
        }),
      ]),
      planDocument("docs/imported-plan.json", [
        planRecord("R1", { title: "Imported R1" }),
      ]),
      registry("docs/imported-plan.json"),
    ],
    // A native record declaring the conflict ID the native R1 gets once an
    // import repeats R1: both answer that ID.
    declaredMatch: [
      planDocument("architecture/plan.json", [
        planRecord(nativeConflictId.slice(5), { title: "Declared match" }),
        planRecord("R1", { title: "Native R1" }),
      ]),
      planDocument("docs/imported-plan.json", [
        planRecord("R1", { title: "Imported R1" }),
      ]),
      registry("docs/imported-plan.json"),
    ],
    paged: [
      headings,
      reviews,
      planDocument("architecture/plan/00001.json", native.slice(0, 2)),
      planDocument("architecture/plan/00002.json", native.slice(2)),
    ],
    // An ID holding a lone surrogate (stored escaped), then the same record
    // retitled: readers that ask about many IDs together find it as one
    // asked alone does.
    surrogate: [
      planDocument("architecture/plan.json", [
        planRecord("R\uD800", { title: "Before" }),
        planRecord("R1", {
          title: "Links to it",
          links: [{ kind: "depends-on", target: "plan:R\uD800" }],
        }),
      ]),
    ],
    // The open-work walk's kinds: issues each record's own facts decide
    // (counted from a document's work summary), and those it walks: an open
    // question, and a record with evidence.
    work: [
      planDocument("architecture/plan/00001.json", [
        planRecord("W1", { title: "No check" }),
        planRecord("W2", { kind: "decision", title: "Open choice" }),
        planRecord("W3", { kind: "question", title: "Which clock?" }),
        planRecord("W4", {
          title: "Claimed",
          status: "implemented",
          acceptance: "Check it",
        }),
        planRecord("W5", {
          title: "Evidenced",
          acceptance: "Check it",
          evidence: "Seen working",
          evidenceRevision: "rev-gone",
          links: [{ kind: "depends-on", target: "plan:W1" }],
        }),
      ]),
      planDocument("architecture/plan/00002.json", [
        planRecord("W6", {
          kind: "risk",
          title: "Risky",
          status: "in-progress",
        }),
        planRecord("W7", { title: "Another check missing" }),
      ]),
    ],
    // A plan document copied from a source that tracks it elsewhere (a
    // fork): every record's links are compared, none counted alone.
    forked: [
      planDocument("architecture/plan.json", [
        planRecord("F1", {
          title: "Uses the copy",
          links: [{ kind: "depends-on", target: "plan:F2" }],
        }),
      ]),
      planDocument("docs/copy-plan.json", [
        planRecord("F2", { title: "Copied" }),
      ]),
      json(".pymtheg-sources.json", {
        schema: "pymtheg.sources/v1",
        sources: [
          {
            id: "folder:upstream",
            label: "upstream",
            kind: "folder",
            documents: [{ path: "docs/upstream-plan.json", baselineHash: "x" }],
          },
        ],
        nativeDocuments: [],
        divergedDocuments: [
          {
            path: "docs/copy-plan.json",
            sourceId: "folder:upstream",
            sourcePath: "docs/upstream-plan.json",
            baselineHash: "x",
          },
        ],
      }),
    ],
    surrogateRetitled: [
      planDocument("architecture/plan.json", [
        planRecord("R\uD800", { title: "After" }),
        planRecord("R1", {
          title: "Links to it",
          links: [{ kind: "depends-on", target: "plan:R\uD800" }],
        }),
      ]),
    ],
  };
};
// Saves the records a save changes are checked on (record-changes.ts):
// each a design before and after, the native plan in two pages. Records on
// a page the save left alone change with it when a conflict renames them,
// when a target they link to (native or imported) comes or goes, and when a
// review names a record by a title a native record takes or gives up.
/** A save's design: the native plan's two pages and the imported plan. */
interface Plan {
  first: PlanItem[];
  second?: PlanItem[] | undefined;
  imported: PlanItem[];
}
export const recordEdits = () => {
  const r = planRecord;
  const base = {
    first: [
      r("R1", {
        title: "Login works",
        ...exact,
        links: [
          { kind: "satisfies", target: "plan:R2" },
          { kind: "depends-on", target: "plan:R7" },
        ],
      }),
      r("R2", { title: "Sign in", parent: "plan:R1" }),
    ],
    second: [
      r("R3", {
        title: "Shared title",
        links: [{ kind: "depends-on", target: "plan:R9" }],
      }),
      r("R4", {
        title: "Shared title",
        links: [{ kind: "supports", target: "plan:R2" }],
      }),
    ],
    imported: [r("R7", { title: "Imported only" })],
  };
  const design = (edit: Partial<Plan> = {}) => {
    const plan = { ...base, ...edit };
    return [
      json("contracts/reviews.json", {
        functions: [],
        types: {},
        reviewFindings: [{ id: "RV1", targets: ["Wanted name"] }],
      }),
      planDocument("architecture/plan/00001.json", plan.first),
      ...(plan.second
        ? [planDocument("architecture/plan/00002.json", plan.second)]
        : []),
      planDocument("docs/imported-plan.json", plan.imported),
      registry("docs/imported-plan.json"),
    ];
  };
  const both = (name: string, edit: Partial<Plan>) => [
    [name, design(), design(edit)],
    [`${name}, undone`, design(edit), design()],
  ];
  return [
    ["title edited", design(), design({ second: [base.second[0]!, r("R4")] })],
    ...both("native target comes", {
      first: [...base.first, r("R9", { title: "Target" })],
    }),
    ...both("conflict comes", {
      second: [...base.second, r("R1", { title: "Again" })],
    }),
    ...both("imported target goes", { imported: [r("R8")] }),
    ...both("named record added", {
      second: [...base.second, r("R5", { title: "Wanted name" })],
    }),
    ...both("record renamed to a wanted name", {
      second: [base.second[0]!, r("R4", { title: "Wanted name" })],
    }),
    ...both("record ID renamed", {
      first: [base.first[0]!, r("R6", { title: "Sign in", parent: "plan:R1" })],
    }),
    ...both("page removed", { second: undefined }),
    // A record whose ID cannot name its design file, on a page the save
    // leaves alone: the save is refused all the same.
    [
      "too long an ID elsewhere",
      design({ first: [...base.first, r("é".repeat(42), { title: "Long" })] }),
      design({
        first: [...base.first, r("é".repeat(42), { title: "Long" })],
        second: [...base.second, r("R5", { title: "Added" })],
      }),
    ],
    // The planning rules a save is checked against: a parent loop and a
    // record linked to itself.
    ...both("parent loop", {
      first: [{ ...base.first[0]!, parent: "plan:R2" }, base.first[1]!],
    }),
    ...both("self link", {
      second: [
        {
          ...base.second[0]!,
          links: [{ kind: "depends-on", target: "plan:R3" }],
        },
        base.second[1]!,
      ],
    }),
  ];
};
// Record changes (`recordChanges`) in an order that compares.
export const sortedChanges = ({
  changed,
  gone,
}: {
  changed: readonly string[];
  gone: readonly (readonly string[])[];
}) => ({
  changed: [...Array(changed.length / 3).keys()]
    .map((i) => changed.slice(3 * i, 3 * i + 3).join("\n"))
    .sort(),
  gone: gone.map((g) => g.join("\n")).sort(),
});
// The documents of a save's edit that changed: edited, added or removed.
export const changedPaths = (
  head: ArchitectureDocument[],
  next: ArchitectureDocument[],
) => {
  const text = (documents: ArchitectureDocument[]) =>
    new Map(documents.map((d) => [d.path, d.text]));
  const before = text(head),
    after = text(next);
  return new Set(
    [...before.keys(), ...after.keys()].filter(
      (p) => before.get(p) !== after.get(p),
    ),
  );
};
// What a view answers, against the same questions asked of the index.
export const assertViewMatchesIndex = (
  view: ArchitectureView,
  index: ArchitectureIndex,
  name: string,
) => {
  assert.deepEqual([...view.entities()], index.entities, name);
  assert.deepEqual([...view.edges()], index.edges, name);
  if (view.unresolvedEdges)
    assert.deepEqual(
      [...view.unresolvedEdges()],
      index.edges.filter((e) => e.unresolved),
      name,
    );
  assert.deepEqual(view.documents, index.documents, name);
  assert.deepEqual(view.warnings, index.warnings, name);
  for (const { path } of index.documents)
    assert.deepEqual(
      view.inDocument(path),
      {
        entities: index.entities.filter((e) => e.document === path),
        edges: index.edges.filter((e) => e.document === path),
      },
      `${name}: records of ${path}`,
    );
  // …and only those of some IDs: every other record's.
  for (const { path } of index.documents) {
    const ids = new Set(
      index.entities
        .filter((e, i) => e.document === path && i % 2)
        .map((e) => e.id),
    );
    assert.deepEqual(
      view.inDocument(path, ids),
      {
        entities: index.entities.filter(
          (e) => e.document === path && ids.has(e.id),
        ),
        edges: index.edges.filter(
          (e) => e.document === path && ids.has(e.from),
        ),
      },
      `${name}: records of ${path} with some IDs`,
    );
  }
  // Studio shows competing definitions, but only the requested sources'
  // outgoing edges. Ask out of order, including a possibly renamed ID.
  const wanted = new Set([
    "plan:R2",
    nativeConflictId,
    "plan:R1",
    "plan:Absent",
  ]);
  const targets = new Set([...wanted, "owner:auth"]);
  assert.deepEqual(
    [...view.entitiesWithIds(targets)],
    index.entities.filter((e) => targets.has(e.id)),
    `${name}: only the requested identities in index order`,
  );
  assert.deepEqual(
    view.recordsById(wanted),
    {
      entities: index.entities.filter(
        (e) => wanted.has(e.id) || (e.conflictOf && wanted.has(e.conflictOf)),
      ),
      edges: index.edges.filter((e) => wanted.has(e.from)),
    },
    `${name}: records and outgoing edges by ID`,
  );
  const asked = [
    ...index.entities.map((e) => e.id),
    ...index.edges.map((e) => e.to),
    "plan:Absent",
  ];
  assert.deepEqual(
    view.present(asked),
    new Set(asked.filter((id) => index.entities.some((e) => e.id === id))),
    `${name}: present`,
  );
  for (const e of index.entities) {
    assert.deepEqual(
      view.entity(e.id),
      index.entities.find((x) => x.id === e.id),
    );
    assert.deepEqual(
      view.withId(e.id),
      index.entities.filter((x) => x.id === e.id),
      `${name}: records with ID ${e.id}`,
    );
    assert.deepEqual(
      view.edgesFrom(e.id),
      index.edges.filter((x) => x.from === e.id),
      `${name}: edges from ${e.id}`,
    );
    assert.deepEqual(
      view.edgesInto(e.id),
      index.edges.filter((x) => x.to === e.id),
      `${name}: edges into ${e.id}`,
    );
    assert.deepEqual(
      view.byKey(e.key),
      index.entities.filter((x) => x.key === e.key),
      `${name}: records named ${e.key}`,
    );
  }
  // …and the same asked of every ID together.
  const ids = [...new Set(asked)];
  assert.deepEqual(
    [
      view.withIdMany(ids),
      view.edgesFromMany(ids),
      [...view.edgesIntoMany(asked)],
    ],
    [
      new Map(ids.map((id) => [id, view.withId(id)])),
      new Map(ids.map((id) => [id, view.edgesFrom(id)])),
      asked.flatMap((id) => view.edgesInto(id)),
    ],
    `${name}: many IDs together`,
  );
};
