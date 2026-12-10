// SPDX-License-Identifier: MIT
/** One revision's records (its view, view.ts) for Studio's paged reads (the
 * record browser, record pickers, entity lookups and the overview summary),
 * kept per Studio: a revision never changes, so the last one read is never
 * stale and a page reads no store until another revision is asked. Callers
 * only read it. */
import type {
  ArchitectureEntity,
  ArchitectureIndex,
  OverviewSummary,
} from "../architecture/schema.js";
import { resolveArchitectureTarget } from "../architecture/planning.js";
import {
  readStoreIndexKeptAsync,
  readStoreRevisionView,
  readStoreRowsView,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import { asView, type ArchitectureView } from "../architecture/view.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

/** The last view read, with the store it reads from: a view reading rows
 * holds that store's statements, so a reopened store reads again. */
const kept = new WeakMap<
  ArchitectureAccess,
  { store: ArchitectureStore; revision: string; view: ArchitectureView }
>();

/** The view of `revision` (the active one when empty), or null when the
 * project has no architecture; a missing revision is a 404. */
export async function revisionView(
  access: ArchitectureAccess,
  revision?: string,
) {
  const read = await keptView(access, revision);
  if (!read) return null;
  if (!read.view) {
    if (revision) throw new StudioError(404, "Architecture revision not found");
    return null;
  }
  return { store: read.store, view: read.view };
}

/** `revisionView` with a missing revision's view null; null when the
 * project has no architecture. */
export async function keptView(access: ArchitectureAccess, revision?: string) {
  const store = await architectureAccess.open(access);
  if (!store) return null;
  const id = revision || storeActiveRevisionId(store) || "";
  const known = kept.get(access);
  if (known && known.store === store && known.revision === id)
    return { store, view: known.view };
  // The active revision's native records from the rows while they are
  // current (no read holds them all); any other revision as a side made
  // from its stored documents (`readStoreRevisionView`), nothing indexed
  // whole.
  const view = id
    ? await readStoreRevisionView(store, id)
    : await readStoreRowsView(store);
  if (view) kept.set(access, { store, revision: view.id, view });
  return { store, view };
}

/** The whole index of `revision`, for an answer that sends it whole; null
 * as `revisionView`. */
export async function revisionIndex(
  access: ArchitectureAccess,
  revision?: string,
) {
  const store = await architectureAccess.open(access);
  if (!store) return null;
  const index = await readStoreIndexKeptAsync(store, revision || undefined);
  if (!index) {
    if (revision) throw new StudioError(404, "Architecture revision not found");
    return null;
  }
  return { store, index };
}

/** What the overview shows without the records themselves: counts, the
 * documents that hold planning records, and the first imported sections. */
export function overviewSummary(
  source: ArchitectureIndex | ArchitectureView,
): OverviewSummary {
  const view = asView(source);
  const kinds: Record<string, number> = {};
  const planningKinds: Record<string, number> = {};
  const planningDocuments = new Set<string>();
  const conflicts = new Set<string>();
  const first: Pick<ArchitectureEntity, "id" | "name" | "key">[] = [];
  const documentRecords: string[] = [];
  let headings = 0,
    entityCount = 0;
  // Each record's listing: the counts read nothing a record's hashes or
  // search text hold, so a native record's are not made; a view that can
  // counts each native document's records by kind instead.
  for (const e of view.counted?.() ?? view.listing()) {
    if ("kinds" in e) {
      if (e.kinds.length) planningDocuments.add(e.document);
      for (const { kind, count } of e.kinds) {
        entityCount += count;
        if (kind !== "owner") kinds[kind] = (kinds[kind] ?? 0) + count;
        planningKinds[kind] = (planningKinds[kind] ?? 0) + count;
      }
      for (const conflict of e.conflicts) conflicts.add(conflict);
      continue;
    }
    entityCount++;
    if (e.planning) planningDocuments.add(e.document);
    if (e.conflictOf) conflicts.add(e.conflictOf);
    if (e.kind !== "owner") kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
    if (e.id.startsWith("plan:"))
      planningKinds[e.kind] = (planningKinds[e.kind] ?? 0) + 1;
    if (e.kind === "heading") {
      if (first.length < 4) first.push({ id: e.id, name: e.name, key: e.key });
      headings++;
    }
    if (e.kind === "document") documentRecords.push(e.document);
  }
  // One pass over the records (a view may read them from the store).
  const designDocumentCount = documentRecords.filter(
    (document) => !planningDocuments.has(document),
  ).length;
  let partialBindings = 0;
  // A native record's edges carry no binding: a view that can leaves them.
  for (const e of view.residentEdges?.() ?? view.edges())
    if (e.binding === "missing" || e.binding === "partial") partialBindings++;
  return {
    kinds,
    planningKinds,
    planningDocuments: [...planningDocuments],
    designDocumentCount,
    conflictCount: conflicts.size,
    partialBindings,
    headings: { total: headings, first },
    entityCount,
  };
}

/** The records named by `ids` (up to 200), the records that claim their
 * identities, and the relationships out of them. */
export async function entitiesById(
  access: ArchitectureAccess,
  revision: string,
  ids: readonly string[],
) {
  if (ids.length > 200)
    throw new StudioError(400, "Ask for at most 200 records at a time");
  const read = await revisionView(access, revision);
  if (!read) throw new StudioError(404, "No architecture is available");
  const wanted = new Set(ids);
  const entities: ArchitectureEntity[] = [],
    edges: ArchitectureIndex["edges"] = [];
  for (const e of read.view.entities())
    if (wanted.has(e.id) || (!!e.conflictOf && wanted.has(e.conflictOf)))
      entities.push(e);
  for (const e of read.view.edges()) if (wanted.has(e.from)) edges.push(e);
  return { revision: read.view.id, entities, edges };
}

/** A typed link target resolved as the planning form resolves it: an exact
 * ID, or the one record with that key or name. */
export async function resolveTarget(
  access: ArchitectureAccess,
  revision: string,
  target: string,
) {
  const read = await revisionView(access, revision);
  if (!read) throw new StudioError(404, "No architecture is available");
  return resolveArchitectureTarget(read.view.entities(), target);
}
