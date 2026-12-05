// SPDX-License-Identifier: MIT
// Stored observed-graph format: older graphs still read, and a graph that claims more than its parts show is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "../dist/shared/identity.js";
import { observeTypescript } from "../dist/implementation/typescript.js";
import {
  createObservedGraphV2Reader,
  finishObservedGraphV2,
  readObservedPartV2,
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
  const reader = createObservedGraphV2Reader(head);
  for (const value of parts) readObservedPartV2(reader, value);
  return finishObservedGraphV2(reader);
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
  "a resolved edge without a target": (parts) => (parts[0].edges[0].to = null),
  "a span past the end of its file": (parts) =>
    (parts[1].nodes[0].span.end = 1001),
  "text that does not match its hash": (parts) =>
    (parts[1].file.text = "x".repeat(1000)),
  "a part given twice": (parts) => parts.push(parts[1]),
  "a missing part": (parts) => parts.pop(),
};
// The reason each case must fail with, so none passes on an unrelated error.
const reasons = {
  "complete coverage with an ambiguous edge": /cannot be reported as complete/,
  "complete coverage with an unresolved edge": /cannot be reported as complete/,
  "complete coverage with a failed edge": /cannot be reported as complete/,
  "a resolved edge without a target": /wrong target facts/,
  "a span past the end of its file": /invalid source provenance/,
  "text that does not match its hash": /does not match its text/,
  "a part given twice": /given once/,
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
