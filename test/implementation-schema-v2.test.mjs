// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { hash } from "../dist/shared/identity.js";
import { observeTypescript } from "../dist/implementation/typescript.js";
import {
  ObservedGraphV2Reader,
  observedNodeId,
  parseObservedNodeId,
  readObservedGraph,
  readObservedGraphV2Header,
} from "../dist/implementation/schema.js";

const digest = hash("declaration");
const header = (files, extra = {}) => ({
  schema: "pymtheg.observed-graph/v2",
  snapshotId: hash("snapshot"),
  projectId: null,
  version: { label: "working tree", gitCommit: null, dirty: false },
  reader: { id: "code-graph", version: "1", route: { go: "default" } },
  scope: { files, discoveryComplete: true },
  completeness: "complete",
  coverage: {
    declarations: "complete",
    relationships: "complete",
    targets: "complete",
  },
  limitations: [],
  ...extra,
});
const id = (path, languageKind, identity, ordinal = 0) =>
  observedNodeId({ language: "go", path, languageKind, identity, ordinal });
const node = (path, languageKind, identity, kind, extra = {}) => ({
  id: id(path, languageKind, identity),
  name: identity,
  qualifiedName: identity,
  kind,
  language: "go",
  languageKind,
  sharedIdentity: false,
  span: { file: path, start: 0, end: 10 },
  signature: identity,
  declarationHash: digest,
  body: kind === "function" ? "present" : "declaration-only",
  bodyHash: kind === "function" ? digest : null,
  ...extra,
});
const edge = (from, extra = {}) => ({
  from,
  to: null,
  targetName: "target",
  kind: "calls",
  graphKind: "calls",
  resolution: "unresolved",
  span: { file: from.split(":")[1].split("#")[0], start: 1, end: 2 },
  ...extra,
});
const part = (path, nodes, edges = [], extra = {}) => ({
  file: {
    path,
    hash: hash(path),
    bytes: 1000,
    status: "clean",
    coverage: {
      declarations: "complete",
      relationships: "complete",
      targets: "complete",
    },
    ...extra,
  },
  nodes,
  edges,
  diagnostics: [],
});

// A small graph using every resolution that keeps coverage complete.
const a = "pkg/a.go";
const b = "pkg/b.go";
const run = id(a, "function", "Run");
const helper = id(b, "function", "helper");
const validParts = () => [
  part(
    a,
    [node(a, "file", "pkg", "module"), node(a, "function", "Run", "function")],
    [
      edge(run, {
        to: helper,
        availability: "observed",
        resolution: "resolved",
      }),
      edge(run, {
        resolution: "library",
        library: {
          ecosystem: "go-std",
          unit: "fmt",
          symbol: "Println",
          evidence: "import-binding",
        },
      }),
      edge(id(a, "file", "pkg"), {
        kind: "imports",
        graphKind: "imports",
        resolution: "library",
        library: { ecosystem: "go-std", unit: "fmt", evidence: "import-path" },
      }),
    ],
  ),
  part(b, [node(b, "function", "helper", "function")]),
];
const readAll = (head, parts) => {
  const reader = new ObservedGraphV2Reader(head);
  for (const value of parts) reader.readPart(value);
  return reader.finish();
};

test("observed graph v1 still validates and is not read as v2", () => {
  const graph = observeTypescript(
    [{ path: "a.ts", text: "export function f() { return 1; }" }].map(
      (file) => ({ ...file, hash: hash(file.text) }),
    ),
    { label: "working tree", gitCommit: null, dirty: true },
  );
  assert.equal(readObservedGraph(graph).schema, "pymtheg.observed-graph/v1");
  assert.throws(() => readObservedGraphV2Header(graph));
});

