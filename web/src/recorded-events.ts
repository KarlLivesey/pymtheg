// SPDX-License-Identifier: MIT
import type { ExploreResult } from "../../src/behaviour/explore";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import { isSpan, object } from "../../src/shared/guards";

export type EventRow = NonNullable<ExploreResult["sampledEvents"]>[number] & {
  enabledStates?: number;
  shortestPath?: unknown;
};

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Only one event can be required. Keep the counts usable even if the
// optional path in an imported report is ambiguous or inconsistent.
function requiredEvent(row: EventRow) {
  const path = row.shortestPath;
  if (path === null && row.transitionsTaken === 0) return { row, path };
  if (
    row.transitionsTaken !== 0 &&
    Array.isArray(path) &&
    path.length &&
    path.every(
      (step): step is string => typeof step === "string" && !!step.trim(),
    )
  )
    return { row, path };
}

// Imported reports have an open-ended witness. Never present a partial list
// as complete coverage if any of its rows is malformed.
export function recordedEvents(result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  const sampled = result.method === "simulation" && result.exhaustive === false;
  const verified =
    result.method === "finite_model_check" && result.exhaustive === true;
  if (
    (!sampled && !verified) ||
    result.analysisKind !== "behaviour" ||
    !result.propertyId.endsWith("/state-domains") ||
    result.completion !== "complete" ||
    !object(witness)
  )
    return;
  const rows: unknown = sampled ? witness.sampledEvents : witness.eventCoverage;
  if (!Array.isArray(rows) || !rows.length) return;
  let missing = 0;
  let executions = 0;
  let targets = 0;
  let target;
  for (const row of rows) {
    if (
      !object(row) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      !isSpan(row.span) ||
      !count(row.transitionsTaken)
    )
      return;
    if (row.transitionsTaken === 0) missing++;
    if (sampled) {
      if (row.enabledStates !== undefined || row.shortestPath !== undefined)
        return;
      executions += row.transitionsTaken;
      continue;
    }
    if (
      !count(row.enabledStates) ||
      row.transitionsTaken < row.enabledStates ||
      (row.enabledStates === 0) !== (row.transitionsTaken === 0)
    )
      return;
    if (row.shortestPath !== undefined) {
      targets++;
      target = row as EventRow;
    }
  }
  // Stuttering and generated clock ticks can leave some steps unaccounted for.
  if (
    sampled &&
    (!count(result.measurements.transitionsTaken) ||
      executions > result.measurements.transitionsTaken)
  )
    return;
  const required = targets === 1 && target ? requiredEvent(target) : undefined;
  return { rows: rows as EventRow[], sampled, missing, required };
}

export function eventCounts(states: number | undefined, transitions: number) {
  if (states === undefined)
    return transitions
      ? `${transitions} ${transitions === 1 ? "execution" : "executions"}`
      : "Unobserved";
  const enabled = states
    ? `Enabled in ${states} ${states === 1 ? "state" : "states"}`
    : "Never enabled";
  return `${enabled} · ${transitions} ${transitions === 1 ? "transition" : "transitions"}`;
}

// Use only a complete search for the entry named by the report itself.
export function reportEvents({ session, results }: Report) {
  if (
    (session.requested !== "verify" && session.requested !== "simulate") ||
    session.state !== "Completed" ||
    !session.entry
  )
    return;
  let domain;
  for (const result of results) {
    if (!result.propertyId.endsWith("/state-domains")) continue;
    if (domain || result.propertyId !== session.entry + "/state-domains")
      return;
    domain = result;
  }
  const events = domain && recordedEvents(domain);
  if (events && events.sampled === (session.requested === "simulate"))
    return events;
}

// An exported report has no Studio request.
export function importedCover(report: Report) {
  if (report.session.requested === "verify")
    return reportEvents(report)?.required?.row.name;
}
