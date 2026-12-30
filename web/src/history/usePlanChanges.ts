// SPDX-License-Identifier: MIT
// What changed in a time, page by page. All pages end at the save that was the
// newest for the first one; another `round` begins them anew.
import { useEffect, useRef, useState } from "react";
import type { NotKept, PlanChange } from "../../../src/shared/plan-changes";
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
  notKept: NotKept | undefined;
}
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
  const [older, setOlder] = useState<Older | null>(null),
    [more, setMore] = useState({ isAwaited: false, error: "" });
  const request = useRef<AbortController>(undefined);
  useEffect(() => () => request.current?.abort(), [first]);
  const isUnderWay = useRef(false);
  const here = older && older.of === first ? older : null,
    next = here ? here.next : first?.next;
  /** From when the pages that are there are, though the visit may be another
   * by now. */
  const from =
    since === "visit" ? (first?.visit ?? undefined) : (since ?? undefined);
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
          notKept: page.notKept,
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
    hasReadOn: !!here,
    /** What a later page did not know any more, that the first one knew. */
    lostSince:
      here?.notKept && here.notKept.lost > (first?.notKept?.lost ?? 0)
        ? here.notKept
        : undefined,
  };
}
