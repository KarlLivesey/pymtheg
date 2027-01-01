// SPDX-License-Identifier: MIT
// The plan's list as pages: only those near what is in view are read and
// held. When the plan changes, the rows there are stay until those in view
// have come anew, all of one reading. Another filter's rows stay only while
// its own are awaited, and never when these cannot be read.
import { useEffect, useRef, useState } from "react";
import type { PlanList, PlanListView } from "../../../src/shared/plan-list";
import { readUntilAnswered } from "../api";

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
  /** They have a place of their own, and are left out here. */
  withoutQuestions: boolean;
  /** Attention: each record by itself, and not what it comes from. */
  byRecord: boolean;
  /** The cause that is open there. */
  cause: string;
}

export const pageSize = 100;
/** Pages held at once, the ones in view among them. */
const held = 8;

export interface Listing {
  /** What was asked for: the filters, and the plan as it was then. */
  key: string;
  filter: string;
  head: PlanList;
  pages: ReadonlyMap<number, PlanList["items"]>;
}
export const rowAt = (listing: Listing | undefined, index: number) =>
  listing?.pages.get(Math.floor(index / pageSize))?.[index % pageSize];
/** The line a record stands on, among those that are held. */
export function lineOf(listing: Listing, id: string): number | undefined {
  for (const [page, rows] of listing.pages) {
    const at = rows.findIndex((row) => row.id === id);
    if (at >= 0) return page * pageSize + at;
  }
  return undefined;
}

const pathOf = (
  past: string,
  { state, ...filters }: PlanFilters,
  states: readonly string[],
  page: number,
) => {
  const { conflicts, withoutCheck, withoutQuestions, view } = filters,
    { query, kind, owner, group } = filters,
    named = { view, query, kind, owner, group };
  const asks = new URLSearchParams({
    offset: String(page * pageSize),
    limit: String(pageSize),
  });
  if (past) asks.set("revision", past);
  for (const [name, value] of Object.entries(named))
    if (value) asks.set(name, value);
  // All that the list says with the word that was chosen.
  if (state) for (const one of states) asks.append("state", one);
  if (conflicts) asks.set("conflicts", "1");
  if (withoutCheck) asks.set("withoutCheck", "1");
  if (withoutQuestions) asks.set("withoutQuestions", "1");
  return "architecture/plan-list?" + asks.toString();
};

type Pages = [first: number, last: number];

/** The first page in view that `listing` lacks. */
function missingFrom(listing: Listing, [first, last]: Pages) {
  const end = Math.max(0, Math.ceil(listing.head.total / pageSize) - 1);
  for (let page = Math.min(first, end); page <= Math.min(last, end); page++)
    if (!listing.pages.has(page)) return page;
  return undefined;
}

export function usePlanList(
  /** The revision shown, when it is an earlier one than the plan's own. */
  past: string,
  active: boolean,
  filters: PlanFilters,
  /** All that the list says with the word of the state that was chosen. */
  states: readonly string[],
  /** What is next begins with the questions that whoever looks is to answer. */
  yours: readonly string[] | undefined,
  /** Changes with the plan or its code: the rows are read again. */
  changes: string,
  /** The line the list begins at. */
  start: number,
) {
  // The rows shown, and those that take their place once they are all there.
  const [{ shown, coming }, setListings] = useState<{
    shown?: Listing | undefined;
    coming?: Listing | undefined;
  }>({});
  const [failed, setFailed] = useState<{ key: string; reason: string }>();
  const [attempt, setAttempt] = useState(0);
  const [again, setAgain] = useState(0);
  const filter = JSON.stringify([
    filters,
    states,
    filters.view === "next" && yours,
  ]);
  const key = `${changes} ${again} ${past} ${filter}`;
  const firstPage = Math.floor(start / pageSize);
  // The pages in view: another filter begins at its top.
  const [seen, setSeen] = useState({
    filter,
    pages: [firstPage, firstPage] as Pages,
  });
  const inView: Pages = seen.filter === filter ? seen.pages : [0, 0];
  const viewed = useRef(inView);
  useEffect(() => {
    viewed.current = inView;
  });
  const wanted =
    coming?.key === key ? coming : shown?.key === key ? shown : undefined;
  const missing = wanted ? missingFrom(wanted, inView) : inView[0];
  const error = failed?.key === key ? failed.reason : "";
  const path =
    active && !error && missing !== undefined
      ? pathOf(past, filters, states, missing)
      : null;
  // Letters follow each other: the first is read at once, the next when the
  // typing rests a moment.
  const typed = useRef(filters.query);
  // Another list of them is another `filter`, and so another reading.
  const asked = useRef<object>(undefined);
  useEffect(() => {
    asked.current = filters.view === "next" && yours ? { yours } : undefined;
  });
  useEffect(() => {
    if (!path || missing === undefined) return;
    const request = new AbortController();
    const wait = typed.current === filters.query ? 0 : 60;
    typed.current = filters.query;
    const page = missing;
    const timer = setTimeout(() => {
      readUntilAnswered(path, request.signal, asked.current)
        .then((raw) => {
          if (request.signal.aborted) return;
          const read = raw as PlanList | null;
          if (!read) throw Error("Choose an available saved revision.");
          setListings((old) => {
            const known =
              old.coming?.key === key
                ? old.coming
                : old.shown?.key === key
                  ? old.shown
                  : undefined;
            // A page of another reading begins the list again, here.
            const same = known?.head.mark === read.mark ? known : undefined;
            const pages = new Map(same?.pages).set(page, read.items);
            // Those furthest from here go first.
            for (const far of [...pages.keys()]
              .sort((a, b) => Math.abs(b - page) - Math.abs(a - page))
              .slice(0, Math.max(0, pages.size - held)))
              pages.delete(far);
            const next = { key, filter, head: same?.head ?? read, pages };
            // The rows of the same filter are only replaced whole.
            return old.shown &&
              old.shown !== same &&
              old.shown.filter === filter &&
              missingFrom(next, viewed.current) !== undefined
              ? { shown: old.shown, coming: next }
              : { shown: next };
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
  }, [path, key, filter, missing, attempt, filters.query]);
  const own = shown?.filter === filter;
  const butItsText = (one: PlanFilters) =>
    JSON.stringify({ ...one, query: "" });
  const typing =
    !!shown &&
    butItsText(filters) ===
      butItsText((JSON.parse(shown.filter) as [PlanFilters])[0]);
  return {
    /** The rows to show: those of another filter only while its own come. */
    listing: active && (own || !error) ? shown : undefined,
    /** The rows shown are of the filter asked for. */
    own,
    /** Or of it but for the text that is being typed. */
    typing,
    /** And of the plan as it is. */
    current: shown?.key === key,
    error,
    pending: !!path,
    see: (from: number, to: number) => {
      const pages: Pages = [
        Math.floor(from / pageSize),
        Math.floor(to / pageSize),
      ];
      setSeen((old) =>
        old.filter === filter &&
        old.pages[0] === pages[0] &&
        old.pages[1] === pages[1]
          ? old
          : { filter, pages },
      );
    },
    retry: () => {
      setFailed(undefined);
      setAttempt((n) => n + 1);
    },
    /** Reads the rows and what is wrong with them again. */
    refresh: () => setAgain((n) => n + 1),
  };
}
export type PlanListing = ReturnType<typeof usePlanList>;
