// SPDX-License-Identifier: MIT
// Reads a list page after page: one request at a time, and each page once,
// however often one presses.
import { useEffect, useRef, useState } from "react";
import { readUntilAnswered } from "../api";

/** The pages after `first`, which begins them anew when it is another one.
 * `pathOf` gives the path of the page after this one; none after the last. */
export function usePages<P>(
  first: P | null,
  pathOf: (last: P) => string | undefined,
) {
  const [read, setRead] = useState<{
    of: P | null;
    older: readonly P[];
    isAwaited: boolean;
    error: string;
  }>();
  const request = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      request.current?.abort();
      request.current = undefined;
    },
    [first],
  );
  const {
      older,
      isAwaited,
      error,
    }: { older: readonly P[]; isAwaited: boolean; error: string } =
      read?.of === first && read
        ? read
        : { older: [], isAwaited: false, error: "" },
    pages = first === null ? [] : [first, ...older],
    last = pages.at(-1),
    path = last && pathOf(last);
  const readOn = () => {
    if (path === undefined || request.current) return;
    const own = (request.current = new AbortController()),
      then = (now: { isAwaited?: boolean; error?: string; page?: P }) => {
        if (own.signal.aborted) return;
        setRead((old) => {
          const so = old?.of === first ? old.older : [];
          return {
            of: first,
            // A press on what stood there before the answer asks for the same.
            older:
              now.page !== undefined && so.length === older.length
                ? [...so, now.page]
                : so,
            isAwaited: now.isAwaited ?? false,
            error: now.error ?? "",
          };
        });
      };
    then({ isAwaited: true });
    readUntilAnswered(path, own.signal)
      .then(
        (page) => then({ page: page as P }),
        (reason: unknown) =>
          then({
            error: reason instanceof Error ? reason.message : String(reason),
          }),
      )
      .finally(() => {
        if (request.current === own) request.current = undefined;
      });
  };
  return { pages, hasMore: path !== undefined, isAwaited, error, readOn };
}
