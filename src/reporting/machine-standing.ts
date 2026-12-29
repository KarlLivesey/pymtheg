// SPDX-License-Identifier: MIT
// How one machine stands after a run: whether its rules can be broken, and how
// far its states were tried. No word is stronger than what the run did.
import type { AnalysisResult, Report } from "./report.js";
import { isBroken, isUnproven } from "./standing.js";
import { isBehaviourSearch, uncheckedMachines } from "./status.js";
import { capital, few, many } from "../shared/project-sentence.js";

export interface MachineStanding {
  /** What can be broken, by how many there are. */
  broken?: string;
  /** What else is known, sentence by sentence. */
  rest: string;
  /** The rules that held in every state, by their property. */
  held: ReadonlySet<string>;
}

/** It held wherever the machine can come to: shown before the search, or
 * tried in every state. Samples say nothing of the states they left out. */
const heldEverywhere = (one: AnalysisResult) =>
  one.completion === "complete" &&
  (one.outcome === "established" ||
    (one.outcome === "no_counterexample" && one.exhaustive === true));

function howFar(search: AnalysisResult): string {
  const { distinctStates, samples } = search.measurements;
  if (search.exhaustive)
    return distinctStates === 1
      ? "Tried in the one state it can be in."
      : `Tried in ${distinctStates ? `all ${many(distinctStates, "state", "states")}` : "every state"} it can be in.`;
  if (search.method === "simulation")
    return `Tried in ${samples ? many(samples, "sample", "samples") : "samples"}, not in every state.`;
  return distinctStates
    ? `Tried in ${many(distinctStates, "state", "states")}, but not in all.`
    : "Not all of its states were tried.";
}

/** Null where the report says nothing of how it behaves. */
export function machineStanding(
  report: Report,
  machine: string,
): MachineStanding | null {
  const own = report.results.filter(({ propertyId }) =>
    propertyId.startsWith(`${machine}/`),
  );
  const search = own.find(isBehaviourSearch);
  if (!search)
    return uncheckedMachines(report, [machine]).length
      ? { rest: "Its states have not been tried.", held: new Set() }
      : null;
  const rules = own.filter(({ propertyId }) =>
    ["invariant", "eventually"].some((kind) =>
      propertyId.startsWith(`${machine}/${kind}/`),
    ),
  );
  const broken = rules.filter(isBroken).length,
    open = rules.filter(isUnproven).length,
    held = rules.filter(heldEverywhere);
  const said = [
    rules.length > 0 &&
      broken + open === 0 &&
      (held.length < rules.length
        ? "No rule was broken."
        : rules.length === 1
          ? "Its rule held."
          : "Every rule held."),
    howFar(search),
    open > 0 && `${capital(few(open, "rule is", "rules are"))} still open.`,
  ];
  return {
    ...(broken && {
      broken: `${capital(few(broken, "rule", "rules"))} can be broken.`,
    }),
    rest: said.filter(Boolean).join(" "),
    held: new Set(held.map(({ propertyId }) => propertyId)),
  };
}
