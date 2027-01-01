// SPDX-License-Identifier: MIT
/** Studio's record browser, a page at a time: the records of one revision
 * that match the browser's filters, with the owner and status choices, read
 * one record at a time so the browser never needs every record. Planning
 * records come from the store's rows (`planningRecordsFor`). */
import {
  planningRecordsFor,
  recordsInIndexOrder,
  type RecordBrief,
} from "../architecture/plan-entities.js";
import type { SearchListing } from "../architecture/plan-entity.js";
import {
  askedStatus,
  recordMatches,
  type RecordsAsk,
  type RowsBlock,
} from "../architecture/plan-search-rows.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import * as architectureAccess from "../architecture/access.js";
import { revisionView } from "./service-revision-index.js";

export interface RecordFilters {
  owner?: string | undefined;
  /** One kind; without it every kind but documents. */
  kind?: string | undefined;
  /** A shown status. */
  state?: string | undefined;
  /** Only these shown statuses. */
  states?: readonly string[] | undefined;
  /** Only records of a plan. */
  ofPlan?: boolean | undefined;
  /** Only the records in this group of a version. */
  group?: RecordsAsk["group"] | undefined;
  told?: RecordsAsk["told"] | undefined;
  /** Every record's shown state, where a table keeps them. */
  kept?: RecordsAsk["kept"] | undefined;
  /** Without a kind: also the sections of documents (the default). */
  sections?: boolean | undefined;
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
  /** The query uniquely identifies this planning record. */
  exact?: true;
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
 * groups left out) matching `filters`, each shown with its status
 * (`shownStatus`). A planning document may come as one answer for all its
 * records (`RowsBlock`), counted and paged as its records would be;
 * `describe` gives the names and summary of the page's records read as
 * briefs. */
export function recordsPage(
  revision: string,
  entities: Iterable<ListedRecord | RowsBlock>,
  ask: RecordsAsk,
  page: { offset: number; limit: number },
  describe: (
    ids: readonly string[],
  ) => ReadonlyMap<
    string,
    Pick<SearchListing, "name" | "key" | "summary"> | undefined
  > = () => new Map(),
): RecordsPage {
  const { offset, limit } = page;
  const owners = new Map<string, number>();
  const statuses = new Set<string>();
  const shown: { e: ListedRecord; status: string }[] = [];
  // Move the exact match before paging. Its original position still
  // contributes to the owner and status tallies, but not to matches.
  let total = ask.first ? 1 : 0;
  if (ask.first && offset === 0 && limit > 0)
    shown.push({
      e: ask.first,
      status: askedStatus(ask.first, ask),
    });
  for (const e of entities) {
    if ("tally" in e) {
      const tally = e.tally();
      for (const [owner, n] of tally.owners)
        owners.set(owner, (owners.get(owner) ?? 0) + n);
      for (const status of tally.statuses) statuses.add(status);
      // The block's matches the page reaches, read alone.
      const from = Math.max(offset - total, 0),
        to = Math.min(offset + limit - total, tally.matched);
      if (from < to)
        for (const listed of e.page(from, to - from))
          shown.push({
            e: listed,
            status: askedStatus(listed, ask),
          });
      total += tally.matched;
      continue;
    }
    if (e.kind === "owner") continue;
    if (
      ask.sections === false &&
      ask.kind !== e.kind &&
      (e.kind === "heading" || e.kind === "document")
    )
      continue;
    owners.set(e.owner, (owners.get(e.owner) ?? 0) + 1);
    const status = askedStatus(e, ask);
    statuses.add(status);
    if (recordMatches(e, status, ask)) {
      if (total >= offset && total < offset + limit) shown.push({ e, status });
      total++;
    }
  }
  // The page's records read as briefs, described together.
  const described = describe(
    shown.filter(({ e }) => e.name === undefined).map(({ e }) => e.id),
  );
  const items = shown.map(({ e, status }): RecordRow => {
    const named = e.name === undefined ? described.get(e.id) : e;
    return {
      id: e.id,
      ...(e === ask.first ? { exact: true } : {}),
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
  // Read straight after the await (a changed snapshot reopens the reader):
  // its planning records from the rows, a document at a time and each in
  // SQL where its rows can answer (`recordsInIndexOrder`), so a page holds
  // one document's records at most.
  const store = await architectureAccess.open(architecture);
  const records = planningRecordsFor(store, view);
  const ask: RecordsAsk = {
    owner: filters.owner,
    kind: filters.kind,
    state: filters.state,
    states: filters.states,
    ofPlan: filters.ofPlan,
    ...(filters.group ? { group: filters.group } : {}),
    told: filters.told,
    kept: filters.kept,
    sections: filters.sections,
    conflicts: filters.conflicts,
    query: (filters.query ?? "").toLowerCase(),
    codeStatuses,
  };
  if (filters.query) {
    // IDs are case-sensitive. Ordinary text matching remains case-insensitive.
    const id = filters.query.replace(/^plan:/, "");
    const exact = records.get("plan:" + id);
    if (
      exact &&
      !exact.conflictOf &&
      exact.kind !== "owner" &&
      recordMatches(exact, askedStatus(exact, ask), {
        ...ask,
        query: "",
      })
    )
      ask.first = exact;
  }
  return recordsPage(
    view.id,
    recordsInIndexOrder(view, records, ask),
    ask,
    filters,
    (ids) => records.getMany(ids),
  );
}
