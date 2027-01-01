// SPDX-License-Identifier: MIT
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import { shownItemState } from "../ui/state";

/** Where a state comes from, in a few words: from what judged it. */
export function whyShown(
  state: string,
  kind: string,
  shown: ShownState | undefined,
  /** The project's code was never read. */
  unread: boolean,
): string {
  const version = shown?.openIn ?? "the open version";
  switch (shown?.because) {
    case "ended":
      return `as ${shown.endedIn} finished it`;
    case "version":
      return state === "carried"
        ? `from ${version} to a later one`
        : state === "disabled"
          ? `left out of ${version}`
          : `in ${version}`;
    // That it was set by hand is no reason: who did is said in its place.
    case "status":
      return "";
    case "code":
      return state === "unverified"
        ? unread
          ? "its code has not been read yet"
          : "its code cannot be found or read"
        : "its linked code is there";
    case "same-code":
      return `its code is as it was when it was planned in ${version}`;
    case "satisfier":
      return ["planned", "open"].includes(state)
        ? "what is to satisfy it is not done"
        : kind === "question"
          ? "something decided or done answers it"
          : "what satisfies it is done";
    case "parts":
      return state === "planned"
        ? "not all its parts are done"
        : "its parts are done";
    case "nothing":
      return kind === "question"
        ? "nothing answers it yet"
        : "no code is linked yet";
    // Read a moment later, or of an earlier version.
    case undefined:
      return "";
  }
}

/** What to tell someone who gave it a status that did not change what it
 * shows. */
export const setInVain = (
  { status, kind }: { status: string; kind: string },
  shown: ShownState | undefined,
) =>
  shown?.setSince && shown.endedIn
    ? `Its own status, “${shownItemState(status, kind).word}”, is saved: it had the same when ${shown.endedIn} finished it. To work on it again, plan it in a new version.`
    : "";