test("observed graph v1 keeps its whole-graph node cap", () => {
  const graph = observeTypescript(
    [{ path: "a.ts", text: "export function f() { return 1; }" }].map(
      (file) => ({ ...file, hash: hash(file.text) }),
    ),
    { label: "working tree", gitCommit: null, dirty: true },
  );
  const extra = Array.from({ length: 100001 }, (_, i) => ({
    ...graph.nodes[0],
    id: `extra-${i}`,
  }));
  assert.throws(
    () => readObservedGraph({ ...graph, nodes: [...graph.nodes, ...extra] }),
    /100000|too_big|count bound/,
  );
});

test("observed node IDs encode their separators and round-trip", () => {
  const parts = {
    language: "rust",
    path: "src/a#b@c%d.rs",
    languageKind: "function",
    identity: "m::f@x",
    ordinal: 2,
  };
  const value = observedNodeId(parts);
  assert.equal(value, "rust:src/a%23b%40c%25d.rs#function:m::f%40x@2");
  assert.deepEqual(parseObservedNodeId(value), parts);
  assert.equal(parseObservedNodeId("rust:a.rs#function:f@0"), undefined);
  assert.equal(parseObservedNodeId("rust:a%2.rs#function:f"), undefined);
});

test("a valid observed graph v2 is read part by part", () => {
  assert.deepEqual(readAll(header([a, b]), validParts()), {
    files: 2,
    nodes: 3,
    edges: 3,
    diagnostics: 0,
  });
});

test("observed graph v2 accepts ambiguous, failed and assumed edges with honest coverage", () => {
  const partial = {
    declarations: "complete",
    relationships: "partial",
    targets: "partial",
  };
  const head = header([a, b, "pkg/c.go"], {
    completeness: "partial",
    coverage: { ...partial, declarations: "partial" },
    omittedFiles: [{ path: "pkg/c.go", bytes: 1, reason: "Part too large" }],
  });
  const [first, second] = validParts();
  first.file.coverage = partial;
  first.edges.push(
    edge(run, {
      resolution: "ambiguous",
      candidates: {
        items: [
          { id: helper, availability: "observed" },
          {
            id: id("other/x.go", "function", "x"),
            availability: "outside-selection",
          },
          { id: id("pkg/c.go", "function", "c"), availability: "omitted" },
          { id: id(b, "label", "l"), availability: "unmapped-kind" },
          {
            library: {
              ecosystem: "go",
              unit: "example.com/m",
              symbol: "X",
              evidence: "glob-import",
            },
          },
        ],
        count: 40,
        closure: "open",
        reasons: ["closure-not-recorded"],
      },
    }),
    edge(run, { resolution: "failed", failedFiles: ["pkg/broken.go"] }),
    edge(run, {
      to: helper,
      availability: "observed",
      resolution: "resolved",
      assumptions: ["rust-external-macro-name"],
    }),
  );
  first.edges
    .find((item) => item.candidates)
    .candidates.items.push(
      ...Array.from({ length: 11 }, (_, i) => ({
        id: id(b, "function", `more${i}`),
        availability: "observed",
      })),
    );
  // Five listed above plus eleven more: the first 16 of 40 candidates.
  second.nodes.push(
    ...Array.from({ length: 11 }, (_, i) =>
      node(b, "function", `more${i}`, "function"),
    ),
  );
  assert.equal(readAll(head, [first, second]).nodes, 14);
});

test("observed graph v2 coverage with assumptions is its own claim", () => {
  const assumed = (relationships) => {
    const parts = validParts();
    parts[0].edges[0].assumptions = ["rust-external-macro-name"];
    parts[0].file.coverage.relationships = relationships;
    return parts;
  };
  const head = header([a, b], {
    completeness: "partial",
    coverage: {
      declarations: "complete",
      relationships: "complete-with-assumptions",
      targets: "complete",
    },
  });
  assert.equal(readAll(head, assumed("complete-with-assumptions")).files, 2);
  assert.throws(() => readAll(head, assumed("complete")), /complete/);
  assert.throws(
    () => readAll(header([a, b]), assumed("complete-with-assumptions")),
    /claims more/,
  );
  assert.throws(
    () =>
      readAll(
        head,
        validParts().map((p, i) =>
          i
            ? p
            : {
                ...p,
                file: {
                  ...p.file,
                  coverage: {
                    ...p.file.coverage,
                    relationships: "complete-with-assumptions",
                  },
                },
              },
        ),
      ),
    /complete-with-assumptions/,
  );
  // A graph with assumptions is never reported as a complete observation.
  assert.throws(() =>
    readObservedGraphV2Header({ ...head, completeness: "complete" }),
  );
});

