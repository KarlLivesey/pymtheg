// SPDX-License-Identifier: MIT
// Provenance checks that the observed graph schemas cannot express: spans
// inside their files, hashes against text, identities and coverage claims.
import { libraryTarget } from "../graph/identity.js";
import type { LibraryTarget } from "../graph/types.js";
import { hash } from "../shared/identity.js";
import type {
  ObservedGraph,
  ObservedGraphV2Header,
  ObservedPartV2,
} from "./schema.js";

/** Internal assembly boundary: metadata and each file part must already have
 * passed their schemas. Avoid cloning every validated node/edge a second time. */
export function validateObservedGraphProvenance(
  graph: ObservedGraph,
): ObservedGraph {
  if (
    graph.files.length > 10000 ||
    graph.nodes.length > 100000 ||
    graph.edges.length > 1000000
  )
    throw Error(
      "Observed graph exceeds the file, declaration or relationship count bound",
    );
  const files = new Map(graph.files.map((file) => [file.path, file]));
  const nodes = new Set(graph.nodes.map((node) => node.id));
  if (files.size !== graph.files.length || nodes.size !== graph.nodes.length)
    throw Error("Observed graph contains duplicate file or node identities");
  const kinds = new Map(graph.nodes.map((n) => [n.id, n.kind]));
  for (const forward of graph.inheritanceForwards ?? [])
    if (!files.has(forward.file))
      throw Error(
        "Observed graph has invalid inheritance forwarding provenance",
      );
  for (const origin of graph.inheritanceOrigins ?? [])
    if (
      !["class", "binding", "module"].includes(kinds.get(origin.owner) ?? "") ||
      (origin.base !== null && kinds.get(origin.base) !== "class") ||
      (origin.base === null && !origin.importTarget)
    )
      throw Error("Observed graph has invalid inheritance provenance");
  const omissions = new Set<string>();
  for (const omitted of graph.omittedFiles ?? []) {
    if (
      files.has(omitted.path) ||
      omissions.has(omitted.path) ||
      graph.coverage.declarations === "complete"
    )
      throw Error(
        "Omitted code must have a distinct identity and partial declaration coverage",
      );
    omissions.add(omitted.path);
  }
  const checkSpan = (location: ObservedGraph["nodes"][number]["span"]) => {
    const file = files.get(location.file);
    if (
      !file ||
      location.end < location.start ||
      (file.text !== undefined && location.end > file.text.length)
    )
      throw Error("Observed graph has invalid source provenance");
  };
  const exportKeys = new Set<string>();
  for (const alias of graph.moduleObjectAliases ?? [])
    if (!files.has(alias.file))
      throw Error("Observed graph has invalid module-object alias provenance");
  for (const id of graph.originIndependentTargets ?? [])
    if (!nodes.has(id))
      throw Error("Observed graph has invalid lexical-call provenance");
  for (const file of [
    ...(graph.commonjsFiles ?? []),
    ...(graph.opaqueExportFiles ?? []),
  ])
    if (!files.has(file))
      throw Error("Observed graph has invalid CommonJS provenance");
  for (const alias of graph.moduleMemberAliases ?? [])
    if (!files.has(alias.file))
      throw Error("Observed graph has invalid member alias provenance");
  for (const write of graph.importedWrites ?? [])
    if (!nodes.has(write.writer))
      throw Error("Observed graph has invalid imported write provenance");
    else checkSpan(write.span);
  for (const entry of graph.exports ?? []) {
    const key = entry.file + "\0" + entry.name;
    if (
      !files.has(entry.file) ||
      !nodes.has(entry.nodeId) ||
      exportKeys.has(key)
    )
      throw Error("Observed graph has invalid or duplicate export provenance");
    exportKeys.add(key);
  }
  graph.nodes.forEach((node) => checkSpan(node.span));
  graph.edges.forEach((edge) => checkSpan(edge.span));
  graph.diagnostics.forEach((item) => checkSpan(item.span));
  for (const file of graph.files)
    if (
      file.text !== undefined &&
      (Buffer.byteLength(file.text) !== file.bytes ||
        hash(file.text) !== file.hash)
    )
      throw Error("Observed source hash or byte count does not match its text");
  if (
    graph.completeness === "complete" &&
    (graph.coverage.declarations !== "complete" ||
      graph.coverage.relationships !== "complete")
  )
    throw Error(
      "Incomplete coverage cannot be reported as a complete observed graph",
    );
  if (
    graph.coverage.relationships === "complete" &&
    graph.edges.some((edge) => edge.resolution === "unresolved")
  )
    throw Error("Unresolved relationships cannot be reported as complete");
  for (const edge of graph.edges)
    if (
      !nodes.has(edge.from) ||
      (edge.to !== null && !nodes.has(edge.to)) ||
      (edge.resolution === "resolved") !== (edge.to !== null)
    )
      throw Error("Observed graph contains an invalid edge");
  return graph;
}

