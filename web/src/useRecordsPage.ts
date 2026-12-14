// SPDX-License-Identifier: MIT
/** The record browser's rows, owners and statuses, a page at a time from
 * Studio (`/api/architecture/records-page`): filters and search run there,
 * so the page never holds every record. A filter change reads the first
 * page; asking for more rows reads the next pages. */
import { useEffect, useState } from "react";
import { api } from "./api";
import type { RecordsPage } from "../../src/studio/service-architecture-records";
import { useChanged } from "./useChanged";

export interface RecordFilters {
  owner: string;
  kind: string;
  state: string;
  conflicts: boolean;
  query: string;
}

const PAGE = 100;

interface Listing {
  page: Omit<RecordsPage, "owners"> | null;
  owners: RecordsPage["owners"];
  error: string;
}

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
  const [listing, setListing] = useState<Listing>({
    page: null,
    owners: [],
    error: "",
  });
  const { page, owners, error } = listing;
  // Owner totals cover the entire revision. Keep the picker and its focus
  // stable while a different filter or a later page is in flight.
  const revisionChanged = useChanged([revision, active, changes]);
  // Enter can arrive before the first page. Never carry it over to a
  // different search, revision or retry.
  const [submitted, setSubmitted] = useState(false);
  const { owner, kind, state, conflicts, query } = filters;
  const filtersChanged = useChanged([owner, kind, state, conflicts, query]);
  if (revisionChanged || filtersChanged) {
    setSubmitted(false);
    setListing({
      page: null,
      owners: revisionChanged ? [] : owners,
      error: "",
    });
  }

  // Stop at the failed page until retry. A new search starts with no rows.
  const offset = page ? page.nextOffset : 0;
  const path =
    active && revision && !error && offset !== null && offset < wanted
      ? pagePath(revision, filters, offset)
      : null;
  useEffect(() => {
    if (!path) return;
    const request = new AbortController();
    api(path, undefined, request.signal)
      .then((raw) => {
        if (request.signal.aborted) return;
        const next = raw as RecordsPage | null;
        if (!next) throw Error("Choose an available saved revision.");
        if (next.revision !== revision || next.offset !== offset)
          throw Error("The records do not match this page.");
        const { owners: totals, ...rows } = next;
        // A response can arrive after a new revision renders but before
        // effect cleanup aborts it. Only extend the listing we read for.
        setListing((current) => {
          if (current !== listing) return current;
          return {
            owners: current.owners.length
              ? current.owners
              : totals.toSorted(([a], [b]) => a.localeCompare(b)),
            page: current.page
              ? { ...rows, items: [...current.page.items, ...rows.items] }
              : rows,
            error: "",
          };
        });
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        const message =
          reason instanceof Error ? reason.message : String(reason);
        setListing((current) =>
          current === listing
            ? { ...current, error: message || "The request failed." }
            : current,
        );
      });
    return () => request.abort();
  }, [path, revision, offset, listing]);
  return {
    page,
    owners,
    error,
    pending: !!path,
    retry: () => {
      setSubmitted(false);
      setListing({ ...listing, error: "" });
    },
    submitted,
    setSubmitted,
  };
}
