// SPDX-License-Identifier: MIT
import { documentSetHash } from "./manifest.js";
import { nativeDocumentsOf } from "./import-merge.js";
import { identifiedHeadings } from "./heading-identities.js";
import {
  architectureLimits,
  maxStoredDocuments,
  documentCountsWithinLimits,
} from "./limits.js";
import { parseArchitectureJson } from "./json.js";
import { z } from "zod";
import { hash } from "../shared/identity.js";
import {
  architectureIndexVersion,
  documentSchema,
  inEdgeOrder,
  type ArchitectureDocument,
  type ArchitectureEntity,
  type ArchitectureIndex,
} from "./schema.js";
import {
  addEntity,
  chooseDefinition,
  findRevisionFamilies,
  newArchitectureBuild,
  onePerDocument,
  record,
  type ArchitectureBuild,
} from "./model-build.js";
import { addDocument, visitBudgetError } from "./model-fragment.js";
import { type IndexCache } from "./index-cache.js";
import { documentHash, knownDocument } from "./stored-document.js";
import { indexCallEdges, indexForeignEntities } from "./model-catalogue.js";
import { indexTypeReferences } from "./model-type-references.js";
import { asView, chunks, type ArchitectureView } from "./view.js";
import {
  nativeEntity,
  nativeKey,
  type NativeRecords,
} from "./native-records.js";
import { planEntity } from "./plan-entity.js";
export * from "./schema.js";
/** Preserves every original document. The index is navigation, not semantic verification. */
export function indexArchitecture(
  input: ArchitectureDocument[],
  limits: { maxVisits?: number; measureCapacity?: boolean } = {},
  /** Per-document results kept from earlier indexing (`index-cache.ts`). */
  cache?: IndexCache,
): ArchitectureIndex {
  return buildIndex(input, limits, cache).index;
}

/** An index built without the native records `native` holds, and where
 * they belong in it: each held document's place in its entities (its
 * records follow its own), and the IDs a conflict gives some of them
 * (`${path}\0${position}`). Everything else in the index is as
 * `indexArchitecture` makes it with them (overlay-view.ts). */
export interface ResidentIndex {
  index: ArchitectureIndex;
  placement: Map<string, number>;
  /** Each held document's place in the edges: its records' edges follow
   * the edges of the documents before it. */
  edgePlacement: Map<string, number>;
  renamed: Map<string, { id: string; conflictOf: string }>;
}
export function indexResident(
  input: ArchitectureDocument[],
  native: NativeRecords,
  cache?: IndexCache,
  measureCapacity = false,
): ResidentIndex {
  const resident = buildIndex(input, { measureCapacity }, cache, native);
  // Its edges in the schema's field order, as an index read back from the
  // store has them: a view's answer is the same text as the stored index's.
  const { edges } = resident.index;
  for (let i = 0; i < edges.length; i++) edges[i] = inEdgeOrder(edges[i]!);
  return resident;
}

