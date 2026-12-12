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
  items: VersionItem[];
  nextOffset: number | null;
}

/** Extra records belong to one first page. A refresh, even of the same
 * version, replaces that page and cancels any outstanding request. */
export function useVersionItems(first: VersionPage | null) {
  const [page, setPage] = useState<{
    first: VersionPage;
    items: VersionItem[];
    nextOffset: number | null;
    loading: boolean;
    error: string;
  }>();
  if (page && page.first !== first) setPage(undefined);
  useEffect(() => {
    if (!page?.loading || page.nextOffset === null) return;
    const request = new AbortController();
    const id = encodeURIComponent(page.first.id);
    api(
      `plan-versions?version=${id}&offset=${page.nextOffset}`,
      undefined,
      request.signal,
    )
      .then((raw) => {
        if (request.signal.aborted) return;
        const { version } = raw as { version: VersionPage | null };
        if (version?.id !== page.first.id)
          throw new Error("The requested plan version is no longer available.");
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
  }, [page]);

  const items = page?.items ?? first?.items ?? [];
  const nextOffset = page ? page.nextOffset : (first?.nextOffset ?? null);
  return {
    items,
    nextOffset,
    loading: !!page?.loading,
    error: page?.error,
    showMore: () => {
      if (first && nextOffset !== null && !page?.loading)
        setPage({ first, items, nextOffset, loading: true, error: "" });
    },
  };
}
