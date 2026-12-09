// SPDX-License-Identifier: MIT
/** The record browser's rows, owners and statuses, a page at a time from
 * Studio (`/api/architecture/records-page`): filters and search run there,
 * so the page never holds every record. A filter change reads the first
 * page; asking for more rows reads the next pages. */
import { useEffect, useState } from "react";
import { api } from "./api";

export interface RecordRow {
  id: string;
  key: string;
  name: string;
  kind: string;
  owner: string;
  /** The status as shown (a code item's from its code links). */
  status: string;
  summary: string;
  /** The document that defines it (`proseSummary`). */
  document: string;
  conflictOf?: string;
}
interface Page {
  revision: string;
  total: number;
  offset: number;
  items: RecordRow[];
  nextOffset: number | null;
  owners: [string, number][];
  statuses: string[];
}
export interface RecordFilters {
  owner: string;
  kind: string;
  state: string;
  conflicts: boolean;
  query: string;
}

const PAGE = 100;

function pagePath(
  revision: string,
  filters: RecordFilters,
  offset: number,
): string {
  const p = new URLSearchParams({
    revision,
    offset: String(offset),
    limit: String(PAGE),
  });
  if (filters.owner) p.set("owner", filters.owner);
  if (filters.kind) p.set("kind", filters.kind);
  if (filters.state) p.set("state", filters.state);
  if (filters.conflicts) p.set("conflicts", "1");
  if (filters.query) p.set("query", filters.query);
  return "architecture/records-page?" + p.toString();
}

export function useRecordsPage(
  revision: string | undefined,
  active: boolean,
  filters: RecordFilters,
  /** Rows wanted: more than are read asks for the next pages. */
  wanted: number,
  /** Bumped when the planning store changes, so code statuses are read again. */
  changes: number,
) {
  // The rows read for one filter set (`key`), with the planning change count.
  const [read, setRead] = useState<{ key: string; page: Page } | null>(null);
  const key = revision ? pagePath(revision, filters, 0) + "#" + changes : "";
  const page = read?.key === key ? read.page : null;
  useEffect(() => {
    if (!active || !key) return;
    const request = new AbortController();
    api(key.slice(0, key.lastIndexOf("#")), undefined, request.signal)
      .then((raw) => setRead({ key, page: raw as Page }))
      .catch(() => {
        // An aborted or failed read leaves the list waiting for the next one.
      });
    return () => request.abort();
  }, [key, active]);
  const more =
    revision && page && page.nextOffset !== null && page.items.length < wanted
      ? pagePath(revision, filters, page.nextOffset)
      : null;
  useEffect(() => {
    if (!more) return;
    const request = new AbortController();
    api(more, undefined, request.signal)
      .then((raw) => {
        const next = raw as Page;
        setRead((old) =>
          old?.key === key && old.page.items.length === next.offset
            ? {
                key,
                page: { ...next, items: [...old.page.items, ...next.items] },
              }
            : old,
        );
      })
      .catch(() => {
        // As above.
      });
    return () => request.abort();
  }, [more, key]);
  return { page };
}
