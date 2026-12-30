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

interface Saved {
  at: string;
  /** Who made the last of them. */
  by: SavedBy;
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
}
/** Many records that one save changed last. */
export interface ManyChanges extends Saved {
  is: "many";
  /** The save, to ask for its records by. */
  save: number;
  count: number;
  /** There are more than were counted. */
  isMore: boolean;
  titles: string[];
}
/** Saves in a row that changed no record: a document, a version. */
export interface OtherSaves extends Saved {
  is: "other";
  /** The newest of them. */
  save: number;
  count: number;
  labels: string[];
}
export type PlanChange = RecordChange | ManyChanges | OtherSaves;

/** How many records a time changed, each counted once. */
export type ChangeCounts = Record<ChangeKind, number> & {
  /** Only so many were looked at. */
  isMore: boolean;
};
export interface PlanChanges {
  counts?: ChangeCounts;
  items: PlanChange[];
  /** What records are called that others are connected with. */
  names: Record<string, string>;
  /** Where the next page begins. */
  next?: number;
  /** From when a record's changes are kept, where that is within the time. */
  keptFrom?: string;
}
