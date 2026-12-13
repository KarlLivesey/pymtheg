// SPDX-License-Identifier: MIT
/** One revision's records (its view, view.ts) for Studio's paged reads (the
 * record browser, record pickers, entity lookups and the overview summary),
 * kept per Studio: a revision never changes, so the last one read is never
 * stale and a page reads no store until another revision is asked. Callers
 * only read it. */
import type {
  ArchitectureEntity,
  FrozenIndex,
  OverviewSummary,
  PlanItem,
} from "../architecture/schema.js";
import { readFresh } from "../architecture/plan-rows.js";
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
  source: FrozenIndex | ArchitectureView,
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
  return { revision: read.view.id, ...read.view.recordsById(new Set(ids)) };
}

/** A plan record's key and name are both its title. Narrow the current
 * plan to a single candidate using those indexes. A saved revision,
 * multiple matches or a conflict needs the revision's own listing. */
function* targetCandidates(
  store: ArchitectureStore,
  view: ArchitectureView,
  value: string,
) {
  if (view.nativeRows && view.residentEntities) {
    const rows = readFresh(store.db, (fresh) => {
      if (!fresh || storeActiveRevisionId(store) !== view.id) return;
      return store.db
        .prepare(
          "SELECT body FROM plan_records WHERE id = ? OR title = ? LIMIT 2",
        )
        .all(value, value);
    });
    if (rows && rows.length < 2) {
      // Read the ID from JSON, which keeps characters a SQL column can lose.
      const item = rows[0] && (JSON.parse(String(rows[0].body)) as PlanItem);
      const candidate = item && view.entity("plan:" + item.id);
      if (!item || (candidate && !candidate.conflictOf)) {
        if (candidate) yield candidate;
        // The rows cover imported plans too. Other records, such as a
        // heading sharing a planning ID, can still make the name ambiguous.
        for (const e of view.residentEntities()) if (!e.planning) yield e;
        return;
      }
    }
  }
  yield* view.listing();
}

/** A typed link target resolved as the planning form resolves it: an exact
 * ID, or the one record with that short planning ID, key or name. */
export async function resolveTarget(
  access: ArchitectureAccess,
  revision: string,
  target: string,
) {
  const read = await revisionView(access, revision);
  if (!read) throw new StudioError(404, "No architecture is available");
  // Picking a suggestion supplies its full ID. Resolve it directly, even
  // when the record is at the end of a large plan.
  const value = target.trim();
  const exact = read.view.entity(value);
  if (exact?.id === value) return { ok: true as const, id: value };
  return resolveArchitectureTarget(
    targetCandidates(read.store, read.view, value),
    value,
  );
}
