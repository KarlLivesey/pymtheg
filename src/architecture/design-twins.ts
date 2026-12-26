// SPDX-License-Identifier: MIT
/** Two new records with the same ID, one made on each side since the two were
 * last the same (design-together.ts): two people took the next number for two
 * things. Both can go on: one of them gets the next free number, with all that
 * is its own on its side, before the sides are compared. */
import type { DesignAnswer, DesignSide } from "../shared/design-questions.js";
import {
  changedName,
  type Choose,
  type OneSide,
  type Side,
} from "./design-belongs.js";
import { moveRecord, recordName, type Move } from "./design-moves.js";
import { ArchitectureConflict } from "./import-merge.js";
import { reviewBookkeeping } from "./plan-entity.js";
import { planItemsOf } from "./plan-text.js";
import type { PlanItem } from "./schema.js";
import type { ArchitectureStore } from "./store.js";

export interface Twins extends Move {
  /** The side whose record gets the free ID `to` when both are kept: the one
   * saved here. Others may have the one in the files already, and go on with
   * it under its ID; this one is known here alone. */
  moves: DesignSide;
  /** The document that brings the other one, if it is no record of its own:
   * its text comes from elsewhere, so it keeps its ID. */
  document?: string | undefined;
}
/** One that has moved. */
export interface MovedRecord extends Twins {
  /** The records and documents of its side whose text says the old ID: it is
   * not changed there. */
  mentions: string[];
}
type Digests = ReadonlyMap<string, string>;
type Sides = Readonly<Record<Side, OneSide>>;

const other = (side: Side): Side => (side === "saved" ? "files" : "saved");
const isPlanDocument = (path: string) => /^documents\/.+\.json$/i.test(path);

/** What a record says, without what the reviews and the machine add to it. */
function saysOf(text: string) {
  const fields = Object.entries(JSON.parse(text) as object).filter(
    ([field]) => !reviewBookkeeping.has(field) && field !== "originRevision",
  );
  return JSON.stringify(fields.sort(([a], [b]) => (a < b ? -1 : 1)));
}

function findTwins(
  base: Digests,
  sides: Sides,
  isUsed: (id: string) => boolean,
): { twins: Twins[]; same: string[] } {
  const made = (side: Side) =>
    [...sides[side].digests.keys()].filter(
      (path) => recordName(path) !== undefined && !base.has(path),
    );
  const found: Omit<Twins, "to">[] = [],
    same: string[] = [];
  const inFiles = new Set(made("files"));
  for (const path of made("saved")) {
    if (!inFiles.has(path)) continue;
    const { saved, files } = sides;
    if (saved.digests.get(path) === files.digests.get(path)) continue;
    if (saysOf(saved.textOf(path)) === saysOf(files.textOf(path))) {
      same.push(path);
      continue;
    }
    found.push({ path, name: changedName(path), moves: "saved" });
  }
  for (const side of ["saved", "files"] as const) {
    const names = new Map(made(side).map((path) => [changedName(path), path]));
    if (!names.size) continue;
    for (const [document, digest] of sides[other(side)].digests) {
      if (!isPlanDocument(document) || digest === base.get(document)) continue;
      // The same document on both sides is no other one.
      if (digest === sides[side].digests.get(document)) continue;
      for (const { id } of planItemsOf(sides[other(side)].textOf(document))) {
        const path = names.get(id);
        if (path && !found.some((one) => one.path === path))
          found.push({ path, name: id, moves: side, document });
      }
    }
  }
  if (!found.length) return { twins: [], same };
  const taken = takenIds(sides);
  const twins = found.map((one) => {
    const to = nextFree(one.name, (id) => taken.has(id) || isUsed(id));
    taken.add(to);
    return { ...one, to };
  });
  return { twins, same };
}

/** The IDs of both sides: of records, now or before, and in versions. */
function takenIds(sides: Sides) {
  const taken = new Set<string>();
  for (const { digests, textOf } of Object.values(sides))
    for (const path of digests.keys())
      if (isPlanDocument(path))
        for (const { id } of planItemsOf(textOf(path))) taken.add(id);
      else {
        const name = changedName(path);
        if (name !== path) taken.add(name);
        if (recordName(path) !== undefined)
          for (const id of previousIds(textOf(path))) taken.add(id);
      }
  return taken;
}
const previousIds = (text: string) =>
  text.includes('"previousIds"')
    ? ((JSON.parse(text) as Partial<PlanItem>).previousIds ?? [])
    : [];

/** Whether the store's history has had a record with an ID. */
export function idsUsed({ db }: ArchitectureStore): (id: string) => boolean {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get()
  )
    return () => false;
  const used = db.prepare(
    "SELECT 1 FROM plan_record_history WHERE id = ? LIMIT 1",
  );
  return (id) => !!used.get(id);
}

/** The next number after the ID's own that nobody has: R12, R13. An ID that
 * does not end in a number is the first of its name: N1a, N1a-2. */
function nextFree(id: string, isTaken: (id: string) => boolean): string {
  const [, start = id + "-", digits = "1"] = /^(.*?)(\d+)$/.exec(id) ?? [];
  // Digits of any length: a time stamp has more than a number holds.
  const first = BigInt(digits) + 1n;
  for (let n = first; n < first + mostTried; n++) {
    const next = start + n.toString().padStart(digits.length, "0");
    if (next.length > longestId) break;
    if (!isTaken(next)) return next;
  }
  throw new ArchitectureConflict(
    `Two new records are called ${id}, and no free ID follows it. Nothing was changed. Give one of them another ID in the design files, then run the command again.`,
  );
}
const mostTried = 1_000_000n,
  longestId = 120;

/** Decides each pair as chosen: "both" gives one of them its new ID on the
 * side it is of. One side alone means that the two are one record: the choice
 * is between its texts, as for any record both changed. Returns what to
 * compare from then on, the pairs without a choice, and the records both made
 * that say the same: nothing is asked for them. */
export function separateTwins(
  base: Digests,
  sides: Sides,
  answerOf: Choose<DesignAnswer>,
  isUsed: (id: string) => boolean,
) {
  const now = { ...sides },
    open: Twins[] = [],
    moved: MovedRecord[] = [];
  const { twins, same } = findTwins(base, sides, isUsed);
  for (const pair of twins) {
    const answer = answerOf(pair.path);
    if (!answer) open.push(pair);
    if (answer !== "both") continue;
    const side = now[pair.moves];
    moved.push({ ...pair, mentions: mentions(pair, base, side) });
    now[pair.moves] = moveRecord(
      side,
      pair,
      (path, digest) => digest !== base.get(path),
    );
  }
  return { sides: now, open, moved, same };
}

/** The records and documents a side changed whose text says an ID. */
function mentions({ path, name }: Move, base: Digests, side: OneSide) {
  const said = new RegExp(
    `(?<![\\w:-])${name.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`,
  );
  const says = (at: string) => {
    const text = side.textOf(at);
    if (at.startsWith("documents/")) return said.test(text);
    const { title, detail, acceptance, evidence } = JSON.parse(
      text,
    ) as PlanItem;
    return [title, detail, acceptance, evidence].some((one) => said.test(one));
  };
  return [...side.digests].flatMap(([at, digest]) =>
    digest !== base.get(at) &&
    at !== path &&
    (at.startsWith("documents/") || recordName(at) !== undefined) &&
    says(at)
      ? [changedName(at).replace(/^documents\//, "")]
      : [],
  );
}
