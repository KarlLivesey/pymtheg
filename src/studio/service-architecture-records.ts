// SPDX-License-Identifier: MIT
/** Studio's record browser, a page at a time: the records of one revision
 * that match the browser's filters, with the owner and status choices, read
 * one record at a time so the browser never needs every record. Planning
 * records come from the store's rows (`planningRecordsFor`). */
import {
  entitiesInIndexOrder,
  planningRecordsFor,
} from "../architecture/plan-entities.js";
import type { ArchitectureEntity } from "../architecture/schema.js";
import type { ArchitectureView } from "../architecture/view.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";
import { revisionView } from "./service-revision-index.js";

export interface RecordFilters {
  owner?: string | undefined;
  /** One kind; without it every kind but documents. */
  kind?: string | undefined;
  /** A shown status. */
  state?: string | undefined;
  /** Only records with a conflicting identity. */
  conflicts?: boolean;
  query?: string | undefined;
  offset: number;
  limit: number;
}

export interface RecordRow {
  id: string;
  key: string;
  name: string;
  kind: string;
  owner: string;
  status: string;
  summary: string;
  conflictOf?: string;
}

export interface RecordsPage {
  revision: string;
  total: number;
  offset: number;
  items: RecordRow[];
  nextOffset: number | null;
  /** Every owner with its record count, in index order. */
  owners: [string, number][];
  /** Every shown status, in index order. */
  statuses: string[];
}

/** One page of a revision's records (`entities`, in index order; owner
 * groups left out) matching `filters`; `shown` gives a record's status as
 * shown. */
export function recordsPage(
  revision: string,
  entities: Iterable<ArchitectureEntity>,
  shown: (e: ArchitectureEntity) => string,
  filters: RecordFilters,
): RecordsPage {
  const { offset, limit } = filters;
  const query = (filters.query ?? "").toLowerCase();
  const owners = new Map<string, number>();
  const statuses = new Set<string>();
  const items: RecordRow[] = [];
  let total = 0;
  for (const e of entities) {
    if (e.kind === "owner") continue;
    owners.set(e.owner, (owners.get(e.owner) ?? 0) + 1);
    const status = shown(e);
    statuses.add(status);
    if (
      (!filters.owner || e.owner === filters.owner) &&
      (filters.kind ? e.kind === filters.kind : e.kind !== "document") &&
      (!filters.state || status === filters.state) &&
      (!filters.conflicts || !!e.conflictOf) &&
      `${e.name} ${e.key} ${e.summary} ${status} ${e.searchText ?? ""}`
        .toLowerCase()
        .includes(query)
    ) {
      if (total >= offset && total < offset + limit)
        items.push({
          id: e.id,
          key: e.key,
          name: e.name,
          kind: e.kind,
          owner: e.owner,
          status,
          summary: e.summary,
          ...(e.conflictOf ? { conflictOf: e.conflictOf } : {}),
        });
      total++;
    }
  }
  return {
    revision,
    total,
    offset,
    items,
    nextOffset: offset + limit < total ? offset + limit : null,
    owners: [...owners],
    statuses: [...statuses],
  };
}

/** One page of a revision's records (the active one by default), with
 * code items' shown status from `codeStatuses` (keyed by plan item ID). */
export async function architectureRecordsPage(
  architecture: ArchitectureAccess,
  revision: string | undefined,
  codeStatuses: Record<string, string>,
  filters: RecordFilters,
): Promise<RecordsPage | null> {
  const read = await revisionView(architecture, revision);
  if (!read) return null;
  const view = read.view;
  const shown = (e: ArchitectureEntity) =>
    (e.id.startsWith("plan:") ? codeStatuses[e.id.slice(5)] : undefined) ??
    e.status;
  return recordsPage(
    view.id,
    await orderedRecords(architecture, view),
    shown,
    filters,
  );
}

/** A revision's records in index order, its planning records read from the
 * rows (`planningRecordsFor`): kept per Studio for the last revision read,
 * since a revision never changes, so a page or a search reads no store. */
const ordered = new WeakMap<
  ArchitectureAccess,
  { revision: string; entities: ArchitectureEntity[] }
>();
async function orderedRecords(
  architecture: ArchitectureAccess,
  view: ArchitectureView,
) {
  const kept = ordered.get(architecture);
  if (kept?.revision === view.id) return kept.entities;
  // The view's own planning records when it holds them; else the rows,
  // read straight after the await (a changed snapshot reopens the reader).
  let holds = false;
  for (const e of view.entities())
    if (e.planning) {
      holds = true;
      break;
    }
  const records = holds
    ? planningRecordsFor(null, view)
    : planningRecordsFor(await architectureAccess.open(architecture), view);
  const entities = [...entitiesInIndexOrder(view, records)];
  ordered.set(architecture, { revision: view.id, entities });
  return entities;
}
