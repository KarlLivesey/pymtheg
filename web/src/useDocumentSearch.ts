// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { searchPageSchema } from "../../src/architecture/schema";
import { api } from "./api";
import { useChanged } from "./useChanged";
import { useSearchSubmission } from "./useSearchSubmission";

type Page = import("zod").infer<typeof searchPageSchema>;

/** Only a successful read advances the offset. A retry keeps the query
 * and earlier matches, just like the design records list. When the design
 * changes, the matches stay until as many of the new ones are there. */
export function useDocumentSearch(
  revision: string,
  query: string,
  wanted: number,
) {
  const [listing, setListing] = useState<{
    page: Page | null;
    error: string;
    /** The same search as the design was before. */
    kept?: Page | null | undefined;
  }>({ page: null, error: "" });
  const { page, error, kept } = listing;
  const queryChanged = useChanged([query]);
  const revisionChanged = useChanged([revision]);
  const { changed, typing, ...submission } = useSearchSubmission(
    query,
    revisionChanged,
  );
  if (changed)
    setListing({
      page: null,
      error: "",
      kept: queryChanged ? null : (kept ?? page),
    });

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
    if (typing || !path || offset === null) return;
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
        // A previous search can finish before its effect cleanup runs.
        setListing((current) => {
          if (current !== listing) return current;
          return {
            page: page
              ? { ...next, matches: [...page.matches, ...next.matches] }
              : next,
            error: "",
            kept,
          };
        });
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        const message =
          reason instanceof Error ? reason.message : String(reason);
        setListing((current) =>
          current === listing
            ? { page, error: message || "The request failed.", kept }
            : current,
        );
      });
    return () => request.abort();
  }, [typing, path, offset, listing, page, kept]);
  const renewing = !!kept && (!!path || !!error);
  return {
    page: renewing ? kept : page,
    error,
    pending: !!path && !renewing,
    ...submission,
    retry: () => {
      submission.setSubmittedKey(null);
      setListing({ page, error: "", kept });
    },
  };
}
