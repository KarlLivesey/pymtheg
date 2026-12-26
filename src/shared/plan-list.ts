// SPDX-License-Identifier: MIT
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
  { state?: true; conflicts?: true; withoutCheck?: true }
> = {
  all: { state: true, conflicts: true },
  next: {},
  attention: { state: true, withoutCheck: true },
  built: { state: true, conflicts: true },
};
/** What an earlier version of the plan can be asked for: what was built or
 * next then is not kept. */
export const pastViews: readonly PlanListView[] = ["all", "attention"];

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

/** How a record stands in the open version's work, by the rule of Next. */
export interface RecordInVersion {
  /** The open version; none is open without it. */
  version?: string;
  /** What is to be done with it, while it is outstanding there. */
  work?: "decide" | "implement" | "review" | "answer" | "design" | "evidence";
  /** What it cannot be built before, the first to build first. */
  waitsFor: { id: string; name: string }[];
  /** All of them: a long list is not told in full. */
  waits: number;
}

/** What is wrong with a record, or what it waits for. */
export interface RowTrouble {
  /** The worst of it in a few words, for the row. */
  brief: string;
  /** How many other things there are. */
  more: number;
  /** Its code and the plan have come apart. */
  drift?: true;
  /** Only waiting, or waited for: nothing is wrong with it. */
  waits?: true;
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
  document: string;
  trouble?: RowTrouble;
  conflictOf?: string;
  /** How what it says begins. */
  gist?: string;
  /** The text uniquely names this record. */
  exact?: true;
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
  /** Whether the code was never read: what it says is not known. */
  noCode?: true;
  /** Next: how many of them wait for nothing. */
  ready?: number;
  /** Next: the version they are of; none before the first. */
  version?: PlanListVersion;
  /** Attention: records that do not say when they are done, which are not
   * among them. */
  withoutCheck?: number;
  /** Attention: how many records have code they were compared with. */
  compared?: number;
}
