// SPDX-License-Identifier: MIT
// What is different between two versions of the plan, as Studio shows it: how
// much, and the first of it.

/** Of many the first, by their titles. */
export interface FirstOf {
  count: number;
  first: ComparedRecord[];
}
export interface ComparedRecord {
  id: string;
  title: string;
  /** The record in the one it is compared with and in this one, where it is
   * there: of the first few alone, and of none that is too long to send. */
  was?: unknown;
  now?: unknown;
}
export interface DocumentChange {
  path: string;
  /** The version it is compared with has none there. */
  isNew: boolean;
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
  records?: {
    added: FirstOf;
    changed: FirstOf;
    removed: FirstOf;
    /** What records are called that those are part of or connected with, in
     * the one it is compared with and in this one. */
    names: { was: Record<string, string>; now: Record<string, string> };
  };
  /** Those that somebody wrote: what Pymtheg keeps for itself is none. */
  documents: {
    /** New or different. */
    count: number;
    first: DocumentChange[];
    removed: { count: number; first: string[] };
  };
}
