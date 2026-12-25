// SPDX-License-Identifier: MIT
// The plan's list as pages: only those near what is in view are read and
// held. A filter keeps the rows there are until its own have come, so that
// nothing blinks; a failed page keeps the others and can be asked for again.
import { useEffect, useRef, useState } from "react";
import type { PlanList, PlanListView } from "../../../src/shared/plan-list";
import { api } from "../api";

export interface PlanFilters {
  view: PlanListView;
  query: string;
  kind: string;
  state: string;
  owner: string;
  group: string;
  conflicts: boolean;
  /** The records that do not say when they are done. */
  withoutCheck: boolean;
}

export const pageSize = 100;
/** Pages held at once, the ones in view among them. */
const held = 8;

interface Listing {
  /** What was asked for: another ask replaces all of it. */
  key: string;
  head: PlanList;
  pages: ReadonlyMap<number, PlanList["items"]>;
}

const pathOf = (revision: string, filters: PlanFilters, page: number) => {
  const { conflicts, withoutCheck, ...named } = filters;
  const asks = new URLSearchParams({
    revision,
    offset: String(page * pageSize),
    limit: String(pageSize),
  });
  for (const [name, value] of Object.entries(named))
    if (value) asks.set(name, value);
  if (conflicts) asks.set("conflicts", "1");
  if (withoutCheck) asks.set("withoutCheck", "1");
  return "architecture/plan-list?" + asks.toString();
};

export function usePlanList(
  revision: string,
  active: boolean,
  filters: PlanFilters,
  /** Counts changes of the plan or its code: the rows are read again. */
  changes: number,
) {
  const [listing, setListing] = useState<Listing>();
  const [failed, setFailed] = useState<{ key: string; reason: string }>();
  // The first and last page in view.
  const [seen, setSeen] = useState<[number, number]>([0, 0]);
  const [attempt, setAttempt] = useState(0);
  const first = pathOf(revision, filters, 0);
  const key = `${changes} ${first}`;
  const current = listing?.key === key ? listing : undefined;
  const error = failed?.key === key ? failed.reason : "";
  const last = current
    ? Math.max(0, Math.ceil(current.head.total / pageSize) - 1)
    : 0;
  // One page is read at a time, the ones in view first.
  let missing: number | undefined;
  if (!current) missing = 0;
  else
    for (let page = seen[0]; page <= Math.min(seen[1], last); page++)
      if (!current.pages.has(page)) {
        missing = page;
        break;
      }
  const path =
    active && !error && missing !== undefined
      ? pathOf(revision, filters, missing)
      : null;
  // Letters follow each other: the first is read at once, the next when the
  // typing rests a moment.
  const typed = useRef(filters.query);
  useEffect(() => {
    if (!path || missing === undefined) return;
    const request = new AbortController();
    const wait = typed.current === filters.query ? 0 : 60;
    typed.current = filters.query;
    const page = missing;
    const timer = setTimeout(() => {
      api(path, undefined, request.signal)
        .then((raw) => {
          if (request.signal.aborted) return;
          const read = raw as PlanList | null;
          if (!read) throw Error("Choose an available saved revision.");
          setListing((old) => {
            if (old?.key !== key)
              return { key, head: read, pages: new Map([[page, read.items]]) };
            const pages = new Map(old.pages).set(page, read.items);
            // Those furthest from here go first.
            for (const far of [...pages.keys()]
              .sort((a, b) => Math.abs(b - page) - Math.abs(a - page))
              .slice(0, Math.max(0, pages.size - held)))
              pages.delete(far);
            return { ...old, pages };
          });
        })
        .catch((reason: unknown) => {
          if (!request.signal.aborted)
            setFailed({
              key,
              reason:
                (reason instanceof Error ? reason.message : String(reason)) ||
                "The request failed.",
            });
        });
    }, wait);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [path, key, missing, attempt, filters.query]);
  return {
    /** The rows asked for, or those of before while they are read. */
    listing,
    /** The rows shown are the ones asked for. */
    current: !!current,
    error,
    pending: !!path,
    row: (index: number) =>
      listing?.pages.get(Math.floor(index / pageSize))?.[index % pageSize],
    see: (from: number, to: number) => {
      const next: [number, number] = [
        Math.floor(from / pageSize),
        Math.floor(to / pageSize),
      ];
      setSeen((old) =>
        old[0] === next[0] && old[1] === next[1] ? old : next,
      );
    },
    retry: () => {
      setFailed(undefined);
      setAttempt((n) => n + 1);
    },
  };
}
export type PlanListing = ReturnType<typeof usePlanList>;