// ---- Observed graph v2 ----

type Language = ObservedPartV2["nodes"][number]["language"];
type NodeV2 = ObservedPartV2["nodes"][number];
type EdgeV2 = ObservedPartV2["edges"][number];
type Coverage = ObservedPartV2["file"]["coverage"];
type Availability = NonNullable<EdgeV2["availability"]>;

/** Graph symbol kind to observed node kind (OBS-0, Node kinds). */
const nodeKinds: Record<Language, Record<string, NodeV2["kind"]>> = {
  go: {
    file: "module",
    function: "function",
    method: "method",
    struct: "type",
    type: "type",
    alias: "type",
    interface: "interface",
    field: "field",
    var: "binding",
    const: "binding",
  },
  rust: {
    module: "module",
    function: "function",
    method: "method",
    struct: "type",
    enum: "type",
    type: "type",
    variant: "field",
    trait: "interface",
    const: "binding",
    static: "binding",
    macro: "macro",
    impl: "impl",
  },
};
/** Graph link kind to observed edge kind (OBS-0, Edge kinds). */
const edgeKinds: Record<Language, Record<string, EdgeV2["kind"]>> = {
  go: {
    contains: "contains",
    imports: "imports",
    calls: "calls",
    references: "references",
    receiver: "uses-type",
    embeds: "uses-type",
    implements: "implements",
  },
  rust: {
    contains: "contains",
    modules: "contains",
    imports: "imports",
    calls: "calls",
    values: "references",
    patterns: "references",
    types: "uses-type",
    implements: "implements",
    macros: "uses-macro",
  },
};
const mapped = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** `%`, `#` and `@` are encoded so an observed node ID splits unambiguously. */
const encodePart = (value: string) =>
  value.replace(/[%#@]/g, encodeURIComponent);
function decodePart(value: string): string | undefined {
  const decoded = value.replace(/%(25|23|40)/g, (_, code: string) =>
    String.fromCharCode(parseInt(code, 16)),
  );
  return encodePart(decoded) === value ? decoded : undefined;
}

export interface ObservedNodeIdParts {
  language: string;
  path: string;
  languageKind: string;
  identity: string;
  ordinal: number;
}
/** `lang:path#kind:identity[@ordinal]`, the ordinal only when above 0. */
export function observedNodeId(parts: ObservedNodeIdParts): string {
  return (
    `${parts.language}:${encodePart(parts.path)}#${parts.languageKind}:` +
    encodePart(parts.identity) +
    (parts.ordinal > 0 ? `@${parts.ordinal}` : "")
  );
}
export function parseObservedNodeId(
  id: string,
): ObservedNodeIdParts | undefined {
  const match =
    /^([a-z][a-z0-9-]*):([^#@]+)#([a-z][a-z0-9_-]*):([^#@]*)(?:@([1-9][0-9]*))?$/.exec(
      id,
    );
  if (!match) return undefined;
  const path = decodePart(match[2]!);
  const identity = decodePart(match[4]!);
  if (path === undefined || identity === undefined) return undefined;
  return {
    language: match[1]!,
    path,
    languageKind: match[3]!,
    identity,
    ordinal: match[5] === undefined ? 0 : Number(match[5]),
  };
}

const fail = (message: string): never => {
  throw Error(message);
};
/** A definite library target names its symbol, or the whole unit an
 * `imports` edge brings in (D20); a unit-only member link names its package
 * only and keeps relationship coverage partial. */
const counts = (edge: EdgeV2) =>
  edge.resolution === "resolved" ||
  (edge.resolution === "library" &&
    (edge.library!.symbol !== undefined || edge.kind === "imports"));
type Library = NonNullable<EdgeV2["library"]>;
const checkLibrary = (value: Library, definite: boolean) =>
  // The store already checked that a version's source is a clean manifest
  // or lockfile in the snapshot; the file-name rule is still applied here.
  // Parsed optional fields are absent, never undefined, as LibraryTarget needs.
  libraryTarget(value as LibraryTarget, definite, () => true);

export function validateObservedGraphV2Header(
  header: ObservedGraphV2Header,
): ObservedGraphV2Header {
  const scope = new Set(header.scope.files);
  if (scope.size !== header.scope.files.length)
    fail("Observed graph v2 lists a selected file twice");
  const omitted = new Set<string>();
  for (const file of header.omittedFiles ?? []) {
    if (!scope.has(file.path) || omitted.has(file.path))
      fail("An omitted file must be a distinct selected file");
    omitted.add(file.path);
  }
  if (omitted.size && header.coverage.declarations === "complete")
    fail("Omitted code must have partial declaration coverage");
  if (
    header.completeness === "complete" &&
    (header.coverage.declarations !== "complete" ||
      header.coverage.relationships !== "complete")
  )
    fail("Incomplete coverage cannot be reported as a complete observed graph");
  if (!Object.keys(header.reader.route).length)
    fail("Observed graph v2 must record the route of each language");
  return header;
}

export interface ObservedGraphV2Totals {
  files: number;
  nodes: number;
  edges: number;
  diagnostics: number;
}

/**
 * Validates v2 parts one at a time against their header. It keeps only the
 * header's file sets, the paths seen and running totals; node and edge
 * uniqueness across parts follows from IDs carrying their file's path.
 */
export interface ObservedGraphV2Validator {
  readonly header: ObservedGraphV2Header;
  readonly totals: ObservedGraphV2Totals;
  readonly scope: Set<string>;
  readonly omitted: Set<string>;
  readonly seen: Set<string>;
  readonly coverage: {
    declarations: Set<string>;
    relationships: Set<string>;
    targets: Set<string>;
  };
}
export function createObservedGraphV2Validator(
  header: ObservedGraphV2Header,
): ObservedGraphV2Validator {
  return {
    header,
    totals: { files: 0, nodes: 0, edges: 0, diagnostics: 0 },
    scope: new Set(header.scope.files),
    omitted: new Set(header.omittedFiles?.map((file) => file.path)),
    seen: new Set(),
    coverage: {
      declarations: new Set(),
      relationships: new Set(),
      targets: new Set(),
    },
  };
}

export function validateObservedPartV2(
  validator: ObservedGraphV2Validator,
  part: ObservedPartV2,
): ObservedPartV2 {
  const { file } = part;
  if (
    !validator.scope.has(file.path) ||
    validator.omitted.has(file.path) ||
    validator.seen.has(file.path)
  )
    fail("An observed part must be a selected, kept file given once");
  if (
    file.text !== undefined &&
    (Buffer.byteLength(file.text) !== file.bytes ||
      hash(file.text) !== file.hash)
  )
    fail("Observed source hash or byte count does not match its text");
  if (file.status === "failed" && file.coverage.declarations === "complete")
    fail("A failed file has unknown declarations, never complete ones");
  // Spans are UTF-16 offsets, never more than the file's UTF-8 bytes.
  const checkSpan = (location: NodeV2["span"]) => {
    if (
      location.file !== file.path ||
      location.end < location.start ||
      location.end > (file.text?.length ?? file.bytes)
    )
      fail("Observed graph has invalid source provenance");
  };
  const nodes = new Map<string, NodeV2>();
  for (const node of part.nodes) {
    checkNode(validator, node, file);
    checkSpan(node.span);
    if (nodes.has(node.id)) fail("Observed part repeats a node identity");
    nodes.set(node.id, node);
  }
  let assumed = false;
  let allCount = true;
  let allObserved = true;
  for (const edge of part.edges) {
    const source = nodes.get(edge.from);
    if (!source) fail("An observed edge must start at a node in its part");
    if (mapped(edgeKinds[source!.language], edge.graphKind) !== edge.kind)
      fail(`Graph link kind ${edge.graphKind} does not map to ${edge.kind}`);
    checkSpan(edge.span);
    checkEdge(validator, edge, file.path, nodes);
    assumed ||= edge.assumptions !== undefined;
    allCount &&= counts(edge);
    allObserved &&=
      (edge.availability ?? "observed") === "observed" &&
      (edge.candidates?.items ?? []).every(
        (item) => !("id" in item) || item.availability === "observed",
      );
  }
  part.diagnostics.forEach((item) => checkSpan(item.span));
  checkCoverage(file.coverage, { assumed, allCount, allObserved });
  validator.seen.add(file.path);
  validator.coverage.declarations.add(file.coverage.declarations);
  validator.coverage.relationships.add(file.coverage.relationships);
  validator.coverage.targets.add(file.coverage.targets);
  validator.totals.files++;
  validator.totals.nodes += part.nodes.length;
  validator.totals.edges += part.edges.length;
  validator.totals.diagnostics += part.diagnostics.length;
  return part;
}

/** Every kept file has its part, and the header claims no more than they do. */
export function finishObservedGraphV2(
  validator: ObservedGraphV2Validator,
): ObservedGraphV2Totals {
  if (validator.seen.size !== validator.scope.size - validator.omitted.size)
    fail("Observed graph v2 is missing parts for selected files");
  const { coverage } = validator.header;
  const only = (set: Set<string>, ...values: string[]) =>
    [...set].every((value) => values.includes(value));
  if (
    (coverage.declarations === "complete" &&
      !only(validator.coverage.declarations, "complete")) ||
    (coverage.targets === "complete" &&
      !only(validator.coverage.targets, "complete")) ||
    (coverage.relationships === "complete" &&
      !only(validator.coverage.relationships, "complete")) ||
    (coverage.relationships === "complete-with-assumptions" &&
      (!only(
        validator.coverage.relationships,
        "complete",
        "complete-with-assumptions",
      ) ||
        !validator.coverage.relationships.has("complete-with-assumptions")))
  )
    fail("Observed graph v2 coverage claims more than its parts show");
  return { ...validator.totals };
}

function checkNode(
  validator: ObservedGraphV2Validator,
  node: NodeV2,
  file: ObservedPartV2["file"],
) {
  const id = parseObservedNodeId(node.id);
  if (
    !id ||
    id.language !== node.language ||
    id.path !== file.path ||
    id.languageKind !== node.languageKind ||
    (id.ordinal > 0 && !node.sharedIdentity)
  )
    fail(`Observed node ${node.id} does not match its identity`);
  if (mapped(nodeKinds[node.language], node.languageKind) !== node.kind)
    fail(`Graph kind ${node.languageKind} does not map to ${node.kind}`);
  if (!validator.header.reader.route[node.language])
    fail(`No route is recorded for ${node.language}`);
  const callable = node.kind === "function" || node.kind === "method";
  if (
    (!callable && !["declaration-only", "unparsed"].includes(node.body)) ||
    (file.status === "failed" && node.body !== "unparsed") ||
    (node.body === "declaration-only" && node.bodyHash !== null) ||
    (["empty", "fail-fast", "present"].includes(node.body) &&
      node.bodyHash === null)
  )
    fail(`Observed node ${node.id} has an invalid body category`);
}

function checkEdge(
  validator: ObservedGraphV2Validator,
  edge: EdgeV2,
  path: string,
  nodes: Map<string, NodeV2>,
) {
  const { resolution } = edge;
  if (
    (resolution === "resolved") !== (edge.to !== null) ||
    (resolution === "resolved") !== (edge.availability !== undefined) ||
    (resolution === "library") !== (edge.library !== undefined) ||
    (resolution === "ambiguous") !== (edge.candidates !== undefined) ||
    (resolution === "failed") !== (edge.failedFiles !== undefined) ||
    (edge.assumptions !== undefined &&
      resolution !== "resolved" &&
      resolution !== "library")
  )
    fail(`An observed ${resolution} edge carries the wrong target facts`);
  if (edge.to !== null)
    checkTarget(validator, edge.to, edge.availability!, path, nodes);
  if (edge.library) checkLibrary(edge.library, true);
  if (
    edge.failedFiles &&
    new Set(edge.failedFiles).size !== edge.failedFiles.length
  )
    fail("An observed edge lists a failed file twice");
  const set = edge.candidates;
  if (!set) return;
  if (
    set.items.length !== Math.min(set.count, 16) ||
    (set.closure === "open") !== set.reasons.length > 0
  )
    fail("An ambiguous edge must list its first 16 candidates and closure");
  const keys = new Set<string>();
  for (const item of set.items) {
    if ("id" in item)
      checkTarget(validator, item.id, item.availability, path, nodes);
    else checkLibrary(item.library, false);
    keys.add("id" in item ? item.id : JSON.stringify(item.library));
  }
  if (keys.size !== set.items.length)
    fail("An ambiguous edge lists a candidate twice");
}

function checkTarget(
  validator: ObservedGraphV2Validator,
  to: string,
  availability: Availability,
  path: string,
  nodes: Map<string, NodeV2>,
) {
  const id = parseObservedNodeId(to);
  const language = id?.language;
  if (!id || (language !== "go" && language !== "rust"))
    return fail(`Observed target ${to} is not an observed node identity`);
  const expected: Availability = !mapped(nodeKinds[language], id.languageKind)
    ? "unmapped-kind"
    : validator.omitted.has(id.path)
      ? "omitted"
      : validator.scope.has(id.path)
        ? "observed"
        : "outside-selection";
  if (availability !== expected)
    fail(`Observed target ${to} is ${expected}, not ${availability}`);
  if (expected === "observed" && id.path === path && !nodes.has(to))
    fail(`Observed target ${to} is not a node of its file`);
}

function checkCoverage(
  coverage: Coverage,
  edges: { assumed: boolean; allCount: boolean; allObserved: boolean },
) {
  const { relationships } = coverage;
  if (
    (relationships === "complete" && (!edges.allCount || edges.assumed)) ||
    (relationships === "complete-with-assumptions" &&
      (!edges.allCount || !edges.assumed))
  )
    fail(`Relationships cannot be reported as ${relationships}`);
  if (coverage.targets === "complete" && !edges.allObserved)
    fail("Targets outside this observation cannot be reported as complete");
}
