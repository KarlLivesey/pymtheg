// SPDX-License-Identifier: MIT
import { statusFromCode } from "../../../src/architecture/plan-status";
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import { shownState } from "../ui/state";

/** Why a record shows another state than the status it has, in a few words. */
export function whyShown(
  { kind, status }: { kind: string; status: string },
  state: string,
  shown: ShownState | undefined,
  /** Whether it has parts, by which a component is judged. */
  parts: boolean,
): string {
  if (state === status) return "as recorded";
  if (state === "unverified") return "its code cannot be found or read";
  if (shown?.endedIn) return `as ${shown.endedIn} finished it`;
  if (kind === "question")
    return state === "answered"
      ? "something accepted or built answers it"
      : "until something accepted or built answers it";
  if (kind === "component" && parts) return "from its parts";
  return statusFromCode(kind)
    ? "from its linked code"
    : "as the open version has it";
}

/** What to tell someone who gave it a status that did not change what it
 * shows. */
export const setInVain = (status: string, shown: ShownState | undefined) =>
  shown?.setSince && shown.endedIn
    ? `Its own status, “${shownState(status).word}”, is saved: it had the same when ${shown.endedIn} finished it. To work on it again, plan it in a new version.`
    : "";
