// SPDX-License-Identifier: MIT
import { documentSetHash } from "./manifest.js";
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
import { textHash, type IndexCache } from "./index-cache.js";
import { indexCallEdges, indexForeignEntities } from "./model-catalogue.js";
import { indexTypeReferences } from "./model-type-references.js";
import { asView, type ArchitectureView } from "./view.js";
export * from "./schema.js";
/** Preserves every original document. The index is navigation, not semantic verification. */
export function indexArchitecture(
  input: ArchitectureDocument[],
  limits: { maxVisits?: number } = {},
  /** Per-document results kept from earlier indexing (`index-cache.ts`). */
  cache?: IndexCache,
): ArchitectureIndex {
  const docs = z
      .array(documentSchema)
      .min(1)
      .max(maxStoredDocuments)
      .refine(
        documentCountsWithinLimits,
        "A snapshot supports 4,096 architecture documents and 10,000 observed-code parts.",
      )
      .parse(input),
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
    if (Buffer.byteLength(d.text) > architectureLimits.documentBytes)
      throw Error(d.path + " exceeds the 16 MiB document limit");
    return {
      path: d.path,
      hash: textHash(cache, d.text),
      bytes: Buffer.byteLength(d.text),
    };
  });
  const total = documents.reduce((n, d) => n + d.bytes, 0);
  if (total > architectureLimits.snapshotBytes)
    throw Error("Architecture import exceeds 64 MiB");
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
  for (const d of docs) {
    indexVisits += addDocument(
      build,
      d,
      headingIndex.headings.get(d.path) ?? [],
      maxVisits,
      cache,
    );
    if (indexVisits > maxVisits) throw visitBudgetError(maxVisits);
  }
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
  separateConflicts(build);
  findRevisionFamilies(build);
  const ids = new Set(entities.map((e) => e.id));
  resolveForeignLinks(build);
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
  for (const edge of edges) edge.unresolved = !ids.has(edge.to);
  warnings.push(
    "Retained architecture records are claims; importing them does not prove the claims or that code implements them.",
  );
  const id = documentSetHash(documents);
  return {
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
}
/** Keep every definition of a duplicated identity visible under a distinct id. */
function separateConflicts(build: ArchitectureBuild): void {
  // Catalogue revisions may keep their stable IDs: one definition per
  // catalogue is a revision, not a conflict (planning records stay strict).
  const catalogues = new Set(build.catalogues.map((c) => c.path));
  for (const [id, bucket] of build.buckets) {
    if (bucket.length < 2) continue;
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
}
/** Foreign links resolve to one unconflicted definition of the kind the link
 * needs (a route's callee, a command's `invokes` and an evaluator: a
 * function), or of any kind when it names none (a review's targets: two
 * definitions of the name, whatever their kinds, are ambiguous); with none,
 * unresolved. No link resolves to its owner. */
function resolveForeignLinks(build: ArchitectureBuild): void {
  const namedEntities = new Map<string, ArchitectureEntity[]>();
  for (const entity of build.entities) {
    const group = namedEntities.get(entity.key) ?? [];
    group.push(entity);
    namedEntities.set(entity.key, group);
  }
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
              ...(namedEntities.get(link.target) ?? []),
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
  pointer: (string | number)[],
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
  for (let i = 0; i < queue.length; i++)
    for (const { from } of view.edgesInto(queue[i]!))
      if (!seen.has(from)) {
        seen.add(from);
        queue.push(from);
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
  for (const e of current.entities()) {
    // The last of an ID listed more than once, as a map of the index keeps.
    const was = previous.withId(e.id).at(-1);
    if (e.kind !== "document") {
      if (!was) added.push(e.id);
      else if (was.contentHash !== e.contentHash) changed.push(e.id);
    }
    if (was && was.key !== e.key)
      renamed.push({ id: e.id, before: was.key, after: e.key });
  }
  for (const e of previous.entities())
    if (e.kind !== "document" && !current.entity(e.id)) removed.push(e.id);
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
  const view = asView(source);
  const affected = affectedEntities(view, id);
  const direct = new Set(
    view
      .edgesInto(id)
      .filter((e) => e.from !== id)
      .map((e) => e.from),
  );
  const planning = affected.filter((key) =>
    view.entity(key)?.id.startsWith("plan:"),
  );
  const planningSet = new Set(planning);
  return {
    direct: affected.filter((key) => direct.has(key) && !planningSet.has(key)),
    transitive: affected.filter(
      (key) => !direct.has(key) && !planningSet.has(key),
    ),
    planning,
  };
}
