// SPDX-License-Identifier: MIT
// What changed in a time, page by page. All pages end at the save that was the
// newest for the first one; another `round` begins them anew.
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import { useRead } from "../home/useRead";
import { usePages } from "../ui/usePages";

export const changesPath = (ask: Record<string, string | number | undefined>) =>
  `plan-changes?${new URLSearchParams(
    Object.entries(ask).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    ),
  ).toString()}`;

/** `since`: undefined for all time, null for none to be read. */
export function usePlanChanges(
  since: string | undefined | null,
  round: number,
) {
  const read = useRead<PlanChangesRead>(
      since === null ? null : changesPath({ since }),
      round,
    ),
    first = read.value;
  /** From when the pages that are there are, though the visit may be another
   * by now. */
  const from =
    since === "visit" ? (first?.visit ?? undefined) : (since ?? undefined);
  const { pages, hasMore, isAwaited, error, readOn } = usePages(
      first,
      ({ next }) =>
        next === undefined || !first
          ? undefined
          : changesPath({ since: from, before: next, upTo: first.upTo }),
    ),
    last = pages.at(-1);
  return {
    error: read.error,
    first,
    from,
    items: pages.flatMap(({ items }) => items),
    names: Object.assign({}, ...pages.map(({ names }) => names)) as Record<
      string,
      string
    >,
    hasOlder: hasMore,
    more: { isAwaited, error },
    readOlder: readOn,
    hasReadOn: pages.length > 1,
    /** What a later page did not know any more, that the first one knew. */
    lostSince:
      last?.notKept && last.notKept.lost > (first?.notKept?.lost ?? 0)
        ? last.notKept
        : undefined,
  };
}