function buildIndex(
  input: ArchitectureDocument[],
  limits: { maxVisits?: number; measureCapacity?: boolean },
  cache: IndexCache | undefined,
  native?: NativeRecords,
): ResidentIndex {
  // A stored document whose hash and size are known is checked by its
  // path alone: its text, valid when stored, is read only if asked.
  const checked = z
      .array(documentSchema)
      .min(1)
      .max(maxStoredDocuments)
      .refine(
        documentCountsWithinLimits,
        "A snapshot supports 4,096 architecture documents and 10,000 observed-code parts.",
      )
      .parse(
        input.map((d) => (knownDocument(d) ? { path: d.path, text: "" } : d)),
      ),
    docs = input.map((d, i) => knownDocument(d) ?? checked[i]!),
    paths = new Set<string>();
  let indexVisits = 0;
  if (
    limits.maxVisits !== undefined &&
    (!Number.isSafeInteger(limits.maxVisits) ||
      limits.maxVisits < 1 ||
      limits.maxVisits > 10_000_000)
  )
    throw Error("Architecture visit budget must be 1..10000000");
  const documents = docs.map((d) => {
    if (paths.has(d.path)) throw Error("Duplicate document path " + d.path);
    paths.add(d.path);
    const known = knownDocument(d);
    const bytes = known?.bytes ?? Buffer.byteLength(d.text);
    if (bytes > architectureLimits.documentBytes)
      throw Error(d.path + " exceeds the 16 MiB document limit");
    return { path: d.path, hash: documentHash(cache, d), bytes };
  });
  const total = documents.reduce((n, d) => n + d.bytes, 0);
  if (total > architectureLimits.designBytes)
    throw Error("Architecture design exceeds 512 MiB");
  // Native records share the design folder's storage bound. Check the
  // other documents before indexing, then charge any invalid plan to
  // that same import budget as soon as its fragment is available.
  const candidates = new Set(
    total > architectureLimits.snapshotBytes ? nativeDocumentsOf(docs) : [],
  );
  let imported = 0;
  function countImport(bytes: number) {
    imported += bytes;
    // Only a private preview may finish indexing an over-budget change,
    // so it can measure both charges. The design bound still applies.
    if (!limits.measureCapacity && imported > architectureLimits.snapshotBytes)
      throw Error("Architecture import exceeds 128 MiB");
  }
  if (total > architectureLimits.snapshotBytes)
    for (const d of documents)
      if (!candidates.has(d.path)) countImport(d.bytes);
  // A hang backstop in proportion to what is indexed: indexing makes a few
  // visits per record, link or heading, each many bytes of text, so a
  // design of any size stays well within it; the floor covers small ones.
  const maxVisits =
    limits.maxVisits ??
    Math.max(
      architectureLimits.indexVisits,
      architectureLimits.indexVisitsPerByte * total,
    );
  const visit = () => {
    if (++indexVisits > maxVisits) throw visitBudgetError(maxVisits);
  };
  const build = newArchitectureBuild(visit),
    { entities, edges, warnings, catalogues } = build;
  const headingIndex = identifiedHeadings(docs, cache);
  warnings.push(...headingIndex.warnings);
  // Each document is indexed on its own (or its kept result reused) and
  // added in document order.
  const held = new Set(native?.paths),
    placement = new Map<string, number>(),
    pendingAt = new Map<string, number>(),
    edgePlacement = new Map<string, number>(),
    renamed = new Map<string, { id: string; conflictOf: string }>();
  for (const [i, d] of docs.entries()) {
    const fragment = addDocument(
      build,
      d,
      headingIndex.headings.get(d.path) ?? [],
      maxVisits,
      cache,
      held.has(d.path),
      held.has(d.path) ? native!.planFacts(d.path) : undefined,
    );
    indexVisits += fragment.visits;
    if (!fragment.validPlan && candidates.has(d.path))
      countImport(documents[i]!.bytes);
    if (held.has(d.path)) {
      placement.set(d.path, entities.length);
      pendingAt.set(d.path, build.pendingEdges.length);
    }
    if (indexVisits > maxVisits) throw visitBudgetError(maxVisits);
  }
  if (native) for (const owner of native.owners()) build.owners.add(owner);
  indexForeignEntities(build);
  for (const owner of [...build.owners].sort())
    addEntity(build, {
      id: "owner:" + owner,
      key: owner,
      name: owner,
      kind: "owner",
      owner,
      status: "structural-group",
      summary: "Functions and types owned by " + owner,
      contentHash: hash(owner),
      document: catalogues[0]?.path ?? docs[0]!.path,
      pointer: [],
      identity: "name-derived",
    });
  if (native) separateWithNative(build, native, placement, renamed);
  else separateConflicts(build);
  findRevisionFamilies(build);
  const ids = new Set(entities.map((e) => e.id));
  // A native record's ID, under the ID a conflict gave it.
  const renamedIds = new Set([...renamed.values()].map((r) => r.id));
  const has = (id: string) =>
    ids.has(id) ||
    (!!native &&
      (renamedIds.has(id) ||
        (id.startsWith("plan:") &&
          native.withId(id.slice(5)).some((r) => !renamed.has(nativeKey(r))))));
  resolveForeignLinks(build, (key) =>
    native ? native.withTitle(key).map((r) => nativeEntity(r, renamed)) : [],
  );
  for (const [path, at] of pendingAt)
    edgePlacement.set(path, edges.length + at);
  for (const { owner, edge } of build.pendingEdges)
    edges.push({ ...edge, from: owner.id });
  // A name defined once per document resolves within each document.
  for (const [name, named] of build.functions)
    if (named.length > 1 && !onePerDocument(named))
      warnings.push(
        `Ambiguous function name ${name}; its definitions remain visible and calls using that name are unresolved.`,
      );
  indexCallEdges(build);
  indexTypeReferences(build);
  const shared = [...build.sharedAcrossDocuments];
  if (shared.length)
    warnings.push(
      `${shared.length} identities are defined once in each of several documents (for example ${shared.slice(0, 5).join(", ")}). Every definition stays visible; a reference resolves to the definition in its own document, and a reference from any other document is unresolved.`,
    );
  for (const [document, noted] of build.otherRevisionOnly) {
    const names = [...noted.names];
    warnings.push(
      `${document}: ${names.length} references name definitions found only in another revision (${[...noted.documents].sort().join(", ")}), so they stay unresolved: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}.`,
    );
  }
  if (!catalogues.length && !entities.length)
    warnings.push(
      "Documents retained; no supported catalogue or structured planning records were found.",
    );
  for (const edge of edges) edge.unresolved = !has(edge.to);
  warnings.push(
    "Retained architecture records are claims; importing them does not prove the claims or that code implements them.",
  );
  const id = documentSetHash(documents);
  const index: ArchitectureIndex = {
    schema: "pymtheg.architecture/v1",
    indexVersion: architectureIndexVersion,
    id,
    entities,
    edges,
    documents,
    warnings,
    measurements: {
      documents: docs.length,
      bytes: total,
      entities: entities.length,
      edges: edges.length,
      indexVisits,
    },
  };
  return { index, placement, edgePlacement, renamed };
}
/** Keep every definition of a duplicated identity visible under a distinct id. */
function separateConflicts(build: ArchitectureBuild): void {
  const catalogues = cataloguePaths(build);
  for (const [id, bucket] of build.buckets)
    separateBucket(build, catalogues, id, bucket);
}
/** `separateConflicts` with the native records `native` holds among the
 * definitions, where the full index would list them: a bucket's members
 * and the buckets themselves in the order the index adds them. A native
 * record's conflict ID is kept in `renamed`. */
