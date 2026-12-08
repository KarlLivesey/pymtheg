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
import { hash } from "../dist/shared/identity.js";
import { indexView } from "../dist/architecture/view.js";
import { overlayView } from "../dist/architecture/overlay-view.js";
import { nativeRecordsOfDocuments } from "../dist/architecture/native-records.js";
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

// Designs the architecture view is checked on (view.ts): a full index and
// the view of it give the same records, edges and lookups. They cover what
// the index derives from native plan records: their links (resolved,
// unresolved, to headings), parents, owners, a catalogue review naming a
// record by its title (once, and a title two records share), an ID repeated
// in the native plan, an imported plan document repeating a native ID, and
// a plan kept in pages.
const planDocument = (path, items) =>
  json(path, { schema: "pymtheg.plan/v1", items });
const planRecord = (id, fields = {}) => ({ ...newPlanItem(id), ...fields });
// The imported R1's ID once its conflict with the native R1 renames it.
const crafted =
  "plan:R1@" + hash(JSON.stringify(["docs/imported-plan.json", ["items", 0]]));
// The native R1's ID (at position 1) once an import repeats R1.
const nativeConflictId =
  "plan:R1@" + hash(JSON.stringify(["architecture/plan.json", ["items", 1]]));
const viewFixtures = () => {
  const headings = {
    path: "REQ.md",
    text: "# Requirements\n\n## Login\n\nUsers sign in.\n",
  };
  const heading = indexArchitecture([headings]).entities.find(
    (e) => e.kind === "heading" && e.name === "Login",
  ).id;
  const native = [
    planRecord("R1", {
      title: "Login works",
      owner: "auth",
      links: [
        { kind: "satisfies", target: "plan:R2" },
        { kind: "supports", target: heading },
      ],
    }),
    planRecord("R2", { title: "Sign in", owner: "auth", parent: "plan:R1" }),
    planRecord("R3", {
      title: "Shared title",
      owner: "data",
      links: [{ kind: "depends-on", target: "plan:R9" }],
    }),
    planRecord("R4", { title: "Shared title", owner: "data" }),
  ];
  const reviews = json("contracts/reviews.json", {
    functions: [],
    types: {},
    reviewFindings: [
      { id: "RV1", targets: ["Login works"] },
      { id: "RV2", targets: ["Shared title", "Nothing by this name"] },
    ],
  });
  const registry = (imported) =>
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
  return {
    plan: [headings, reviews, planDocument("architecture/plan.json", native)],
    repeated: [
      planDocument("architecture/plan.json", [
        planRecord("R1", { title: "First" }),
        planRecord("R1", { title: "Second" }),
        planRecord("R2", { title: "Other", parent: "plan:R1" }),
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
  };
};
// What a view answers, against the same questions asked of the index.
const assertViewMatchesIndex = (view, index, name) => {
  assert.deepEqual([...view.entities()], index.entities, name);
  assert.deepEqual([...view.edges()], index.edges, name);
  assert.deepEqual(view.documents, index.documents, name);
  assert.deepEqual(view.warnings, index.warnings, name);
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
};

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
    assert.deepEqual([...overlay.entities()], index.entities, name);
    assert.deepEqual(
      [overlay.warnings, overlay.documents, overlay.measurements.entities],
      [index.warnings, index.documents, index.measurements.entities],
      name,
    );
    for (const e of index.entities)
      assert.deepEqual(
        [overlay.entity(e.id), overlay.withId(e.id), overlay.byKey(e.key)],
        [
          index.entities.find((x) => x.id === e.id),
          index.entities.filter((x) => x.id === e.id),
          index.entities.filter((x) => x.key === e.key),
        ],
        `${name}: ${e.id}`,
      );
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
    [true, true, 2, 2, 4, 2, false],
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
        links: undefined,
      },
    ],
  });
  const message = indexArchitecture([plan]).warnings.join(" ");
  for (const field of ["kind", "status", "links"])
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
