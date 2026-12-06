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

export function useRecordsPage(
  revision: string | undefined,
  active: boolean,
  filters: RecordFilters,
  /** Rows wanted: more than are read asks for the next pages. */
  wanted: number,
  /** Bumped when the planning store changes, so code statuses are read again. */
  changes: number,
) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const path = (offset: number) => {
    const p = new URLSearchParams({
      offset: String(offset),
      limit: String(PAGE),
    });
    if (revision) p.set("revision", revision);
    if (filters.owner) p.set("owner", filters.owner);
    if (filters.kind) p.set("kind", filters.kind);
    if (filters.state) p.set("state", filters.state);
    if (filters.conflicts) p.set("conflicts", "1");
    if (filters.query) p.set("query", filters.query);
    return "architecture/records-page?" + p.toString();
  };
  const first = path(0);
  useEffect(() => {
    if (!active || !revision) return;
    const request = new AbortController();
    setPage(null);
    api(first, undefined, request.signal)
      .then((raw) => {
        setPage(raw as Page);
        setError("");
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
  }, [first, active, revision, changes]);
  const next = page?.nextOffset ?? null;
  const loaded = page?.items.length ?? 0;
  useEffect(() => {
    if (!page || next === null || loaded >= wanted) return;
    const request = new AbortController();
    api(path(next), undefined, request.signal)
      .then((raw) => {
        const more = raw as Page;
        setPage((old) =>
          old && old.items.length === next
            ? { ...more, items: [...old.items, ...more.items] }
            : old,
        );
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
    // `path` follows the filters, which reset `page` when they change.
  }, [page, next, loaded, wanted]);
  return { page, error };
}