function separateWithNative(
  build: ArchitectureBuild,
  native: NativeRecords,
  placement: ReadonlyMap<string, number>,
  renamed: Map<string, { id: string; conflictOf: string }>,
): void {
  type Member = { entity: ArchitectureEntity; at: [number, number] };
  const index = new Map(build.entities.map((e, i) => [e, i]));
  const before = (a: Member["at"], b: Member["at"]) =>
    a[0] - b[0] || a[1] - b[1];
  const definitions = new Map<string, Member[]>();
  for (const [id, bucket] of build.buckets)
    definitions.set(
      id,
      bucket.map((entity) => ({ entity, at: [index.get(entity)!, 0] })),
    );
  const natives = new Map<ArchitectureEntity, string>();
  const addNative = (id: string) => {
    const members = definitions.get("plan:" + id) ?? [];
    if (members.some((m) => natives.has(m.entity))) return;
    for (const r of native.withId(id)) {
      const entity = planEntity(r.item, r.path, r.position);
      natives.set(entity, nativeKey(r));
      // After the held document's own entities, in position order.
      members.push({ entity, at: [placement.get(r.path)! - 0.5, r.position] });
    }
    definitions.set(
      "plan:" + id,
      members.sort((a, b) => before(a.at, b.at)),
    );
  };
  for (const id of definitions.keys())
    if (id.startsWith("plan:") && native.withId(id.slice(5)).length)
      addNative(id.slice(5));
  for (const id of native.repeated()) addNative(id);
  const ordered = [...definitions]
    .filter(([, members]) => members.length > 1)
    .sort(([, a], [, b]) => before(a[0]!.at, b[0]!.at));
  const catalogues = cataloguePaths(build);
  for (const [id, members] of ordered) {
    const bucket = members.map((m) => m.entity);
    separateBucket(build, catalogues, id, bucket);
    for (const entity of bucket) {
      const at = natives.get(entity);
      if (at)
        renamed.set(at, { id: entity.id, conflictOf: entity.conflictOf! });
    }
  }
}
/** Each definition of an identity defined more than once, under a distinct
 * ID, with a warning (or noted as one catalogue's revisions). */