const invalid = {
  "complete coverage with an ambiguous edge": (parts) =>
    parts[0].edges.push(
      edge(run, {
        resolution: "ambiguous",
        candidates: {
          items: [
            { id: helper, availability: "observed" },
            { id: id(b, "function", "helper2"), availability: "observed" },
          ],
          count: 2,
          closure: "closed",
          reasons: [],
        },
      }),
    ),
  "complete coverage with an unresolved edge": (parts) =>
    parts[0].edges.push(edge(run)),
  "complete coverage with a failed edge": (parts) =>
    parts[0].edges.push(
      edge(run, { resolution: "failed", failedFiles: ["pkg/x.go"] }),
    ),
  "complete coverage with a unit-only member link": (parts) => {
    delete parts[0].edges[1].library.symbol;
    parts[0].edges[1].library.evidence = "import-path";
  },
  "candidates on a resolved edge": (parts) =>
    (parts[0].edges[0].candidates = {
      items: [{ id: helper, availability: "observed" }],
      count: 2,
      closure: "open",
      reasons: ["closure-not-recorded"],
    }),
  "a resolved edge without a target": (parts) => (parts[0].edges[0].to = null),
  "a resolved edge without availability": (parts) =>
    delete parts[0].edges[0].availability,
  "a selected target reported outside the selection": (parts) =>
    (parts[0].edges[0].availability = "outside-selection"),
  "an observed target missing from its own file": (parts) =>
    (parts[0].edges[0].to = id(a, "function", "Gone")),
  "a target that is not a node identity": (parts) =>
    (parts[0].edges[0].to = "symbol:abc"),
  "a library edge with a target": (parts) => (parts[0].edges[1].to = helper),
  "a library edge with candidate-only evidence": (parts) =>
    (parts[0].edges[1].library.evidence = "glob-import"),
  "a library unit-only evidence naming a symbol": (parts) =>
    (parts[0].edges[2].library.symbol = "Println"),
  "a failed edge without its failed files": (parts) =>
    parts[0].edges.push(edge(run, { resolution: "failed" })),
  "assumptions on an unresolved edge": (parts) =>
    parts[0].edges.push(edge(run, { assumptions: ["x"] })),
  "an ambiguous edge listing fewer than its first 16": (parts) => {
    parts[0].file.coverage.relationships = "partial";
    parts[0].edges.push(
      edge(run, {
        resolution: "ambiguous",
        candidates: {
          items: [{ id: helper, availability: "observed" }],
          count: 3,
          closure: "closed",
          reasons: [],
        },
      }),
    );
  },
  "an open candidate set without a reason": (parts) => {
    parts[0].file.coverage.relationships = "partial";
    parts[0].edges.push(
      edge(run, {
        resolution: "ambiguous",
        candidates: {
          items: [
            { id: helper, availability: "observed" },
            {
              id: id("x/y.go", "function", "y"),
              availability: "outside-selection",
            },
          ],
          count: 2,
          closure: "open",
          reasons: [],
        },
      }),
    );
  },
  "more than 16 listed candidates": (parts) => {
    parts[0].file.coverage.relationships = "partial";
    parts[0].edges.push(
      edge(run, {
        resolution: "ambiguous",
        candidates: {
          items: Array.from({ length: 17 }, (_, i) => ({
            id: id("x/y.go", "function", `y${i}`),
            availability: "outside-selection",
          })),
          count: 17,
          closure: "closed",
          reasons: [],
        },
      }),
    );
  },
  "complete targets with a target outside the selection": (parts) =>
    parts[0].edges.push(
      edge(run, {
        to: id("x/y.go", "function", "y"),
        availability: "outside-selection",
        resolution: "resolved",
      }),
    ),
  "a node ID naming another file": (parts) =>
    (parts[1].nodes[0].id = id(a, "function", "helper")),
  "an ordinal without shared identity": (parts) =>
    (parts[1].nodes[0].id = id(b, "function", "helper", 1)),
  "a graph kind mapped to the wrong observed kind": (parts) =>
    (parts[1].nodes[0].kind = "method"),
  "an unmapped graph kind": (parts) => {
    parts[1].nodes[0].languageKind = "label";
    parts[1].nodes[0].id = id(b, "label", "helper");
  },
  "a graph link kind mapped to the wrong edge kind": (parts) =>
    (parts[0].edges[0].graphKind = "references"),
  "a TypeScript-only edge kind": (parts) => {
    parts[0].edges[0].kind = "written-by";
    parts[0].edges[0].graphKind = "written-by";
  },
  "a body on a non-callable node": (parts) => {
    parts[0].nodes[0].body = "present";
    parts[0].nodes[0].bodyHash = digest;
  },
  "a declaration-only node with a body hash": (parts) => {
    parts[1].nodes[0].body = "declaration-only";
  },
  "a parsed body in a failed file": (parts) => {
    parts[1].file.status = "failed";
    parts[1].file.coverage.declarations = "partial";
  },
  "complete declarations in a failed file": (parts) => {
    parts[1].file.status = "failed";
    parts[1].nodes[0].body = "unparsed";
  },
  "an edge from a node outside its part": (parts) =>
    (parts[1].edges = [edge(run)]),
  "a span in another file": (parts) => (parts[1].nodes[0].span.file = a),
  "a span past the end of its file": (parts) =>
    (parts[1].nodes[0].span.end = 1001),
  "text that does not match its hash": (parts) =>
    (parts[1].file.text = "x".repeat(1000)),
  "a repeated node": (parts) => parts[1].nodes.push(parts[1].nodes[0]),
  "a language without a route": (parts) => {
    parts[1].nodes[0].language = "rust";
    parts[1].nodes[0].id = observedNodeId({
      language: "rust",
      path: b,
      languageKind: "function",
      identity: "helper",
      ordinal: 0,
    });
  },
  "a part given twice": (parts) => parts.push(parts[1]),
  "a part outside the selection": (parts) => parts.push(part("pkg/z.go", [])),
  "a missing part": (parts) => parts.pop(),
};
// The reason each case must fail with, so none passes on an unrelated error.
const reasons = {
  "complete coverage with an ambiguous edge": /cannot be reported as complete/,
  "complete coverage with an unresolved edge": /cannot be reported as complete/,
  "complete coverage with a failed edge": /cannot be reported as complete/,
  "complete coverage with a unit-only member link":
    /cannot be reported as complete/,
  "candidates on a resolved edge": /wrong target facts/,
  "a resolved edge without a target": /wrong target facts/,
  "a resolved edge without availability": /wrong target facts/,
  "a selected target reported outside the selection":
    /is observed, not outside-selection/,
  "an observed target missing from its own file": /not a node of its file/,
  "a target that is not a node identity": /not an observed node identity/,
  "a library edge with a target": /wrong target facts/,
  "a library edge with candidate-only evidence":
    /only supports a candidate set/,
  "a library unit-only evidence naming a symbol": /names a unit, not a symbol/,
  "a failed edge without its failed files": /wrong target facts/,
  "assumptions on an unresolved edge": /wrong target facts/,
  "an ambiguous edge listing fewer than its first 16": /first 16 candidates/,
  "an open candidate set without a reason": /first 16 candidates/,
  "more than 16 listed candidates": /too_big/,
  "complete targets with a target outside the selection":
    /Targets outside this observation/,
  "a node ID naming another file": /does not match its identity/,
  "an ordinal without shared identity": /does not match its identity/,
  "a graph kind mapped to the wrong observed kind": /does not map to method/,
  "an unmapped graph kind": /Graph kind label does not map/,
  "a graph link kind mapped to the wrong edge kind":
    /references does not map to calls/,
  "a TypeScript-only edge kind": /written-by does not map/,
  "a body on a non-callable node": /invalid body category/,
  "a declaration-only node with a body hash": /invalid body category/,
  "a parsed body in a failed file": /invalid body category/,
  "complete declarations in a failed file": /unknown declarations/,
  "an edge from a node outside its part": /start at a node in its part/,
  "a span in another file": /invalid source provenance/,
  "a span past the end of its file": /invalid source provenance/,
  "text that does not match its hash": /does not match its text/,
  "a repeated node": /repeats a node identity/,
  "a language without a route": /No route is recorded for rust/,
  "a part given twice": /given once/,
  "a part outside the selection": /given once/,
  "a missing part": /missing parts/,
};
// A header that claims nothing, so each case fails on the part's own facts.
const partialHeader = () =>
  header([a, b], {
    completeness: "partial",
    coverage: {
      declarations: "partial",
      relationships: "partial",
      targets: "partial",
    },
  });
