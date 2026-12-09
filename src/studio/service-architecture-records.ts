// SPDX-License-Identifier: MIT
/** Studio's record browser, a page at a time: the records of one revision
 * that match the browser's filters, with the owner and status choices, read
 * one record at a time so the browser never needs every record. Planning
 * records come from the store's rows (`planningRecordsFor`). */
import {
  briefInIndexOrder,
  searchListingInIndexOrder,
  planningRecordsFor,
  type RecordBrief,
} from "../architecture/plan-entities.js";
import type { SearchListing } from "../architecture/plan-entity.js";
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
  /** The document that defines it: a section of a Markdown document has
   * prose for its summary, any other record literal text. */
  document: string;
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

/** A record as the browser reads it: its brief, and its names, summary
 * and search text when it was listed whole (a query needs them). */
export type ListedRecord = RecordBrief &
  Partial<Pick<SearchListing, "name" | "key" | "summary" | "searchText">>;

/** One page of a revision's records (`entities`, in index order; owner
 * groups left out) matching `filters`; `shown` gives a record's status as
 * shown, and `describe` the names and summary of the page's records read
 * as briefs. */
export function recordsPage(
  revision: string,
  entities: Iterable<ListedRecord>,
  shown: (e: ListedRecord) => string,
  filters: RecordFilters,
  describe: (
    ids: readonly string[],
  ) => ReadonlyMap<
    string,
    Pick<SearchListing, "name" | "key" | "summary"> | undefined
  > = () => new Map(),
): RecordsPage {
  const { offset, limit } = filters;
  const query = (filters.query ?? "").toLowerCase();
  const owners = new Map<string, number>();
  const statuses = new Set<string>();
  const page: { e: ListedRecord; status: string }[] = [];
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
      // Every text holds the empty query: none is made for it.
      (!query ||
        `${e.name} ${e.key} ${e.summary} ${status} ${e.searchText ?? ""}`
          .toLowerCase()
          .includes(query))
    ) {
      if (total >= offset && total < offset + limit) page.push({ e, status });
      total++;
    }
  }
  // The page's records read as briefs, described together.
  const described = describe(
    page.filter(({ e }) => e.name === undefined).map(({ e }) => e.id),
  );
  const items = page.map(({ e, status }): RecordRow => {
    const named = e.name === undefined ? described.get(e.id) : e;
    return {
      id: e.id,
      key: named?.key ?? "",
      name: named?.name ?? "",
      kind: e.kind,
      owner: e.owner,
      status,
      summary: named?.summary ?? "",
      document: e.document,
      ...(e.conflictOf ? { conflictOf: e.conflictOf } : {}),
    };
  });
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
  const shown = (e: ListedRecord) =>
    (e.id.startsWith("plan:") ? codeStatuses[e.id.slice(5)] : undefined) ??
    e.status;
  // Read straight after the await (a changed snapshot reopens the reader):
  // its planning records from the rows a document at a time
  // (`planningRecordsFor`), so a page holds one document's records.
  const store = await architectureAccess.open(architecture);
  const records = planningRecordsFor(store, view);
  // A query reads each record's text; without one, each planning record is
  // its brief, and only the page's own are read whole.
  return recordsPage(
    view.id,
    filters.query
      ? searchListingInIndexOrder(view, records)
      : briefInIndexOrder(view, records),
    shown,
    filters,
    (ids) => records.getMany(ids),
  );
}
