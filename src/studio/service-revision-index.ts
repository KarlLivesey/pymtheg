// SPDX-License-Identifier: MIT
/** One revision's index for Studio's paged reads (the record browser, record
 * pickers, entity lookups and the overview summary), kept per Studio: a
 * revision never changes, so the last one read is never stale and a page
 * reads no store until another revision is asked. Callers only read it. */
import type {
  ArchitectureEntity,
  ArchitectureIndex,
  OverviewSummary,
} from "../architecture/schema.js";
import { resolveArchitectureTarget } from "../architecture/planning.js";
import {
  readStoreIndexAsync,
  storeActiveRevisionId,
} from "../architecture/store.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";

const kept = new WeakMap<
  ArchitectureAccess,
  { revision: string; index: ArchitectureIndex }
>();

/** Keeps an index another read already produced (the overview's), so the
 * pages that follow it read nothing again. */
export function rememberIndex(
  access: ArchitectureAccess,
  index: ArchitectureIndex,
) {
  kept.set(access, { revision: index.id, index });
}

/** The index of `revision` (the active one when empty), or null when the
 * project has no architecture; a missing revision is a 404. */
export async function revisionIndex(
  access: ArchitectureAccess,
  revision?: string,
) {
  const store = await architectureAccess.open(access);
  if (!store) return null;
  const id = revision || storeActiveRevisionId(store) || "";
  const known = kept.get(access);
  if (known && known.revision === id) return { store, index: known.index };
  const index = await readStoreIndexAsync(store, id || undefined);
  if (!index) {
    if (revision) throw new StudioError(404, "Architecture revision not found");
    return null;
  }
  kept.set(access, { revision: index.id, index });
  return { store, index };
}

/** What the overview shows without the records themselves: counts, the
 * documents that hold planning records, and the first imported sections. */
export function overviewSummary(index: ArchitectureIndex): OverviewSummary {
  const kinds: Record<string, number> = {};
  const planningKinds: Record<string, number> = {};
  const planningDocuments = new Set<string>();
  const conflicts = new Set<string>();
  const first: Pick<ArchitectureEntity, "id" | "name" | "key">[] = [];
  let headings = 0;
  for (const e of index.entities) {
    if (e.planning) planningDocuments.add(e.document);
    if (e.conflictOf) conflicts.add(e.conflictOf);
    if (e.kind !== "owner") kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
    if (e.id.startsWith("plan:"))
      planningKinds[e.kind] = (planningKinds[e.kind] ?? 0) + 1;
    if (e.kind === "heading") {
      if (first.length < 4) first.push({ id: e.id, name: e.name, key: e.key });
      headings++;
    }
  }
  let designDocumentCount = 0;
  for (const e of index.entities)
    if (e.kind === "document" && !planningDocuments.has(e.document))
      designDocumentCount++;
  return {
    kinds,
    planningKinds,
    planningDocuments: [...planningDocuments],
    designDocumentCount,
    conflictCount: conflicts.size,
    partialBindings: index.edges.filter(
      (e) => e.binding === "missing" || e.binding === "partial",
    ).length,
    headings: { total: headings, first },
    entityCount: index.entities.length,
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
  const read = await revisionIndex(access, revision);
  if (!read) throw new StudioError(404, "No architecture is available");
  const wanted = new Set(ids);
  return {
    revision: read.index.id,
    entities: read.index.entities.filter(
      (e) => wanted.has(e.id) || (!!e.conflictOf && wanted.has(e.conflictOf)),
    ),
    edges: read.index.edges.filter((e) => wanted.has(e.from)),
  };
}

/** A typed link target resolved as the planning form resolves it: an exact
 * ID, or the one record with that key or name. */
export async function resolveTarget(
  access: ArchitectureAccess,
  revision: string,
  target: string,
) {
  const read = await revisionIndex(access, revision);
  if (!read) throw new StudioError(404, "No architecture is available");
  return resolveArchitectureTarget(read.index.entities, target);
}
