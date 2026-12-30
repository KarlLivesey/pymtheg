// SPDX-License-Identifier: MIT
// What changed in a time, page by page. All pages end at the save that was the
// newest for the first one. Something newer is read at once while there is but
// that one; who has read on is told of it, and keeps the pages.
import { useEffect, useRef, useState } from "react";
import type { PlanChange } from "../../../src/shared/plan-changes";
import type { PlanChangesRead } from "../../../src/studio/server-plan-changes";
import { readUntilAnswered } from "../api";
import { useRead } from "../home/useRead";

export const changesPath = (ask: Record<string, string | number | undefined>) =>
  `plan-changes?${new URLSearchParams(
    Object.entries(ask).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    ),
  ).toString()}`;

interface Older {
  /** The first page that these go on from. */
  of: PlanChangesRead;
  items: PlanChange[];
  names: Record<string, string>;
  next: number | undefined;
}
export function usePlanChanges(since: string | undefined, round: number) {
  const [shown, setShown] = useState(round);
  const read = useRead<PlanChangesRead>(changesPath({ since }), shown),
    first = read.value;
  const [older, setOlder] = useState<Older | null>(null),
    [more, setMore] = useState({ isAwaited: false, error: "" });
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), [first]);
  const isUnderWay = useRef(false);
  const here = older && older.of === first ? older : null,
    next = here ? here.next : first?.next;
  /** From when the pages that are there are, though the visit may be another
   * by now. */
  const from = since === "visit" ? (first?.visit ?? undefined) : since;
  if (shown !== round && !here) setShown(round);
  const readOlder = async () => {
    if (!first || next === undefined || isUnderWay.current) return;
    isUnderWay.current = true;
    const { signal } = (request.current = new AbortController());
    setMore({ isAwaited: true, error: "" });
    try {
      const page = (await readUntilAnswered(
        changesPath({ since: from, before: next, upTo: first.upTo }),
        signal,
      )) as PlanChangesRead;
      if (!signal.aborted)
        setOlder({
          of: first,
          items: [...(here?.items ?? []), ...page.items],
          names: { ...here?.names, ...page.names },
          next: page.next,
        });
      setMore({ isAwaited: false, error: "" });
    } catch (reason) {
      setMore({
        isAwaited: false,
        error: signal.aborted
          ? ""
          : reason instanceof Error
            ? reason.message
            : String(reason),
      });
    } finally {
      isUnderWay.current = false;
    }
  };
  return {
    error: read.error,
    first,
    from,
    items: first ? [...first.items, ...(here?.items ?? [])] : [],
    names: { ...first?.names, ...here?.names },
    hasOlder: next !== undefined,
    more,
    readOlder: () => void readOlder(),
    /** Something was saved since, and who has read on is not disturbed. */
    hasNewer: shown !== round,
    showNewer: () => setShown(round),
  };
}
