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

/** Below this there is no room for the tools beside a text one types in. */
const lowBelow = 520;

/** One types where there is little height: the keyboard of a phone has the
 * rest, or the phone lies on its side. The name and Save stay then, and what
 * one needs next is in the last line. A real keyboard takes no height, and
 * beside the results nothing gives way. */
export const isTyping = (seen: {
  width: number;
  height: number;
  hasTextFocus: boolean;
}): boolean =>
  seen.hasTextFocus &&
  designsLayout(seen.width).sides === "one" &&
  seen.height < lowBelow;

/** The text of a design, or its blocks. */
export type Form = "text" | "blocks";

/** Where one is in Designs, as a whole. */
export interface DesignPlace {
  /** The one that is seen, where they take turns. */
  side: Side;
  /** Of the results: the findings, the trace and the others. */
  view: string;
  form: Form;
}

/** What is seen of a design. Where there is room for both, the results stand
 * beside the text; the steps have all of it until one asks for the results. */
export const sideSeen = (
  { side, form }: DesignPlace,
  { sides }: DesignsLayout,
): Side | "both" =>
  sides === "one" || (form === "blocks" && side === "text") ? side : "both";

/** What lies over a design, one at a time: on a phone its actions or the list
 * of all, anywhere the blocks one can add to the text or what goes in and comes
 * back. */
export const overs = ["actions", "list", "block", "interface"] as const;
export type Over = (typeof overs)[number];

/** What of it is open: only what its place in sight has. A modal in a hidden
 * place would hold everything and could not be seen. */
export function openOver(
  over: Over | null,
  { sides, list }: DesignsLayout,
  { side, form }: DesignPlace,
): Over | null {
  const isThere =
    over === "actions" || over === "list"
      ? list === "behind"
      : form === "text" && (sides === "both" || side === "text");
  return isThere ? over : null;
}

/** What is asked for. Each names all that has to be there for it, so that
 * nobody can show a line and leave the results in front of it. */
export type PlaceAsked =
  /** The results, at what they were. */
  | "results"
  /** A view of them: also how a design stands, which is its findings. */
  | { view: string }
  /** A line of the text: Go to line, a definition, a source link, a declaration
   * from the plan, the map or the search. Beside the results the blocks show it
   * too. */
  | "line"
  | "text"
  | "blocks"
  /** A new design, which is to be written. */
  | "new-design"
  /** What is seen once one goes there: the side stays. A check that ends, a
   * form that was applied. */
  | { behind: { view?: string; form?: Form } }
  /** As it was: Back, an address, the last session. */
  | { was: Partial<DesignPlace> }
  /** The window became too narrow for both. */
  | { narrowed: { isFindingOpen: boolean; hadFocus: Side | null } };

/** Where one is then. What is not asked for here leaves it as it is: another
 * design from the list, going back to Designs, the next finding (F8). */
export function placeAfter(
  now: DesignPlace,
  asked: PlaceAsked,
  sides: DesignsLayout["sides"],
): DesignPlace {
  switch (asked) {
    case "results":
      return { ...now, side: "results" };
    case "line":
      return {
        ...now,
        // Who has the results open beside the steps goes on with them.
        side: sides === "both" && now.form === "blocks" ? now.side : "text",
        form: sides === "one" ? "text" : now.form,
      };
    case "text":
    case "blocks":
      return { ...now, side: "text", form: asked };
    case "new-design":
      return { ...now, side: "text", view: "findings" };
  }
  if ("view" in asked) return { ...now, side: "results", view: asked.view };
  if ("behind" in asked || "was" in asked) {
    const next = { ...now, ...("was" in asked ? asked.was : asked.behind) };
    // The steps begin alone, however one comes to them; where the two take
    // turns, the one that is seen stays.
    const isNew = next.form === "blocks" && now.form !== "blocks";
    const isSaid = "was" in asked && asked.was.side !== undefined;
    return isNew && !isSaid && sides === "both"
      ? { ...next, side: "text" }
      : next;
  }
  // Who was at the steps alone stays there: no results were to be seen.
  if (now.form === "blocks" && now.side === "text") return now;
  const { isFindingOpen, hadFocus } = asked.narrowed;
  // Who reads a finding goes on with it, wherever the focus was.
  return { ...now, side: isFindingOpen ? "results" : (hadFocus ?? "results") };
}
