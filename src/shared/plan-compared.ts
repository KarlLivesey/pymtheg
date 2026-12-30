// SPDX-License-Identifier: MIT
// What is different between two versions of the plan, as Studio shows it: how
// much, and the first of it.

/** Of many the first, by their titles. */
export interface FirstOf {
  count: number;
  first: { id: string; title: string }[];
}
export interface DocumentChange {
  path: string;
  /** Where its changed region begins, and that region as it was and is. */
  startLine: number;
  before: string;
  after: string;
  truncated: boolean;
}
export interface PlanCompared {
  /** The version it was compared with. */
  previous: string;
  /** Absent where only the documents were asked for. */
  records?: { added: FirstOf; changed: FirstOf; removed: FirstOf };
  /** Those that somebody wrote: what Pymtheg keeps for itself is none. */
  documents: {
    /** New or different. */
    count: number;
    first: DocumentChange[];
    removed: { count: number; first: string[] };
  };
}
