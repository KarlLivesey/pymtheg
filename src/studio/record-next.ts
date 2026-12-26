// SPDX-License-Identifier: MIT
/** What to do next with a record, by the rule of Next, from what was read of
 * it: how it stands and why, its code links, what the checks say, its parts
 * and what it waits for. */
import {
  settledStatuses,
  statusSettled,
} from "../architecture/plan-progress.js";
import type { ShownState } from "../architecture/plan-shown-state.js";
import type { WorkIssue } from "../architecture/work.js";
import type { RecordInVersion } from "../shared/plan-list.js";
import type { NamedRecord, RecordNext } from "../shared/record-next.js";

export interface RecordFacts {
  kind: string;
  /** Its own status, and whether the wording of a decision changed since it
   * was accepted. */
  status: string;
  reworded: boolean;
  owner: string;
  shown: ShownState;
  version: string | undefined;
  work: RecordInVersion["work"];
  waits: number;
  /** As its page lists them. */
  links: readonly { name: string; state: string; recordChanged: boolean }[];
  /** Whether the project's code was ever read. */
  codeRead: boolean;
  issues: readonly WorkIssue[];
  /** Its parts still to build in the open version, and whether it has any
   * that count. */
  openParts: readonly NamedRecord[];
  hasParts: boolean;
  liveParts: boolean;
}

const doneStates = new Set(["built", "answered", ...settledStatuses]);
const told = 3;
const inThePage = new Set<WorkIssue["kind"]>([
  "changed-target",
  "moved-target",
  "retitled-target",
]);

export function recordNext(facts: RecordFacts): RecordNext {
  const { kind, status, shown, version, links, issues } = facts;
  const { state } = shown;
  const by = shown.endedIn ?? shown.openIn;
  // What was taken out of the work asks for none, whatever else is said.
  if (state === "superseded") return { do: "nothing", why: "superseded" };
  if (state === "dropped" || state === "carried")
    return { do: "nothing", why: state, version: by };
  if (state === "disabled")
    return { do: "nothing", why: "left-out", version: by };
  if (facts.waits) return { do: "wait" };

  const linked = (
    does: Extract<RecordNext, { code: string }>["do"],
    is: (link: RecordFacts["links"][number]) => boolean,
  ): RecordNext | undefined => {
    const found = links.filter(is);
    return found.length
      ? { do: does, code: found[0]!.name, more: found.length - 1 }
      : undefined;
  };
  const inState =
    (...states: string[]) =>
    (link: { state: string }) =>
      states.includes(link.state);
  const code =
    (facts.codeRead ? undefined : linked("read-code", () => true)) ??
    linked("relink", inState("missing")) ??
    linked("tell-apart", inState("ambiguous")) ??
    linked("check-code", inState("unverifiable")) ??
    linked("look-at-code", inState("changed", "moved"));
  if (code) return code;

  const parts = (): RecordNext | undefined =>
    facts.openParts.length
      ? {
          do: "parts",
          parts: facts.openParts.slice(0, told),
          more: Math.max(0, facts.openParts.length - told),
        }
      : undefined;
  const owner =
    facts.owner && facts.owner !== "unassigned" ? facts.owner : undefined;
  switch (facts.work) {
    case "decide":
      return { do: "decide", again: facts.reworded };
    case "review":
      return { do: "settle" };
    case "answer":
      return { do: "answer" };
    case "evidence":
      return { do: "evidence" };
    case "design":
      return (
        parts() ??
        (facts.hasParts && !facts.liveParts
          ? { do: "no-parts-left" }
          : { do: "describe" })
      );
    case "implement":
      return shown.because === "same-code" && version !== undefined
        ? { do: "change-code", owner, version }
        : { do: "build", owner };
    case undefined:
  }
  const added = parts();
  if (added) return added;
  const drift = issues.filter((issue) => issue.kind === "plan-drift");
  if (drift[0])
    return {
      do: "differs",
      how: drift[0].message,
      more: (drift[0].kindTotal && drift.length === 1 ? 1 : drift.length) - 1,
    };
  const reviewed = linked("still-fits", ({ recordChanged }) => recordChanged);
  if (reviewed) return reviewed;
  const connections = new Set(
    issues.filter((i) => inThePage.has(i.kind)).map((i) => i.target),
  );
  if (connections.size)
    return { do: "look-at-connections", count: connections.size };
  if (statusSettled.has(kind) && !settledStatuses.has(status))
    return kind === "decision"
      ? { do: "decide", again: facts.reworded }
      : { do: "settle" };
  if (doneStates.has(state)) return { do: "nothing", why: "done" };
  if (kind === "question") return { do: "answer" };
  return version === undefined
    ? { do: "start-version" }
    : { do: "plan", version };
}
