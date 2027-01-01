// SPDX-License-Identifier: MIT
import type { TicketPattern } from "./ticket-address.js";
import type { Saved } from "./plan-changes.js";
import type { ShownState } from "../architecture/plan-shown-state.js";
import type { WorkIssue } from "../architecture/work.js";
import type { AnsweredAbout } from "./answered-line.js";
import type { NamedRecord, RecordNext } from "./record-next.js";
// The list of the plan as Studio reads it: a page of one of its views, each
// record as one row whichever view it stands in.

/** Everything; what can be built now and what waits, in build order; what
 * is wrong; what is done. */
export const planListViews = ["all", "next", "attention", "built"] as const;
export type PlanListView = (typeof planListViews)[number];

/** The filters that do something in each view, beside the text, the kind, the
 * owner and the group. */
export const viewFilters: Record<
  PlanListView,
  {
    state?: true;
    conflicts?: true;
    withoutCheck?: true;
    withoutQuestions?: true;
  }
> = {
  all: { state: true, conflicts: true },
  next: { withoutQuestions: true },
  attention: { state: true, withoutCheck: true, withoutQuestions: true },
  built: { state: true, conflicts: true },
};
/** What an earlier version of the plan can be asked for: what was built or
 * next then is not kept. */
export const pastViews: readonly PlanListView[] = ["all", "attention"];

/** The version new work goes into; none is open before the first one. */
export interface OpenVersion {
  version: { id: string; title: string } | null;
}
/** The open version and how far it is; the last one, once none is open. */
export interface PlanListVersion {
  id: string;
  title: string;
  open: boolean;
  /** Its records, those dropped or carried to the next left out. */
  total: number;
  /** Built, or settled with no code. */
  done: number;
  /** With code that could not be checked. */
  unchecked: number;
  /** What is in it no longer. */
  dropped: number;
  carried: number;
  /** Optional ones left out of it. */
  leftOut: number;
}

/** What is next, by what it asks of whoever looks: these follow each other. */
export const nextSections = [
  "Waits for you",
  "You can begin",
  "To decide",
  "Not checked",
  "After others",
] as const;

/** How a record stands, all of it from one reading. */
export interface RecordInVersion {
  /** The open version; none is open without it. */
  version?: string;
  /** Its entry there, as a change names it; none for a record that is not in
   * it, or no longer. */
  place?: { version: string; group: string; entry: string };
  /** What kind of work it is, while it is outstanding there. */
  work?: "decide" | "implement" | "review" | "answer" | "design" | "evidence";
  /** What it cannot be built before, the first to build first. */
  waitsFor: NamedRecord[];
  /** All of them: a long list is not told in full. */
  waits: number;
  /** The open questions it waits for, also through others. */
  asks: NamedRecord[];
  /** How the records round it stand, by their IDs. */
  around: Record<string, Omit<SlateKind, "kind">>;
  /** Its own code and the plan have come apart. */
  drift?: true;
  /** Its state and where that comes from; not of an earlier plan. */
  shown?: ShownState;
  /** What to do with it next; not of an earlier plan. */
  next?: RecordNext;
  /** Of a decision or a risk that is open: what was answered about it. */
  answered?: AnsweredAbout;
  /** What the checks say about it. */
  issues: WorkIssue[];
  /** How the names of tickets become addresses here. */
  ticketPatterns: TicketPattern[];
}

/** What is wrong with a record, or what it waits for. */
export interface RowTrouble {
  /** The worst of it in a few words, for the row; empty where the name of its
   * section says it. */
  brief: string;
  /** How many other things there are. */
  more: number;
  /** Its code and the plan have come apart. */
  drift?: true;
  /** Only waiting, or waited for: nothing is wrong with it. */
  waits?: true;
  /** The question it waits for first, by its ID. */
  waitsForAnswer?: string;
}
/** What needs attention, by what it asks for: a person's word first, then what
 * is broken, what has come apart, what changed or was dropped under others,
 * and the rest. */
