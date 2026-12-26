// SPDX-License-Identifier: MIT
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import type { WorkIssue } from "../../../src/architecture/work";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import { shownState } from "../ui/state";

/** Where a state comes from, in a few words: from what judged it. */
export function whyShown(
  state: string,
  kind: string,
  shown: ShownState | undefined,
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
    case "status":
      return "as recorded";
    case "code":
      return state === "unverified"
        ? "its code cannot be found or read"
        : "its linked code is there";
    case "same-code":
      return `its code is as it was when ${version} began`;
    case "satisfier":
      return ["planned", "open"].includes(state)
        ? "what is to satisfy it is not done"
        : kind === "question"
          ? "something accepted or built answers it"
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

export interface NextStep {
  text: string;
  /** It waits for these: they are told by name, in its place. */
  waits?: true;
  /** What is wrong is what to do next: that stands out, and nothing else. */
  about?: "code" | "issue";
}
/** The one thing to do next with a record, by the rule of Next; what is
 * wrong with it where that has nothing for it. */
export function nextStep({
  kind,
  state,
  shown,
  inVersion,
  issues,
  parts,
  reworded,
}: {
  kind: string;
  state: string;
  shown: ShownState | undefined;
  inVersion: RecordInVersion;
  issues: readonly WorkIssue[];
  parts: boolean;
  /** A decision whose wording changed after it was accepted. */
  reworded: boolean;
}): NextStep {
  const { version, work, waits } = inVersion;
  if (waits) return { text: "Waits for", waits: true };
  const codeGone = state === "unverified";
  if (codeGone)
    return {
      text: "Its code is gone or cannot be read: link what took its place, or remove the link.",
      about: "code",
    };
  switch (work) {
    case "decide":
      return {
        text: reworded
          ? "Its wording changed: read it, and accept it again."
          : "Decide it: accept it, or replace it.",
      };
    case "review":
      return { text: "Say how it stands: accept it once it is settled." };
    case "answer":
      return {
        text: "Answer it: link a decision or record that satisfies it.",
      };
    case "evidence":
      return { text: "Add the evidence, or link the code that gives it." };
    case "design":
      return {
        text: parts
          ? "Finish its parts."
          : "Say what belongs to it, or link its code.",
      };
    case "implement":
      return {
        text:
          shown?.because === "same-code"
            ? `Change its code: it is as it was when ${version ?? "the version"} began.`
            : "Build it, then link its code.",
      };
    case undefined:
  }
  const wrong = issues[0]?.kind;
  if (wrong === "linked-code")
    return {
      text: "Its code changed: look at it, and say whether it still fits.",
      about: "code",
    };
  if (wrong === "plan-drift")
    return {
      text: "Code and plan differ: change the one or the other.",
      about: "issue",
    };
  if (
    issues.some(({ kind }) =>
      ["changed-target", "moved-target", "retitled-target"].includes(kind),
    )
  )
    return {
      text: "What it is connected with changed: look, and say whether it still fits.",
    };
  switch (state) {
    case "superseded":
      return { text: "Nothing to do: it has been replaced." };
    case "dropped":
      return {
        text: `Nothing to do: dropped from ${version ?? "the version"}.`,
      };
    case "carried":
      return { text: "Nothing to do now: a later version has it." };
    case "disabled":
      return {
        text: `Nothing to do: left out of ${version ?? "the version"}.`,
      };
    case "built":
    case "accepted":
    case "answered":
    case "implemented":
    case "reviewed":
      return {
        text: issues.some(({ kind }) => kind !== "missing-criteria")
          ? "Done. What needs attention stands below."
          : "Nothing to do: it is done.",
      };
  }
  return kind === "decision"
    ? { text: "Decide it: accept it, or replace it." }
    : kind === "question"
      ? { text: "Answer it: link a decision or record that satisfies it." }
      : {
          text: version
            ? `Not in ${version} yet: plan it there to work on it.`
            : "No version is open: start one to work on it.",
        };
}

/** What to tell someone who gave it a status that did not change what it
 * shows. */
export const setInVain = (status: string, shown: ShownState | undefined) =>
  shown?.setSince && shown.endedIn
    ? `Its own status, “${shownState(status).word}”, is saved: it had the same when ${shown.endedIn} finished it. To work on it again, plan it in a new version.`
    : "";
