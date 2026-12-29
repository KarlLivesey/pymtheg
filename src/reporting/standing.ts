// SPDX-License-Identifier: MIT
// How a design stands after a run, in few words: what is wrong, what is worth
// a look, what is not proven, and how far the rest was tried. No word here is
// stronger than what the run did.
import type { AnalysisResult, Report } from "./report.js";
import { few } from "../shared/project-sentence.js";
import { uncheckedMachines } from "./status.js";

export interface Standing {
  /** Errors, and properties a run showed to be broken. */
  faults: number;
  /** What else it found, and what among that cannot be tried out yet. */
  looks: number;
  notTried: readonly string[];
  /** Properties it was asked for and could not settle. */
  unproven: number;
  /** Machines it read without trying their events or invariants. */
  untried: readonly string[];
  /** How the settled properties were settled, by the weakest of them:
   * derived from the design, by trying every state, or by samples alone.
   * `stopped`: the run came to no end; `nothing`: there was no property. */
  by: "derivation" | "every-state" | "samples" | "stopped" | "nothing";
  samples: number;
  /** What the design itself states (a budget, a condition, an invariant) and
   * was derived to hold: so many, never "all", as a report does not hold what
   * was not looked at. */
  proven: number;
}

/** What a design states itself. The rest a check derives of every design; a
 * call's is there also where nothing is required of it. */
const statedKinds = new Set(["budget", "contracts", "behaviour"]);
/** Work is counted by itself, and compared only with a stated budget. */
const isStated = ({ analysisKind, method }: AnalysisResult) =>
  statedKinds.has(analysisKind) ||
  (analysisKind === "cost" && method === "abstract_interpretation");

/** Advice is no property: it is never proven, and nothing is missing. */
const isAdvice = ({ method }: AnalysisResult) => method === "heuristic";
/** What an operation outside promises is taken as given, not left open. */
const isTrusted = ({ completion, outcome, assumptions }: AnalysisResult) =>
  completion === "complete" && outcome === "not_run" && !!assumptions.length;
export const isBroken = ({ outcome }: AnalysisResult) =>
  outcome === "counterexample";
/** `established` is derived. A search settles only what it tried in full;
 * samples settle what was asked of them, and are said to be samples. */
const isSettled = (result: AnalysisResult) =>
  result.completion === "complete" &&
  (result.outcome === "established" ||
    (result.outcome === "no_counterexample" &&
      (result.exhaustive === true || result.method === "simulation")));

/** It was asked for and is open: neither settled nor broken. The one rule for
 * how many there are and for the list of them. */
export const isUnproven = (result: AnalysisResult) =>
  !isAdvice(result) &&
  !isTrusted(result) &&
  !isBroken(result) &&
  !isSettled(result);

export function standing(
  report: Report,
  machines: readonly { id: string; name: string }[] = [],
): Standing {
  const { diagnostics, session } = report;
  const properties = report.results.filter((result) => !isAdvice(result));
  const errors = diagnostics.filter(({ severity }) => severity === "error");
  // Most broken properties are told by an error too: they count once.
  const untold = properties.filter(
    (result) =>
      isBroken(result) &&
      !(result.diagnostics ?? []).some(({ severity }) => severity === "error"),
  );
  const searched = properties.filter(
    ({ outcome }) => outcome === "no_counterexample",
  );
  const samples = searched.filter(({ method }) => method === "simulation");
  const untried = new Set(
    uncheckedMachines(
      report,
      machines.map(({ id }) => id),
    ),
  );
  const isStopped =
    session.state === "Cancelled" ||
    session.state === "Failed" ||
    properties.some(({ completion }) =>
      ["cancelled", "failed"].includes(completion),
    );
  return {
    faults: errors.length + untold.length,
    looks: diagnostics.length - errors.length,
    notTried: [
      ...new Set(
        diagnostics.flatMap(({ about }) =>
          about?.kind === "not-tried" ? [about.name] : [],
        ),
      ),
    ],
    unproven: properties.filter(isUnproven).length,
    untried: machines.filter(({ id }) => untried.has(id)).map((m) => m.name),
    by: isStopped
      ? "stopped"
      : samples.length
        ? "samples"
        : searched.length
          ? "every-state"
          : properties.length
            ? "derivation"
            : "nothing",
    proven: properties.filter(
      (result) =>
        isStated(result) &&
        result.outcome === "established" &&
        isSettled(result),
    ).length,
    samples: Math.max(0, ...samples.map((r) => r.measurements.samples ?? 0)),
  };
}

const counted = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** The same in words. Where a fault was found, `rest` says only that the run
 * did not come to its end. */
export function standingWords(stands: Standing) {
  const { faults, looks, notTried, unproven, untried, by, samples, proven } =
    stands;
  const isOpen = unproven > 0 || untried.length > 0;
  const rest =
    by === "stopped"
      ? "It stopped before its end"
      : by === "samples"
        ? samples
          ? `No fault in ${counted(samples, "sample", "samples")}`
          : "No fault in the samples tried"
        : by === "every-state" && !isOpen && !looks
          ? "No faults found, and every state tried"
          : "No faults found";
  const isProven = by === "derivation" && proven > 0 && !isOpen && !looks;
  return {
    faults: faults ? few(faults, "fault", "faults") : "",
    looks: looks ? `${few(looks, "thing", "things")} worth a look` : "",
    /** Said after those worth a look: it is among them. */
    notTried: notTried.length
      ? `${looks > 1 ? "among them: " : ""}${notTried.length === 1 ? notTried[0] : few(notTried.length, "part", "parts")} cannot be tried out yet`
      : "",
    rest: faults && by !== "stopped" ? "" : rest,
    proven: isProven && !faults ? `${proven.toLocaleString("en")} proven` : "",
    unproven: unproven ? `${unproven.toLocaleString("en")} not proven` : "",
    untried: untried.length
      ? `${unproven ? "b" : "B"}ehaviour of ${untried.join(", ")} not checked`
      : "",
  };
}
