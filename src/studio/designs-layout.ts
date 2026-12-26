// SPDX-License-Identifier: MIT
// Designs on a window of any width: what stands beside what, and, where the
// text and the results take turns, which of them comes. No screen is needed for
// it: the page asks here, and says the answer to its stylesheet.

export type Side = "results" | "text";

export interface DesignsLayout {
  /** The text and the results stand side by side, or one of them at a time. */
  sides: "both" | "one";
  /** The list of the designs stands beside them, or behind the name of the
   * open one, on a screen of its own. */
  list: "beside" | "behind";
}

/** From here on there is room for both sides, and from here for the list. */
const bothFrom = 921,
  listFrom = 701;

export const designsLayout = (width: number): DesignsLayout => ({
  sides: width >= bothFrom ? "both" : "one",
  list: width >= listFrom ? "beside" : "behind",
});

/** What was asked for that only one side can answer. */
export type SideAsked =
  /** How a design stands: from Home, a report opened, or the first time. */
  | "standing"
  /** A view of a run: Trace, Evidence, Compare and the others. */
  | "view"
  /** A line of the text: Go to line, a definition, a reference, a source link,
   * a declaration from the plan, the map or the search. */
  | "line"
  /** A new design, which is to be written. */
  | "new-design"
  /** The window became too narrow for both. */
  | { narrowed: { isFindingOpen: boolean; hadFocus: Side | null } };

/** The side that comes. All that is not asked for here leaves the one there
 * is: another design from the list, going back to Designs, the next finding
 * (F8), Blocks, a form that was applied, a check and its end. */
export function sideFor(asked: SideAsked): Side {
  switch (asked) {
    case "standing":
    case "view":
      return "results";
    case "line":
    case "new-design":
      return "text";
    default: {
      const { isFindingOpen, hadFocus } = asked.narrowed;
      // Who reads a finding goes on with it, wherever the focus was.
      return isFindingOpen ? "results" : (hadFocus ?? "results");
    }
  }
}
