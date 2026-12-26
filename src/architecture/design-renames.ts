// SPDX-License-Identifier: MIT
/** Records one side gave another ID since the two were last the same
 * (design-together.ts). The record says which it had (`previousIds`), so it is
 * one record under two IDs, not one deleted and one made: the other side, and
 * what both last had, are given the new ID before anything is compared. */
import {
  changedName,
  recordFile,
  type Choose,
  type OneSide,
  type Side,
} from "./design-belongs.js";
import { fileDigest } from "./design-folder.js";
import { moveRecord, recordName, type Move } from "./design-moves.js";
import { fileName } from "./design-text.js";
import type { DesignAnswer } from "../shared/design-questions.js";
import type { PlanItem } from "./schema.js";

/** A record that got another ID on each side. */
export interface RenamedTwice {
  /** The file of the ID both had. */
  path: string;
  name: string;
  saved: string;
  files: string;
}
type Digests = ReadonlyMap<string, string>;
type Sides = Readonly<Record<Side, OneSide>>;

/** The records of a side that had another ID in `base`, by that one's file. */
function renamesOf(base: Digests, { digests, textOf }: OneSide) {
  const moves = new Map<string, Move>();
  for (const path of digests.keys()) {
    if (recordName(path) === undefined || base.has(path)) continue;
    const text = textOf(path);
    if (!text.includes('"previousIds"')) continue;
    const { id, previousIds = [] } = JSON.parse(text) as Partial<PlanItem>;
    const name = previousIds.findLast((one) => {
      const before = recordFile(fileName(one));
      return base.has(before) && !digests.has(before);
    });
    if (id !== undefined && name !== undefined)
      moves.set(recordFile(fileName(name)), {
        path: recordFile(fileName(name)),
        name,
        to: id,
        previousIds,
      });
  }
  return moves;
}

/** Follows the renames of either side. Returns what to compare from then on,
 * with what both last had, and the records without a choice of the two IDs. */
export function followRenames(
  base: Digests,
  given: Sides,
  textBefore: (path: string) => string | undefined,
  answerOf: Choose<DesignAnswer>,
) {
  const sides = { ...given },
    open: RenamedTwice[] = [];
  let before: OneSide = {
    digests: base,
    textOf: (path) => knownText(path)!,
  };
  /** What both last had, where it is known. */
  const knownText = (path: string) => {
    const digest = base.get(path);
    for (const { digests, textOf } of Object.values(given))
      if (digest !== undefined && digests.get(path) === digest)
        return textOf(path);
    const text = textBefore(path);
    return text !== undefined && fileDigest(text) === digest ? text : undefined;
  };
  const known = new Set<string>();
  const renames = {
    saved: renamesOf(base, given.saved),
    files: renamesOf(base, given.files),
  };
  if (renames.saved.size || renames.files.size)
    for (const path of base.keys())
      if (knownText(path) !== undefined) known.add(path);
  const follow = (side: Side, move: Move) => {
    sides[side] = moveRecord(sides[side], move, () => true);
  };
  const followBefore = (move: Move) => {
    if (!known.has(move.path)) return false;
    const old = before;
    const isKnown = (path: string) => known.has(path);
    before = moveRecord(old, move, isKnown, isKnown);
    known.add(recordFile(fileName(move.to)));
    return true;
  };
  for (const path of new Set([
    ...renames.saved.keys(),
    ...renames.files.keys(),
  ])) {
    const here = renames.saved.get(path),
      there = renames.files.get(path);
    if (!known.has(path)) continue;
    if (here && there) {
      if (here.to === there.to) {
        followBefore(here);
        continue;
      }
      const answer = answerOf(path);
      if (answer !== "saved" && answer !== "files") {
        open.push({
          path,
          name: changedName(path),
          saved: here.to,
          files: there.to,
        });
      }
      // Without an answer the rest is asked as if it had the one from here.
      const isHere = answer !== "files",
        [kept, other] = isHere ? [here, there] : [there, here];
      follow(isHere ? "files" : "saved", {
        ...kept,
        path: recordFile(fileName(other.to)),
        name: other.to,
      });
      followBefore(kept);
      continue;
    }
    const move = here ?? there!,
      side = here ? "files" : "saved",
      target = recordFile(fileName(move.to));
    // Deleted on the other side, or its new ID is another record's there.
    if (!sides[side].digests.has(path) || sides[side].digests.has(target))
      continue;
    follow(side, move);
    followBefore(move);
  }
  return {
    sides,
    base: before.digests,
    textBefore: (path: string) =>
      before.digests.has(path) && (known.has(path) || !base.has(path))
        ? before.textOf(path)
        : textBefore(path),
    open,
  };
}