function separateBucket(
  build: ArchitectureBuild,
  catalogues: ReadonlySet<string>,
  id: string,
  bucket: readonly ArchitectureEntity[],
): void {
  if (bucket.length < 2) return;
  for (const entity of bucket) {
    entity.conflictOf = id;
    entity.id =
      id + "@" + hash(JSON.stringify([entity.document, entity.pointer]));
  }
  if (
    onePerDocument(bucket) &&
    bucket.every((entity) => catalogues.has(entity.document))
  )
    build.sharedAcrossDocuments.add(id);
  else
    build.warnings.push(
      `Conflicting identity ${id}: all ${bucket.length} definitions remain visible. References to this identity are unresolved until the conflict is resolved.`,
    );
}
/** Catalogue revisions may keep their stable IDs: one definition per
 * catalogue is a revision, not a conflict (planning records stay strict). */
const cataloguePaths = (build: ArchitectureBuild) =>
  new Set(build.catalogues.map((c) => c.path));
/** Foreign links resolve to one unconflicted definition of the kind the link
 * needs (a route's callee, a command's `invokes` and an evaluator: a
 * function), or of any kind when it names none (a review's targets: two
 * definitions of the name, whatever their kinds, are ambiguous); with none,
 * unresolved. No link resolves to its owner. */
