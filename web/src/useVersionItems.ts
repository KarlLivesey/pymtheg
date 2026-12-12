// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { api } from "./api";

export interface VersionItem {
  item: string;
  title: string;
  kind: string;
  group: string;
  state: string;
  reason?: string;
  /** The stored entry as shown; sent back with a drop, carry or replan. */
  entry?: string;
  /** Linked already when planned, and that code has not changed since. */
  unchangedSincePlanned?: true;
  links: { id: string; state: string; identity: string; path: string }[];
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
  /** Not built yet: the parts (clauses) it still waits on. */
  missingParts?: { item: string; title: string; state: string }[];
  missingPartsTotal?: number;
  /** Only all its live parts build it. */
  requires?: "parts";
}

export interface VersionPage {
  id: string;
  status: "open" | "finished";
  entriesDigest: string;
  filterDigest?: string;
  itemsTotal: number;
  items: VersionItem[];
  nextOffset: number | null;
}

/** The same filter applies before paging, including the first read. */
export function versionItemsPath(
  version: string,
  toBuildOnly: boolean,
  offset = 0,
) {
  const query = new URLSearchParams();
  if (version) query.set("version", version);
  if (toBuildOnly) query.set("toBuildOnly", "true");
  if (offset) query.set("offset", String(offset));
  return "plan-versions" + (query.size ? "?" + query.toString() : "");
}

/** Extra records belong to one first page. A refresh, even of the same
 * version, replaces that page and cancels any outstanding request. */
export function useVersionItems(
  first: VersionPage | null,
  toBuildOnly: boolean,
  revision: string | undefined,
) {
  const [page, setPage] = useState<{
    first: VersionPage;
    items: VersionItem[];
    nextOffset: number | null;
    loading: boolean;
    changed?: boolean;
    error: string;
  }>();
  if (page && page.first !== first) setPage(undefined);
  useEffect(() => {
    if (!page?.loading || page.nextOffset === null) return;
    const request = new AbortController();
    api(
      versionItemsPath(page.first.id, toBuildOnly, page.nextOffset),
      undefined,
      request.signal,
    )
      .then((raw) => {
        if (request.signal.aborted) return;
        const result = raw as { revision: string; version: VersionPage | null };
        const { version } = result;
        if (version?.id !== page.first.id)
          throw new Error("The requested plan version is no longer available.");
        // A carry or disable can move the page boundary without changing
        // the record revision or even the number of matching records.
        if (
          result.revision !== revision ||
          version.status !== page.first.status ||
          version.entriesDigest !== page.first.entriesDigest ||
          version.filterDigest !== page.first.filterDigest ||
          version.itemsTotal !== page.first.itemsTotal
        ) {
          setPage({ ...page, loading: false, changed: true });
          return;
        }
        setPage({
          ...page,
          loading: false,
          items: [...page.items, ...version.items],
          nextOffset: version.nextOffset,
        });
      })
      .catch((e: unknown) => {
        if (request.signal.aborted) return;
        setPage({
          ...page,
          loading: false,
          error: e instanceof Error ? e.message : String(e),
        });
      });
    return () => request.abort();
  }, [page, toBuildOnly, revision]);

  const items = page?.items ?? first?.items ?? [];
  const nextOffset = page ? page.nextOffset : (first?.nextOffset ?? null);
  return {
    items: page?.changed ? [] : items,
    changed: page?.changed,
    nextOffset,
    loading: !!page?.loading,
    error: page?.error,
    showMore: () => {
      if (first && nextOffset !== null && !page?.loading)
        setPage({ first, items, nextOffset, loading: true, error: "" });
    },
  };
}
