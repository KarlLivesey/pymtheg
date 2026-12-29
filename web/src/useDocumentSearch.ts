// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { searchPageSchema } from "../../src/architecture/schema";
import { readUntilAnswered } from "./api";
import { useChanged } from "./useChanged";
import { useSearchSubmission } from "./useSearchSubmission";

type Page = import("zod").infer<typeof searchPageSchema>;

/** What is shown stays until the same search has been read as far again in the
 * changed design: `coming` holds that meanwhile, and takes its place. */
interface Listing {
  page: Page | null;
  /** Null while `page` is of the design as it is. */
  coming: { page: Page | null } | null;
  error: string;
}
const enough = (page: Page, wanted: number) =>
  page.nextOffset === null || page.nextOffset >= wanted;

/** Only a successful read advances the offset. A retry keeps the query
 * and earlier matches, just like the design records list. */
export function useDocumentSearch(
  revision: string,
  /** What it is a revision of: while this is the same, what was found stays
   * until it is read again. */
  of: string,
  query: string,
  wanted: number,
) {
  const [listing, setListing] = useState<Listing>({
    page: null,
    coming: null,
    error: "",
  });
  const { page: shown, coming, error } = listing;
  const isOther = useChanged([query, of]);
  const revisionChanged = useChanged([revision, of]);
  const { changed, typing, ...submission } = useSearchSubmission(
    query,
    revisionChanged,
  );
  if (changed)
    setListing(
      isOther || !shown
        ? { page: null, coming: null, error: "" }
        : { page: shown, coming: { page: null }, error: "" },
    );

  // The page that is read on.
  const page = coming ? coming.page : shown;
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
    readUntilAnswered(path, request.signal)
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
          const read = page
            ? { ...next, matches: [...page.matches, ...next.matches] }
            : next;
          return coming && !enough(read, wanted)
            ? { page: shown, coming: { page: read }, error: "" }
            : { page: read, coming: null, error: "" };
        });
      })
      .catch((reason: unknown) => {
        if (request.signal.aborted) return;
        const message =
          reason instanceof Error ? reason.message : String(reason);
        setListing((current) =>
          current === listing
            ? { ...listing, error: message || "The request failed." }
            : current,
        );
      });
    return () => request.abort();
  }, [typing, path, offset, listing, page, wanted, coming, shown]);
  return {
    page: shown,
    error,
    pending: !!path && !coming,
    ...submission,
    retry: () => {
      submission.setSubmittedKey(null);
      setListing({ ...listing, error: "" });
    },
  };
}
