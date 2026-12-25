// SPDX-License-Identifier: MIT
// The latest saves of the plan, as Studio shows them.

/** Who saved: someone in Studio, an agent over MCP, the command line, or a
 * change made to the project's files outside all of them. Null when what the
 * save says of itself tells none of these. */
export type SavedBy = "studio" | "agent" | "command" | "files" | null;

export interface RecentSave {
  id: string;
  /** What the save called itself. */
  label: string;
  created: string;
  by: SavedBy;
  /** The records it added, changed or removed, the first few with their
   * title now (none once it is gone). A save that changed no record, or one
   * made before they were kept, has none. */
  records: {
    total: number;
    /** What happened to every one of them ("added"), or null when it was not
     * the same for all. */
    change: string | null;
    first: { id: string; title: string | null; change: string }[];
  };
}
