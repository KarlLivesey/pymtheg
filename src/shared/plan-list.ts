// SPDX-License-Identifier: MIT
// The list of the plan as Studio reads it: a page of one of its views, each
// record as one row whichever view it stands in.

/** Everything; what can be built now and what waits, in build order; what
 * is wrong; what is done. */
export const planListViews = ["all", "next", "attention", "built"] as const;
export type PlanListView = (typeof planListViews)[number];

/** What is wrong with a record, or what it waits for. */
export interface RowTrouble {
  /** In a few words, for the row. */
  brief: string;
  /** How many other things there are. */
  more: number;
  /** Its code and the plan have come apart. */
  drift?: true;
  /** Only waiting: nothing is wrong with it. */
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
  /** Next: how many of them wait for nothing. */
  ready?: number;
  /** Attention: records that do not say when they are done, which are not
   * among them. */
  withoutCheck?: number;
}
