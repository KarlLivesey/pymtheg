// SPDX-License-Identifier: MIT
// The reads behind the search over everything. Each letter shows at once
// what the page has, ends the reads of the letter before, and asks for each
// kind by itself.
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  searchedKinds,
  type FoundInCode,
  type FoundOf,
  type SearchedKind,
} from "../../../src/shared/search-found";
import { searchWords } from "../../../src/shared/search-match";
import { api } from "../api";
import {
  answered,
  asked,
  choose,
  finished,
  moved,
  settled,
  type FoundList,
} from "./found-list";
import { recordRow, rowsOf, type FoundRow, type RowKind } from "./found-rows";
import { recentRecords, renameRecent } from "./recent";

/** How long the best line may still come to stand first. A person needs
 * longer to see a line and press Enter for it. */
const openOrderMs = 150;

const address = (kind: SearchedKind, asks: [string, string][]) =>
  "search?" + new URLSearchParams([["in", kind], ...asks]).toString();

export interface Typed {
  query: string;
  only: RowKind | "";
}

export function useFoundList({
  own,
  start,
  lead,
  onOpen,
}: {
  /** What the page can find by itself: its design files and commands. */
  own: readonly FoundRow[];
  /** What is listed before anything is typed. */
  start: () => FoundRow[];
  /** What leads on from an answer: to every record that matches, or to a new
   * one when nothing does. */
  lead: (
    query: string,
    more: ReadonlySet<SearchedKind>,
    none: boolean,
  ) => FoundRow[];
  onOpen: (row: FoundRow) => void;
}) {
  const [typed, setTyped] = useState<Typed>({ query: "", only: "" });
  const [list, setList] = useState<FoundList>(() => asked([], "", start(), []));
  const [failed, setFailed] = useState<readonly SearchedKind[]>([]);
  const [index, setIndex] = useState<FoundInCode["index"]>();
  // The list as it is now, for answers and keys between two renders.
  const now = useRef(list);
  const reads = useRef<AbortController | undefined>(undefined);
  /** The last answer of each kind: the next letter begins with it. */
  const known = useRef(new Map<SearchedKind, FoundRow[]>());
  /** Enter came before the list was in order. */
  const entered = useRef(false);

  function show(next: FoundList) {
    now.current = next;
    setList(next);
    if (!entered.current || !next.still) return;
    const row = next.rows.find(({ key }) => key === next.chosen);
    if (!row) return;
    entered.current = false;
    onOpen(row);
  }

  function type(next: Typed) {
    reads.current?.abort();
    const read = new AbortController();
    reads.current = read;
    const { signal } = read;
    entered.current = false;
    setTyped(next);
    setFailed([]);
    const words = searchWords(next.query);
    const waiting = words.length
      ? searchedKinds.filter((kind) => !next.only || kind === next.only)
      : [];
    const more = new Set<SearchedKind>();
    // Once its moment has passed the first line stays as well.
    let late = false;
    const place = (list: FoundList) => {
      if (words.length && !list.waiting.length)
        list = finished(list, lead(next.query.trim(), more, !list.rows.length));
      show(late || !list.waiting.length ? settled(list) : list);
    };
    place(
      asked(
        words,
        next.only,
        words.length
          ? [...own, ...[...known.current.values()].flat(), ...start()]
          : next.only === "commands"
            ? own
            : start(),
        waiting,
      ),
    );
    if (!waiting.length) return;
    const timer = setTimeout(() => {
      late = true;
      show(settled(now.current));
    }, openOrderMs);
    signal.addEventListener("abort", () => clearTimeout(timer));
    for (const kind of waiting)
      api(address(kind, [["q", next.query.trim()]]), undefined, signal)
        .then((value) => {
          if (signal.aborted) return;
          const found = value as FoundOf[typeof kind];
          const rows = rowsOf(kind, found, words);
          known.current.set(kind, rows);
          if (found.more) more.add(kind);
          if ("index" in found) setIndex(found.index);
          place(answered(now.current, kind, rows));
        })
        .catch(() => {
          if (signal.aborted) return;
          setFailed((old) => [...old, kind]);
          place(answered(now.current, kind, null));
        });
  }

  /** The same lines, called what they are called now. */
  const named = useEffectEvent((rows: FoundRow[]) => {
    const { current } = now;
    if (current.words.length) return;
    const names = new Map(rows.map((row) => [row.key, row]));
    show({
      ...current,
      rows: current.rows.map((row) => names.get(row.key) ?? row),
    });
  });
  // Opened: what the last things are called now, whether the code can be
  // searched, and the declarations of the design files, which take longest.
  useEffect(() => {
    const read = new AbortController();
    const { signal } = read;
    const ids = recentRecords();
    if (ids.length)
      api(
        address(
          "records",
          ids.map((id) => ["id", id]),
        ),
        undefined,
        signal,
      )
        .then((value) => {
          if (signal.aborted) return;
          const rows = (value as FoundOf["records"]).items.map(recordRow);
          renameRecent(ids, rows);
          named(rows);
        })
        .catch(() => {});
    api(address("code", []), undefined, signal)
      .then((value) => {
        if (!signal.aborted) setIndex((value as FoundInCode).index);
      })
      .catch(() => {});
    api(address("designs", []), undefined, signal).catch(() => {});
    return () => {
      read.abort();
      reads.current?.abort();
    };
  }, []);

  return {
    typed,
    list,
    failed,
    index,
    type,
    again: () => type(typed),
    move: (steps: number, round?: boolean) =>
      show(moved(now.current, steps, round)),
    choose: (key: string) => show(choose(now.current, key)),
    enter: () => {
      entered.current = true;
      show(now.current);
    },
  };
}
