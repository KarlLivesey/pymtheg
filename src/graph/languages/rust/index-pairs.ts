// SPDX-License-Identifier: MIT
/**
 * The pairs of items that take each other's place, and which of them hold in
 * the builds of a place. A pair leads to others whatever the cause it comes
 * from, so all are followed once, for every cause together. A place then asks
 * backwards, from the pairs of one item to the causes they begin with, and
 * judges a cause only when it meets it: a project can have a cause for every
 * two of its conditional globs, and a place asks about few items.
 */
import { count } from "../../work.js";
import type { Cause, PlaceBuilds } from "./index-exchange.js";
import { add, named, type Node } from "./index-meanings.js";

/** What another can stand for, and that other. */
export interface Pair {
  id: number;
  from: Node;
  to: Node;
  /** The causes it begins with, the pairs it leads to and those that lead to
   * it. Most pairs lack one or two of these, and there can be very many. */
  begins?: Cause[];
  next?: Pair[];
  before?: Pair[];
}
const NONE: readonly never[] = [];

const DEAD = 1;
const LIVE = 2;
/** Marks of a place by pair, two bits each, in pieces of 512 pairs: a place
 * marks nearly all of them or next to none. */
type Marks = Map<number, Uint32Array>;
const markOf = (marks: Marks, { id }: Pair) =>
  ((marks.get(id >> 9)?.[(id >> 4) & 31] ?? 0) >>> ((id & 15) * 2)) & 3;
function mark(marks: Marks, { id }: Pair, as: number) {
  let piece = marks.get(id >> 9);
  if (!piece) marks.set(id >> 9, (piece = new Uint32Array(32)));
  piece[(id >> 4) & 31]! |= as << ((id & 15) * 2);
}

export function openPairs(follow: (pair: Pair) => Iterable<Pair>) {
  const every: Pair[] = [];
  const byItems = new Map<Node, Map<Node, Pair>>();
  const byName = new Map<Node, Pair[]>();
  /** The one pair of these two. */
  const pairOf = (from: Node, to: Node): Pair => {
    let others = byItems.get(from);
    if (!others) byItems.set(from, (others = new Map<Node, Pair>()));
    let pair = others.get(to);
    if (!pair) {
      pair = { id: every.length, from, to };
      others.set(to, pair);
      every.push(pair);
      add(byName, named(from), pair);
    }
    return pair;
  };
  let followed = 0;
  const followAll = () => {
    for (; followed < every.length; followed++) {
      const pair = every[followed]!;
      count("analyze.rust.pairsFollowed");
      const next = [...follow(pair)];
      if (next.length) pair.next = next;
      for (const each of next) (each.before ??= []).push(pair);
    }
  };
  /** The pairs of an item by its id, or by its name outside. */
  const of = (node: Node): readonly Pair[] => {
    followAll();
    return byName.get(node) ?? [];
  };

  const places = new WeakMap<PlaceBuilds, Marks>();
  /** Whether one of these pairs holds in the builds of a place. */
  const holds = (place: PlaceBuilds, asked: readonly Pair[]): boolean => {
    if (!asked.length) return false;
    let marks = places.get(place);
    if (!marks) places.set(place, (marks = new Map<number, Uint32Array>()));
    // What a pair that holds leads to is marked at once, so a walk never
    // meets a live one: it begins with one, or finds a cause of its own.
    if (asked.some((pair) => markOf(marks, pair) === LIVE)) return true;
    const walk = new Set(asked.filter((pair) => !markOf(marks, pair)));
    let judged = 0;
    const live: Pair[] = [];
    search: for (const pair of walk) {
      for (const cause of pair.begins ?? NONE) {
        judged++;
        if (!place.swaps(cause)) continue;
        live.push(pair);
        break search;
      }
      for (const before of pair.before ?? NONE)
        if (!markOf(marks, before)) walk.add(before);
    }
    count("analyze.rust.causesJudged", judged);
    count("analyze.rust.pairsWalked", walk.size);
    if (!live.length) {
      for (const pair of walk) mark(marks, pair, DEAD);
      return false;
    }
    mark(marks, live[0]!, LIVE);
    for (let i = 0; i < live.length; i++)
      for (const next of live[i]!.next ?? NONE)
        if (markOf(marks, next) !== LIVE) {
          mark(marks, next, LIVE);
          live.push(next);
        }
    count("analyze.rust.pairsWalked", live.length);
    return true;
  };
  return { pairOf, of, holds };
}
