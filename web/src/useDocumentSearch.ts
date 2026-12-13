// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { searchPageSchema } from "../../src/architecture/schema";
import { api } from "./api";
import { useChanged } from "./useChanged";

type Page = import("zod").infer<typeof searchPageSchema>;

/** Only a successful read advances the offset. A retry keeps the query
 * and earlier matches, just like the design records list. */
export function useDocumentSearch(
  revision: string,
  query: string,
  wanted: number,
) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  if (useChanged([revision, query])) {
    setPage(null);
    setError("");
  }

  const offset = page ? page.nextOffset : 0;
  const path =
    query.trim() && !error && offset !== null && offset < wanted
      ? "architecture/search-page?" +
        new URLSearchParams({
          revision,
          q: query,
          offset: String(offset),
        }).toString()
      : null;
  useEffect(() => {
    if (!path || offset === null) return;
    const request = new AbortController();
    api(path, undefined, request.signal)
      .then((raw) => {
        if (request.signal.aborted) return;
        const result = searchPageSchema.safeParse(raw);
        if (!result.success)
          throw Error("Studio returned an unreadable search result.");
        const next = result.data;
        const end = offset + next.matches.length;
        if (
          next.offset !== offset ||
          end > next.total ||
          (end < next.total && end === offset) ||
          next.nextOffset !== (end < next.total ? end : null)
        )
          throw Error("Studio returned an unexpected page of search results.");
        setPage((previous) =>
          previous
            ? { ...next, matches: [...previous.matches, ...next.matches] }
            : next,
        );
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        const message =
          reason instanceof Error ? reason.message : String(reason);
        setError(message || "The request failed.");
      });
    return () => request.abort();
  }, [path, offset]);
  return { page, error, pending: !!path, retry: () => setError("") };
}
