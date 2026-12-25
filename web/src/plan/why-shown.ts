// SPDX-License-Identifier: MIT
import { statusFromCode } from "../../../src/architecture/plan-status";

/** Why a record shows another state than the status it has. */
export function whyShown(
  kind: string,
  state: string,
  endedIn: string | undefined,
) {
  if (endedIn)
    return `as ${endedIn} finished it. To work on it again, plan it in a new version.`;
  if (kind === "question")
    return state === "answered"
      ? "as something accepted or built answers it."
      : "until something accepted or built answers it.";
  return statusFromCode(kind)
    ? "from its linked code."
    : "as the open version has it.";
}