export const causeSorts = [
  "undecided",
  "broken",
  "differs",
  "changed",
  "dropped",
  "other",
] as const;
export type CauseSort = (typeof causeSorts)[number];
export interface AttentionCauses {
  lines: {
    /** The record to look at. */
    id: string;
    /** The record it is said of: the first, of several. */
    name: string;
    brief: string;
    /** How many other things there are with it. */
    more: number;
    /** How many records it is said of: more than one rest on what changed. */
    resting: number;
  }[];
  /** How many causes there are of each sort. */
  counts: Partial<Record<CauseSort, number>>;
}
/** One thing that happened, or that is to be done, with all that hangs on it. */
export interface CauseLine {
  /** What it comes from: the record or the part of a design that changed or was
   * dropped, else the record itself. */
  cause: string;
  name: string;
  brief: string;
  /** Of one that is to be decided: what somebody answered to a question about
   * it, in a sentence. */
  answered?: string;
  /** How many other things of this sort there are with it. */
  more: number;
  /** How many records it is said of. */
  resting: number;
  /** Who changed it last, where that is known. */
  changed?: Saved;
}
export interface CauseSection {
  sort: CauseSort;
  /** How many of them there are. */
  total: number;
  lines: CauseLine[];
}
/** What needs attention, each cause once. */
export interface PlanCauses {
  revision: string;
  sections: CauseSection[];
  /** Questions are no causes. The open ones stand in Talk; of the others, so
   * many rest on something that is another now, or is gone. */
  questions: { open: number; others: number };
  /** How many records do not say when they are done. */
  withoutCheck: number;
  /** How many records it is said of in all. */
  records: number;
  /** Why what the code says is not known. */
  unread?: string;
  /** The code has not been read yet. */
  noCode?: true;
}
/** A record that a cause is said of. */
export interface RestingRecord {
  id: string;
  name: string;
  state: string;
  /** What is said of it by this cause. */
  brief: string;
  /** It is still to be decided itself. */
  isUndecided?: true;
  /** What else it is connected with changed: whoever says that it still fits
   * says it of all of them, so one looks at them in the record. */
  also: string[];
  /** Another record has its ID: nothing can be said of one of them. */
  isTwice?: true;
  /** Since when what changed was not looked at, and as what it was seen then:
   * the same for two records where it said the same then. */
  since?: { revision: string; at: string; seen: string };
}
/** The records of one cause, a page of them. */
export interface CauseRecords {
  cause: string;
  /** The plan they are of: who says that they still fit says it of this. */
  revision: string;
  name: string;
  /** What became of it. */
  brief: string;
  /** Somebody can say of them that they still fit. */
  canFit: boolean;
  /** Why it was dropped, where that is said. */
  reason?: string;
  /** Who changed it last, where that is known. */
  changed?: Saved;
  total: number;
  items: RestingRecord[];
}
/** So many are said to fit in one save. */
export const mostFitting = 50;
/** What came of saying that records still fit: one save for all of them, or
 * why not, for each that is in the way, and then nothing was saved. */
export type StillFits =
  | { saved: string }
  | { refused: { id: string; why: string }[] };
/** The rows that stand under one name, one section after the other: a group of
 * the open version, or what is wrong with them. */
export interface PlanSection {
  /** Empty for the records of the version in no group, null for those that
   * are not in it. */
  name: string | null;
  /** The records of it that are listed. */
  rows: number;
  /** Those among them that the version counts, and how many of them are done:
   * that only of a group. */
  total: number;
  done?: number;
}
export interface PlanListRow {
  id: string;
  /** What its catalogue calls it, for a record that has no plan ID. */
  key?: string;
  name: string;
  kind: string;
  status: string;
  owner: string;
  /** Its group in the open version; empty for none. */
  group: string;
  /** What it is part of. */
  parent?: Pick<PlanListRow, "id" | "name" | "kind">;
  document: string;
  trouble?: RowTrouble;
  /** The open questions it cannot be built before, or its own. */
  waitsForAnswers?: string[];
  /** The file its code is in now: of the first that is linked. */
  code?: string;
  conflictOf?: string;
  /** How what it says begins. */
  gist?: string;
  /** The text uniquely names this record. */
  exact?: true;
}
/** How a record of the roof stands. */
export interface SlateKind {
  state: string;
  kind: string;
  /** Its code and the plan have come apart. */
  drift?: true;
  /** The questions it cannot be built before, by their IDs, also through
   * others it waits for; an open question is its own. */
  waitsForAnswers?: string[];
}
export interface SlateCount extends SlateKind {
  count: number;
}
export interface PlanSlate extends SlateKind {
  id: string;
  title: string;
}
/** A group of the open version. */
export interface PlanCourse {
  /** Empty for the records in no group. */
  name: string;
  total: number;
  done: number;
  counts: SlateCount[];
  /** Each of its records, in the plan's order; none where there are too many
   * in one of the groups to be told apart. */
  slates?: PlanSlate[];
}
export interface PlanRoof {
  courses: PlanCourse[];
  /** How many are done is not known then. */
  builtUnknown?: true;
  /** Groups beside these, with less to do. */
  others: number;
  /** Of the whole version, those groups too. */
  counts: SlateCount[];
}
export interface PlanList {
  revision: string;
  /** What the rows were read from: pages with another do not go together. */
  mark: string;
  view: PlanListView;
  total: number;
  offset: number;
  items: PlanListRow[];
  nextOffset: number | null;
  /** What the filters offer (all records only): owners by name, statuses in
   * the plan's order. */
  owners: [string, number][];
  statuses: string[];
  /** The open version's groups with their number of records. */
  groups: [string, number][];
  /** Why what the code says of the records is not known. */
  unread?: string;
  /** What is built is not known (`isBuiltKnown`). */
  builtUnknown?: true;
  /** Whether the code was never read: what it says is not known. */
  noCode?: true;
  /** How many questions are among them otherwise, where they are left out. */
  questions?: number;
  /** The open version, by whose groups they are. */
  sectionsOf?: { id: string; title: string };
  /** The rows by groups, in this order; none where they are not. */
  sections?: PlanSection[];
  /** Next: the open questions of the version that wait for somebody else, and
   * are not among them. Where one is all that is left, whom it waits for. */
  othersQuestions?: { count: number; waitsFor?: string };
  /** Next: how many of them one can begin with. */
  ready?: number;
  /** Next: the version they are of; none before the first. */
  version?: PlanListVersion;
  /** Next, where it was asked for: the version by its groups. */
  roof?: PlanRoof;
  /** Attention: records that do not say when they are done, which are not
   * among them. */
  withoutCheck?: number;
  /** Attention: how many records have code they were compared with. */
  compared?: number;
  /** Attention, where it was asked for: by its causes. */
  causes?: AttentionCauses;
}