assert.deepEqual(Object.keys(reasons), Object.keys(invalid));
for (const [name, mutate] of Object.entries(invalid))
  test(`observed graph v2 rejects ${name}`, () => {
    assert.equal(readAll(partialHeader(), validParts()).files, 2);
    const parts = validParts();
    mutate(parts);
    assert.throws(() => readAll(partialHeader(), parts), reasons[name]);
  });

test("observed graph v2 rejects a header claiming more than its parts", () => {
  for (const key of ["declarations", "relationships", "targets"]) {
    const parts = validParts();
    parts[1].file.coverage[key] = "partial";
    assert.equal(readAll(partialHeader(), parts).files, 2);
    assert.throws(() => readAll(header([a, b]), parts), /claims more/);
  }
});

test("observed graph v2 headers reject inconsistent claims", () => {
  assert.throws(() => readObservedGraphV2Header(header([a, a])));
  assert.throws(() =>
    readObservedGraphV2Header(
      header([a], { omittedFiles: [{ path: b, bytes: 1, reason: "x" }] }),
    ),
  );
  assert.throws(() =>
    readObservedGraphV2Header(
      header([a, b], { omittedFiles: [{ path: b, bytes: 1, reason: "x" }] }),
    ),
  );
  assert.throws(() =>
    readObservedGraphV2Header({
      ...header([a]),
      completeness: "complete",
      coverage: {
        declarations: "complete",
        relationships: "partial",
        targets: "complete",
      },
    }),
  );
  assert.throws(() =>
    readObservedGraphV2Header({
      ...header([a]),
      reader: { id: "code-graph", version: "1", route: {} },
    }),
  );
  assert.throws(() =>
    readObservedGraphV2Header({
      ...header([a]),
      reader: { id: "code-graph", version: "1", route: { go: "fast" } },
    }),
  );
});

test("observed graph v2 has no whole-graph count cap and holds one part at a time", () => {
  const files = 1001;
  const perFile = 100;
  const paths = Array.from({ length: files }, (_, i) => `pkg/f${i}.go`);
  let built = 0;
  let largestPart = 0;
  function* parts() {
    for (const path of paths) {
      const nodes = Array.from({ length: perFile }, (_, i) =>
        node(path, "function", `f${i}`, "function"),
      );
      const edges = nodes
        .slice(1)
        .map((target, i) =>
          edge(nodes[i].id, {
            to: target.id,
            availability: "observed",
            resolution: "resolved",
          }),
        );
      built++;
      largestPart = Math.max(largestPart, nodes.length);
      yield part(path, nodes, edges);
    }
  }
  const totals = readAll(header(paths), parts());
  assert.deepEqual(totals, {
    files,
    nodes: files * perFile,
    edges: files * (perFile - 1),
    diagnostics: 0,
  });
  assert.ok(totals.nodes > 100000);
  assert.equal(built, files);
  assert.equal(largestPart, perFile);
});
