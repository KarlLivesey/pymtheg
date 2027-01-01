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
import {
  matchRank,
  matchRanks,
  searchWords,
} from "../../../src/shared/search-match";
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
/** The form of an ID: one word that begins with a letter and has a number. */
const namesRecord = /^(plan:)?\p{L}[\p{L}._-]*\d[\p{L}\p{N}._-]*$/iu;
/** After this it says what is still being searched. */
const slowMs = 1000;

const address = (kind: SearchedKind, asks: [string, string][]) =>
  "search?" + new URLSearchParams([["in", kind], ...asks]).toString();

/** Where is looked: in the place of the code one is at, in one kind, or in
 * everything. */
export type LookIn = "here" | RowKind | "";
export interface Typed {
  query: string;
  only: LookIn;
}

export function useFoundList({
  here,
  kind: alone,
  notInVersion,
  own,
  start,
  lead,
  onOpen,
}: {
  /** The folder or file of the code one is at, looked in first. */
  here: string;
  /** The one kind it is a list of, where it is of no other: a field to choose
   * one in, for something that a press changes. */
  kind?: SearchedKind;
  /** Only the records that this version does not have yet. */
  notInVersion?: string | undefined;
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
    /** The kinds that did not answer. */
    failed: readonly SearchedKind[],
    only: Typed["only"],
  ) => FoundRow[];
  onOpen: (row: FoundRow) => void;
}) {
  const [typed, setTyped] = useState<Typed>({
    query: "",
    only: here ? "here" : (alone ?? ""),
  });
  const [list, setList] = useState<FoundList>(() => asked([], "", start(), []));
  const [failed, setFailed] = useState<readonly SearchedKind[]>([]);
  const [slow, setSlow] = useState(false);
  /** Whether it is still to come how the records found stand. */
  const [stands, setStands] = useState<"" | "to come" | "unread">("");
  const [index, setIndex] = useState<FoundInCode["index"]>();
  // The list as it is now, for answers and keys between two renders.
  const now = useRef(list);
  const reads = useRef<AbortController | undefined>(undefined);
  /** The last answer of each kind: the next letter begins with it. */
  const known = useRef(new Map<SearchedKind, FoundRow[]>());
  /** Where those were looked for. */
  const knownIn = useRef<LookIn>(here ? "here" : (alone ?? ""));
  /** A second has passed: Enter opens the best line there is. */
  const patient = useRef(true);
  /** Enter came before there was a line to open. */
  const entered = useRef(false);

  function show(next: FoundList) {
    now.current = next;
    setList(next);
    if (!entered.current) return;
    const row = next.rows.find(({ key }) => key === next.chosen);
    // The best match, so every kind has to have answered; but nothing goes
    // before a record of that very ID or name.
    const best =
      row?.kind === "records" &&
      !next.waiting.includes("records") &&
      matchRank(next.words, row) === matchRanks.exact;
    if (next.waiting.length && !best && patient.current) return;
    // Nothing yet: it goes on waiting for a line.
    if (next.waiting.length && !row) return;
    entered.current = false;
    // What leads on from the answers was not meant.
    if (row && !row.leads) onOpen(row);
  }

  function type(next: Typed, stayAt?: string | null) {
    reads.current?.abort();
    const read = new AbortController();
    reads.current = read;
    const { signal } = read;
    entered.current = false;
    patient.current = true;
    setTyped(next);
    setFailed([]);
    setSlow(false);
    setStands("");
    const words = searchWords(next.query);
    const isHere = next.only === "here",
      kindAsked: RowKind | "" = isHere ? "code" : (next.only as RowKind | "");
    if (isHere !== (knownIn.current === "here")) known.current.delete("code");
    knownIn.current = next.only;
    const waiting = words.length
      ? searchedKinds.filter((kind) => !kindAsked || kind === kindAsked)
      : [];
    const more = new Set<SearchedKind>();
    const silent: SearchedKind[] = [];
    // Once its moment has passed the first line stays as well.
    let late = false;
    const place = (list: FoundList) => {
      if (words.length && !list.waiting.length)
        list = finished(
          list,
          lead(
            next.query.trim(),
            more,
            list.rows.every((row) => row.similar),
            silent,
            next.only,
          ),
        );
      // Who pressed Enter already waits for the best line, not for a still one.
      show(
        (late && !entered.current) || !list.waiting.length
          ? settled(list)
          : list,
      );
    };
    place(
      asked(
        words,
        words.length ? kindAsked : isHere ? "" : kindAsked,
        words.length
          ? [
              ...(isHere ? [] : own),
              ...[...known.current.values()].flat(),
              ...(isHere ? [] : start()),
            ]
          : next.only === "commands"
            ? own
            : start(),
        waiting,
        !!alone,
      ),
    );
    if (stayAt !== undefined) show(choose(now.current, stayAt));
    if (!waiting.length) return;
    const timer = setTimeout(() => {
      late = true;
      if (!entered.current) show(settled(now.current));
    }, openOrderMs);
    const wait = setTimeout(() => {
      patient.current = false;
      setSlow(true);
      show(settled(now.current));
    }, slowMs);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      clearTimeout(wait);
    });
    for (const kind of waiting)
      api(
        address(kind, [
          ["q", next.query.trim()],
          ...(isHere ? [["under", here] as [string, string]] : []),
          ...(notInVersion === undefined
            ? []
            : [["notInVersion", notInVersion] as [string, string]]),
        ]),
        undefined,
        signal,
      )
        .then((value) => {
          if (signal.aborted) return;
          const found = value as FoundOf[typeof kind];
          const rows = rowsOf(kind, found, words, isHere ? here : "");
          known.current.set(kind, rows);
          if (found.more) more.add(kind);
          if ("index" in found) setIndex(found.index);
          place(answered(now.current, kind, rows));
          if ("isStateToCome" in found) void fillIn(rows, signal);
        })
        .catch(() => {
          if (signal.aborted) return;
          silent.push(kind);
          setFailed([...silent]);
          place(answered(now.current, kind, null));
        });
  }

  /** Says how the records stand, once that is known: the lines stay. */
  async function fillIn(rows: readonly FoundRow[], signal: AbortSignal) {
    const asks = rows
      .slice(0, 20)
      .map(({ key }): [string, string] => ["id", key.replace("record ", "")]);
    setStands("to come");
    const answer = await api(address("records", asks), undefined, signal).catch(
      () => undefined,
    );
    if (signal.aborted) return;
    setStands(answer ? "" : "unread");
    if (!answer) return;
    const stand = new Map(
      (answer as FoundOf["records"]).items
        .map((one) => recordRow(one))
        .map(({ key, stands }) => [key, stands]),
    );
    const filled = <Row extends FoundRow>(row: Row) => {
      const stands = stand.get(row.key);
      return stands ? { ...row, stands } : row;
    };
    known.current.set("records", rows.map(filled));
    show({ ...now.current, rows: now.current.rows.map(filled) });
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
  const isOfAll = !alone;
  useEffect(() => {
    if (!isOfAll) return () => reads.current?.abort();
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
  }, [isOfAll]);

  return {
    typed,
    list,
    failed,
    slow,
    /** Said of the records found where that takes a while, or failed. */
    standsSaid:
      stands === "unread"
        ? "How they stand could not be read."
        : stands && slow
          ? "How they stand is still being read."
          : "",
    index,
    type,
    /** Asks once more. In a field one stays at the line one went to, at
     * none once that is gone, but not at the one that asks this. */
    again: () => {
      const { rows, chosen, isOwn } = now.current;
      const asks = rows.some(({ key, leads }) => leads && key === chosen);
      type(typed, alone && isOwn && !asks ? chosen : undefined);
    },
    move: (steps: number, round?: boolean) =>
      show(moved(now.current, steps, round)),
    choose: (key: string) => show(choose(now.current, key)),
    enter: () => {
      const { rows, chosen } = now.current;
      const row = rows.find(({ key }) => key === chosen);
      // An ID names a record: the first line, of another kind, waits for them.
      if (
        row &&
        row === rows[0] &&
        row.kind !== "records" &&
        now.current.waiting.includes("records") &&
        patient.current &&
        namesRecord.test(typed.query.trim())
      ) {
        now.current = { ...now.current, still: false };
        entered.current = true;
      }
      // The line shown as chosen is the one that opens, at once.
      else if (row) onOpen(row);
      else entered.current = !!now.current.waiting.length;
    },
  };
}
