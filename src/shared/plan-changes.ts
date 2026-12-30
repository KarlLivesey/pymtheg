// SPDX-License-Identifier: MIT
// What changed in the plan in a time, as Studio's history shows it: a line for
// each record, by its last change, with what it was before that time and is
// after it.
import type { SavedBy } from "./recent-saves.js";

/** What the time did to a record, whatever happened in between. */
export type ChangeKind =
  | "new"
  | "changed"
  /** Changed, and as it was again. */
  | "back"
  | "gone"
  /** Written down and taken out again. */
  | "passed";

export interface Saved {
  at: string;
  /** Who made the last of them. */
  by: SavedBy;
  /** The agent's program, by the name it gave itself, where it did. */
  agent?: string;
}
export interface RecordChange extends Saved {
  is: "record";
  /** The record's ID in the plan. */
  id: string;
  title: string;
  change: ChangeKind;
  /** In how many saves. */
  times: number;
  /** The record before the time and now, as they were saved. `was` is none
   * where it was not kept; both are none where they are too long to send. */
  was?: unknown;
  now?: unknown;
  /** What was settled in that time, where it is a question. */
  answer?: { title: string; by: string };
  /** Else how often something was said to it, which settled nothing anew. */
  said?: number;
  /** The ID it had until this change gave it the one it has. What was kept
   * under that is told with it, but where it is "new": there it is not known. */
  hadId?: string;
}
/** One save's change of a record. */
export interface RecordStep extends RecordChange {
  /** The plan as that save left it, and as it was before. */
  revision: string;
  before?: string;
}
/** What happened to one record. */
export interface RecordHistory {
  /** Asked of a version that the plan of today did not come from. */
  isNotKnown?: true;
  /** What the time did to it; none where it did nothing. */
  change?: RecordChange;
  /** Who wrote it down and when, where it is new in that time. */
  made?: Saved;
  /** The plan as it was before the first change of that time, where it is known
   * which one that was, and the ID it had there, where that is another one. */
  before?: string;
  idBefore?: string;
  /** Asked of an earlier version: the ID it has by now, where that is another
   * one. */
  idNow?: string;
  /** Every change of it, the newest first. */
  steps: RecordStep[];
  names: Record<string, string>;
  /** Where the next page of them begins. */
  next?: number;
}
/** What taking the plan to another of its versions would do to its records, by
 * comparing the two. */
export interface TakenBack {
  /** The current version that this is told of: to go there is asked with it. */
  active: string;
  /** How many would be as they are there, and how many come back. */
  changed: number;
  back: number;
  /** Those that would be gone, the first of them by name. */
  gone: { count: number; first: { id: string; title: string }[] };
  /** How many documents that somebody wrote would be others, or gone. */
  documents: number;
  /** Those that would be gone and cannot, as the open version plans them or
   * code is linked to them: while there are any it is refused. */
  inUse: { id: string; title: string }[];
}
/** Many records that one save changed last. */
export interface ManyChanges extends Saved {
  is: "many";
  /** The save, to ask for its records by. */
  save: number;
  count: number;
  /** There are more than were counted. */
  isMore: boolean;
  first: { id: string; title: string }[];
}
/** Saves in a row that changed no record: a document, a version. */
export interface OtherSaves extends Saved {
  is: "other";
  /** The newest of them. */
  save: number;
  /** All of them, the newest first. */
  saves: OneSave[];
}
export interface OneSave {
  label: string;
  at: string;
  /** The plan as this save left it, and the version that it changed, where that
   * was recorded. */
  revision: string;
  before?: string;
}
export type PlanChange = RecordChange | ManyChanges | OtherSaves;

/** How many records a time changed, each counted once. */
export type ChangeCounts = Record<ChangeKind, number> & {
  /** Only so many were looked at. */
  isMore: boolean;
};
export interface NotKept {
  keptFrom?: string;
  /** The last save of which it is not known: a later page can know less than the
   * first one did, where saves were taken out meanwhile. */
  lost: number;
}
export interface PlanChanges {
  counts?: ChangeCounts;
  /** The first records of the time, where only those were asked for. */
  first?: { id: string; title: string }[];
  items: PlanChange[];
  /** What records are called that others are connected with. */
  names: Record<string, string>;
  /** Where the next page begins. */
  next?: number;
  /** The newest save that is told of: the pages after this one, and what is
   * opened in it, say it along, so that nothing moves between them. */
  upTo: number;
  /** Not all of the time is known: what a save changed was not kept, came from
   * another checkout or was taken out. From when it is, if from any. */
  notKept?: NotKept;
}
