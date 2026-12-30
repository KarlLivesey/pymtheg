// SPDX-License-Identifier: MIT
// The one list of the search over everything, as plain data. For a moment
// after a letter its order is open: the best line stands first as the answers
// come. Then, or as soon as someone moves in it, the chosen line and all
// above it stay where they are, and what still comes goes below.
import { matchRank, matchRanks } from "../../../src/shared/search-match";
import type { SearchedKind } from "../../../src/shared/search-found";
import type { FoundRow, RowKind } from "./found-rows";

export interface FoundList {
  /** What was typed, as words. */
  words: readonly string[];
  /** The one kind looked in, if only one. */
  only: RowKind | "";
  rows: readonly FoundRow[];
  /** The chosen line's key; null where none is. */
  chosen: string | null;
  /** Somebody went to that line. */
  isOwn: boolean;
  /** What is chosen here is changed by a key: until all is answered none is
   * chosen but one's own, and so none has to stay where it is. */
  isCareful: boolean;
  /** The chosen line stays where it is. */
  still: boolean;
  /** The kinds that have not answered yet. */
  waiting: readonly SearchedKind[];
}

/** The most lines shown: beyond them another letter helps more. */
export const listed = 50;

/** Among equals: what is planned, then written, designed, coded, done. */
const kindOrder: readonly RowKind[] = [
  "records",
  "documents",
  "designs",
  "code",
  "commands",
];

/** Of two that fit as well: what declares first, then by kind and length. */
const inKind = (a: FoundRow, b: FoundRow) =>
  Number(!!a.part) - Number(!!b.part) ||
  kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind) ||
  a.name.length - b.name.length;

/** The rows that match, the best first, each thing once. */
export function inOrder(
  rows: Iterable<FoundRow>,
  words: readonly string[],
  only: RowKind | "",
): FoundRow[] {
  const found = new Map<string, { row: FoundRow; rank: number }>();
  for (const row of rows) {
    if ((only && row.kind !== only) || found.has(row.key)) continue;
    // A declaration that only its note names is rarely the one meant.
    const same = row.foundFor === words.join(" "),
      own = matchRank(words, row) ?? (same ? matchRanks.text : null);
    const rank =
      row.exact && same
        ? matchRanks.exact
        : row.byPlace && same
          ? matchRanks.text
          : own !== null && row.byNote
            ? matchRanks.text + 1
            : own;
    if (rank !== null) found.set(row.key, { row, rank });
  }
  // The sort keeps the order given among equals.
  return [...found.values()]
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.row.byPlace && b.row.byPlace ? 0 : inKind(a.row, b.row)),
    )
    .map(({ row }) => row)
    .slice(0, listed);
}

/** The list at the letter just typed, from what the page has already. */
export function asked(
  words: readonly string[],
  only: RowKind | "",
  known: Iterable<FoundRow>,
  waiting: readonly SearchedKind[],
  isCareful = false,
): FoundList {
  const rows = words.length
    ? inOrder(known, words, only)
    : [...known].filter((row) => !only || row.kind === only);
  return {
    words,
    only,
    rows,
    chosen: (!(isCareful && waiting.length) && rows[0]?.key) || null,
    isOwn: false,
    isCareful,
    still: !waiting.length,
    waiting,
  };
}

/** The list once `kind` has answered with `rows` (null: it could not). */
export function answered(
  list: FoundList,
  kind: SearchedKind,
  rows: readonly FoundRow[] | null,
): FoundList {
  const waiting = list.waiting.filter((other) => other !== kind);
  const at = list.rows.findIndex(({ key }) => key === list.chosen);
  // The answer is newer than what was known of its kind: a line of it that
  // is not there any more goes, the chosen one too, a line that stays says
  // what is so now.
  const now = new Map(rows?.map((row) => [row.key, row]));
  const isGone = (row: FoundRow) =>
    !!rows && fromServer(row, kind) && !now.has(row.key);
  const kept = list.still
    ? list.rows.slice(0, at + 1).filter((row) => !isGone(row))
    : [];
  const keys = new Set(kept.map(({ key }) => key));
  const others = rows
    ? list.rows.filter((row) => !fromServer(row, kind))
    : list.rows;
  const rest = inOrder(
    [...(rows ?? []), ...others],
    list.words,
    list.only,
  ).filter(({ key }) => !keys.has(key));
  const next = [...kept.map((row) => now.get(row.key) ?? row), ...rest].slice(
    0,
    Math.max(listed, kept.length),
  );
  const stays = list.still && at >= 0 && !isGone(list.rows[at]!),
    isUnknown =
      list.isCareful && (list.isOwn || rows === null || waiting.length > 0);
  return {
    ...list,
    rows: next,
    chosen: stays ? list.chosen : (!isUnknown && next[0]?.key) || null,
    still: list.still || !waiting.length,
    waiting,
  };
}
/** Design files are known to the page itself. */
const fromServer = (row: FoundRow, kind: SearchedKind) =>
  row.kind === kind && !(kind === "designs" && "address" in row.opens);

/** Nothing above or at the chosen line moves from now on. */
export const settled = (list: FoundList): FoundList =>
  list.still || list.chosen === null ? list : { ...list, still: true };

export const choose = (list: FoundList, key: string | null): FoundList => ({
  ...list,
  chosen: key,
  isOwn: true,
  still: true,
});

/** The list once every kind has answered, with what leads on below it. */
export const finished = (list: FoundList, last: FoundRow[]): FoundList => {
  const rows = [
    ...list.rows.filter((row) => !row.leads),
    ...last.map((row) => ({ ...row, leads: true })),
  ];
  return {
    ...list,
    rows,
    chosen: list.chosen ?? ((!list.isCareful && rows[0]?.key) || null),
  };
};

/** The line `steps` further, round the ends when `round`. */
export function moved(list: FoundList, steps: number, round = false) {
  const { rows } = list;
  if (!rows.length) return list;
  const at = rows.findIndex(({ key }) => key === list.chosen) + steps;
  const next = round
    ? (at + rows.length) % rows.length
    : Math.min(rows.length - 1, Math.max(0, at));
  return choose(list, rows[next]!.key);
}