function resolveForeignLinks(
  build: ArchitectureBuild,
  /** Records named `key` that the build does not hold (native-records.ts). */
  heldElsewhere: (key: string) => ArchitectureEntity[] = () => [],
): void {
  // Every entity by its key, made at the first link that asks for any kind:
  // a design of planning records alone has none to resolve.
  let byKey: Map<string, ArchitectureEntity[]> | undefined;
  const named = (key: string) => {
    if (!byKey) {
      byKey = new Map();
      for (const entity of build.entities) {
        const group = byKey.get(entity.key) ?? [];
        group.push(entity);
        byKey.set(entity.key, group);
      }
    }
    return byKey.get(key) ?? [];
  };
  for (const link of build.foreignLinks) {
    const candidates = (
      link.needs === "function"
        ? build.functions.get(link.target)
        : link.needs === "type"
          ? build.typeNames.get(link.target)
          : // Any kind: every definition of the name, so a function and
            // a same-named profile are an ambiguity, not the function.
            [
              ...(build.functions.get(link.target) ?? []),
              ...named(link.target),
              ...heldElsewhere(link.target),
            ]
    )?.filter((entity) => entity !== link.owner);
    const target = chooseDefinition(
      build,
      candidates?.length ? candidates : undefined,
      link.owner.document,
      link.target,
    );
    build.edges.push({
      from: link.owner.id,
      to: target?.id ?? "unresolved:" + link.target,
      targetName: link.target,
      kind: link.kind,
      order: 0,
      document: link.owner.document,
      pointer: link.owner.pointer,
      binding: "not-applicable",
      unresolved: !target,
    });
  }
}
export function architectureDetail(
  doc: ArchitectureDocument,
  pointer: readonly (string | number)[],
): unknown {
  if (!doc.path.toLowerCase().endsWith(".json")) {
    if (pointer.length === 0) return doc.text;
    if (
      pointer[0] === "lines" &&
      typeof pointer[1] === "number" &&
      typeof pointer[2] === "number"
    )
      return doc.text.split("\n").slice(pointer[1], pointer[2]).join("\n");
    throw Error("Invalid document section pointer");
  }
  let value: unknown = parseArchitectureJson(doc.text).value;
  for (const part of pointer) {
    if (Array.isArray(value) && typeof part === "number") value = value[part];
    else if (record(value) && Object.hasOwn(value, part)) value = value[part];
    else throw Error("Architecture source pointer is invalid");
  }
  return value;
}
export function affectedEntities(
  source: ArchitectureIndex | ArchitectureView,
  id: string,
): string[] {
  const view = asView(source);
  const seen = new Set<string>([id]),
    queue = [id];
  // Consume only the IDs already queued. Newly discovered records follow
  // them in the same breadth-first order, even across a batch boundary.
  for (let i = 0; i < queue.length; ) {
    const batch = queue.slice(i, i + 256);
    i += batch.length;
    for (const { from } of view.edgesIntoMany(batch))
      if (!seen.has(from)) {
        seen.add(from);
        queue.push(from);
      }
  }
  return queue.slice(1);
}
export function compareArchitecture(
  currentSource: ArchitectureIndex | ArchitectureView,
  previousSource: ArchitectureIndex | ArchitectureView,
) {
  const current = asView(currentSource),
    previous = asView(previousSource),
    oldDocuments = new Map(previous.documents.map((d) => [d.path, d.hash])),
    currentDocuments = new Set(current.documents.map((d) => d.path));
  const changed: string[] = [],
    added: string[] = [],
    removed: string[] = [],
    renamed: { id: string; before: string; after: string }[] = [];
  // A chunk of records at a time, each looked up in the other revision
  // together.
  // Each record's content listing: a comparison reads its ID, kind, key
  // and content hash, none of its other hashes or its search text.
  for (const chunk of chunks(current.contentListing())) {
    const before = previous.contentWithIdMany(chunk.map((e) => e.id));
    for (const e of chunk) {
      // The last of an ID listed more than once, as a map of the index keeps.
      const was = before.get(e.id)!.at(-1);
      if (e.kind !== "document") {
        if (!was) added.push(e.id);
        else if (was.contentHash !== e.contentHash) changed.push(e.id);
      }
      if (was && was.key !== e.key)
        renamed.push({ id: e.id, before: was.key, after: e.key });
    }
  }
  for (const chunk of chunks(previous.listing())) {
    const kept = current.present(chunk.map((e) => e.id));
    for (const e of chunk)
      if (e.kind !== "document" && !kept.has(e.id)) removed.push(e.id);
  }
  return {
    changed,
    added,
    removed,
    renamed,
    removedDocuments: previous.documents
      .filter((d) => !currentDocuments.has(d.path))
      .map((d) => d.path),
    changedDocuments: current.documents
      .filter((d) => oldDocuments.get(d.path) !== d.hash)
      .map((d) => d.path),
  };
}

export function architectureImpact(
  source: ArchitectureIndex | ArchitectureView,
  id: string,
) {
  return recordImpact(asView(source), id).impact;
}

/** The record reader needs both the breadth-first order and the groups.
 * Walk the graph once, checking only planning IDs against the revision. */
export function recordImpact(view: ArchitectureView, id: string) {
  const dependents = affectedEntities(view, id);
  const direct = new Set(view.edgesInto(id).map((e) => e.from));
  const planning: string[] = [];
  for (const ids of chunks(dependents, (key) => key.startsWith("plan:"))) {
    const present = view.present(ids);
    for (const key of ids) if (present.has(key)) planning.push(key);
  }
  const planningSet = new Set(planning);
  return {
    dependents,
    impact: {
      direct: dependents.filter(
        (key) => direct.has(key) && !planningSet.has(key),
      ),
      transitive: dependents.filter(
        (key) => !direct.has(key) && !planningSet.has(key),
      ),
      planning,
    },
  };
}
