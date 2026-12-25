// SPDX-License-Identifier: MIT
// The latest saves of the plan, as Studio shows them.

/** Who saved: someone in Studio, an agent over MCP, the command line, or a
 * change made to the project's files outside all of them. Null when that is
 * not known: the save does not say, or came with an imported history. */
export type SavedBy = "studio" | "agent" | "command" | "files" | null;

export interface RecentSave {
  id: string;
  /** What the save called itself. */
  label: string;
  created: string;
  by: SavedBy;
  /** The records it added, changed or removed, the first few of each with
   * their title now (none once it is gone). A save that changed no record, or
   * one made before they were kept, has none. */
  records: {
    total: number;
    /** How many were "added", "changed" and "removed"; none of them, no key. */
    counts: Record<string, number>;
    first: { id: string; title: string | null; change: string }[];
  };
}
