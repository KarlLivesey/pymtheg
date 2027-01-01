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
  links: readonly {
    id: string;
    name: string;
    /** Where it is now, if it was found. */
    path: string;
    state: string;
    recordChanged: boolean;
  }[];
  /** Whether the project's code was ever read. */
  codeRead: boolean;
  issues: readonly WorkIssue[];
  /** Only its parts build it: its own code does not count. */
  partsOnly: boolean;
  /** Its parts still to do in the open version, those not done that are none
   * of its work, and whether it has any that count. */
  openParts: readonly NamedRecord[];
  otherParts: readonly NamedRecord[];
  hasParts: boolean;
  liveParts: boolean;
  /** Why it is out of a version, where somebody said so. */
  reasonIn: (version: string) => string | undefined;
  /** The other record of a connection. */
  named: (id: string) => NamedRecord;
}

export const doneStates: ReadonlySet<string> = new Set([
  "built",
  "answered",
  "decided",
  ...settledStatuses,
]);
const told = 3;
const connectionIs: Partial<
  Record<WorkIssue["kind"], "changed" | "moved" | "renamed">
> = {
  "changed-target": "changed",
  "moved-target": "moved",
  "retitled-target": "renamed",
};

export function recordNext(facts: RecordFacts): RecordNext {
  const { kind, status, shown, version, links, issues } = facts;
  const { state } = shown;
  const by = shown.endedIn ?? shown.openIn;
  // What was taken out of the work asks for none, whatever else is said.
  if (state === "superseded") return { do: "nothing", why: "superseded" };
  const reason = by && facts.reasonIn(by),
    out = { version: by, ...(reason ? { reason } : {}) };
  if (state === "dropped" || state === "carried")
    return { do: "nothing", why: state, ...out };
  if (state === "disabled") return { do: "nothing", why: "left-out", ...out };
  if (facts.waits) return { do: "wait" };

  const linked = (
    does: Extract<RecordNext, { code: string }>["do"],
    is: (link: RecordFacts["links"][number]) => boolean,
  ): RecordNext | undefined => {
    const found = links.filter(is);
    const first = found[0];
    if (!first) return undefined;
    const said = { link: first.id, code: first.name, more: found.length - 1 };
    return does === "moved-code"
      ? { do: does, to: first.path, ...said }
      : { do: does, ...said };
  };
  const inState = (state: string) => (link: { state: string }) =>
    link.state === state;
  const code =
    (facts.codeRead ? undefined : linked("read-code", () => true)) ??
    linked("relink", inState("missing")) ??
    linked("tell-apart", inState("ambiguous")) ??
    linked("check-code", inState("unverifiable")) ??
    linked("look-at-code", inState("changed")) ??
    linked("moved-code", inState("moved"));
  if (code) return code;

  const first = (parts: readonly NamedRecord[]) => ({
    parts: parts.slice(0, told),
    more: Math.max(0, parts.length - told),
  });
  const parts = (): RecordNext | undefined =>
    facts.openParts.length
      ? { do: "parts", ...first(facts.openParts) }
      : undefined;
  /** What only parts make, or parts may make. */
  const byParts = (): RecordNext =>
    parts() ??
    (facts.otherParts.length && version !== undefined
      ? { do: "plan-parts", ...first(facts.otherParts), version }
      : facts.hasParts && !facts.liveParts
        ? { do: "no-parts-left" }
        : { do: facts.partsOnly ? "add-parts" : "describe" });
  const owner =
    facts.owner && facts.owner !== "unassigned" ? facts.owner : undefined;
  const { work } = facts;
  // Code that counts and changed since would have built it.
  if (
    (work === "design" || work === "evidence" || work === "implement") &&
    links.length &&
    !facts.partsOnly &&
    version !== undefined
  )
    return { do: "change-code", owner, version };
  switch (work) {
    case "decide":
      return { do: "decide", again: facts.reworded };
    case "review":
      return { do: "settle" };
    case "answer":
      return { do: "answer" };
    case "evidence":
      return { do: "evidence" };
    case "design":
      return byParts();
    case "implement":
      return facts.partsOnly ? byParts() : { do: "build", owner };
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
  const connections = issues.filter(
    ({ kind, target }) => target !== undefined && connectionIs[kind],
  );
  if (connections[0])
    return {
      do: "look-at-connections",
      first: facts.named(connections[0].target!),
      how: connectionIs[connections[0].kind]!,
      more: new Set(connections.map(({ target }) => target)).size - 1,
    };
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
