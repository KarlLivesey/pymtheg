// SPDX-License-Identifier: MIT
// The map of the plan as Studio reads it: all its records laid by what they
// belong to, and what goes with one of them.
import type { SlateCount, SlateKind } from "./plan-list.js";

export interface MapSlate extends SlateKind {
  /** Its entity's ID; of a record there twice, that of the one definition. */
  id: string;
  title: string;
  /** How many others it goes with. */
  ties: number;
  /** Its ID is there twice: nothing can lead to it. */
  conflict?: true;
}
/** What the records of a course have in common. */
export type CourseOf =
  /** The group they are in, in the open version. */
  | "group"
  /** The record that they are all part of. */
  | "part"
  /** In the open version, and neither of the two. */
  | "ungrouped"
  /** Nothing: with a version open they are not in it. */
  | "loose"
  /** What the design files declare: no part of the plan. */
  | "files";
export interface MapCourse {
  /** The same as long as the plan has it. */
  id: string;
  of: CourseOf;
  /** Its records are in the open version. A record can have parts in it and
   * others that are not: they are two courses. */
  isOpen?: true;
  /** The record that all are part of. */
  record?: string;
  name: string;
  total: number;
  done: number;
  counts: SlateCount[];
  /** All of its records in the plan's order; of a plan that is too large to
   * send, only those that the most others go with. */
  slates: MapSlate[];
}
export interface PlanMap {
  /** The open version: what is in it comes first. */
  version?: { id: string; title: string };
  courses: MapCourse[];
  /** Courses beside these. */
  others: number;
  total: number;
  /** Which are built is not known: the code was not read. */
  builtUnknown?: true;
  /** Why it is not known where code and plan have come apart. */
  unread?: string;
}
/** How a record goes with the chosen one, the closest way first. */
export const tieKinds = [
  /** The chosen one waits for it. */
  "needs",
  /** It waits for the chosen one. */
  "neededBy",
  /** Connected without waiting, either way. */
  "linked",
  /** The one is part of the other. */
  "family",
] as const;
export type TieKind = (typeof tieKinds)[number];
export interface MapTie extends MapSlate {
  course: string;
  how: TieKind;
}
export interface MapTies {
  id: string;
  title: string;
  course: string;
  /** How it stands itself; the design files do not say. */
  own?: SlateKind;
  /** Of each kind the first in the plan's order. */
  ties: MapTie[];
  /** All of each kind. */
  counts: Record<TieKind, number>;
  /** Where they are and it is: a large plan's map has not all its courses. */
  courses: Omit<MapCourse, "slates" | "counts">[];
}
