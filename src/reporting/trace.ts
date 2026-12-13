// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "./report.js";
import type { Span } from "../shared/identity.js";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export interface TraceStep {
  index: number;
  operation: string;
  span: Span | null;
  values: Record<string, unknown>;
  changes: { name: string; before: unknown; after: unknown }[];
}
export function traceSteps(result: AnalysisResult): TraceStep[] {
  return tracePage(result, 0, Infinity).steps;
}

/** A recorded loop points to an earlier state in the full trace, including step zero. */
export function traceEnding(
  witness: unknown,
  total: number,
): { loopsTo?: number; stops?: true } {
  if (!object(witness) || total === 0) return {};
  const { loopsTo, stops } = witness;
  if (stops === true && loopsTo === undefined) return { stops };
  if (
    stops === undefined &&
    typeof loopsTo === "number" &&
    Number.isSafeInteger(loopsTo) &&
    loopsTo >= 0 &&
    loopsTo < total - 1
  )
    return { loopsTo };
  return {};
}

function encoded(value: unknown) {
  return JSON.stringify(value, (_, v: unknown) =>
    typeof v === "bigint" ? v.toString() : v,
  );
}

/** Include values that left scope as well as those present in the new state. */
export function* traceValues(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
) {
  for (const name of Object.keys({ ...previous, ...current })) {
    const before = Object.hasOwn(previous, name) ? previous[name] : undefined;
    const after = Object.hasOwn(current, name) ? current[name] : undefined;
    const changed = before !== after && encoded(before) !== encoded(after);
    yield { name, before, after, changed };
  }
}

function hasTraceArrays(
  witness: unknown,
): witness is { states: unknown[]; events: unknown[] } {
  return (
    object(witness) &&
    Array.isArray(witness.states) &&
    Array.isArray(witness.events)
  );
}

/** List recorded trace bounds without walking the steps of every property. */
export function traceSummary(result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  if (
    result.analysisKind !== "behaviour" ||
    result.outcome !== "counterexample" ||
    !hasTraceArrays(witness) ||
    !witness.states.length
  )
    return undefined;
  const total = witness.states.length;
  return { total, ...traceEnding(witness, total) };
}

/** Validate the whole witness, but compute changes only for the requested steps. */
export function tracePage(
  result: AnalysisResult,
  offset: number,
  limit: number,
) {
  const witness = result.witnessOrDerivation;
  const steps: TraceStep[] = [];
  if (!hasTraceArrays(witness)) return { total: 0, steps };
  const events = witness.events;
  let eventIndex = 0;
  let values: Record<string, unknown> = {};
  witness.states.forEach((raw, index) => {
    if (!object(raw) || !object(raw.values))
      throw Error("Malformed stored trace state");
    const event = index === 0 || raw.event === -1 ? null : events[eventIndex++];
    if (
      index > 0 &&
      raw.event !== -1 &&
      (!object(event) ||
        typeof event.operation !== "string" ||
        !object(event.span))
    )
      throw Error("Stored trace is missing a source event");
    // The first step on a page still compares against its actual predecessor.
    const previous = values;
    values = raw.values;
    if (index < offset || index >= offset + limit) return;
    const changes: TraceStep["changes"] = [];
    for (const { name, before, after, changed } of traceValues(
      previous,
      values,
    )) {
      if (changed)
        changes.push({ name, before: before ?? null, after: after ?? null });
    }
    steps.push({
      index,
      operation:
        index === 0
          ? "Initial state"
          : raw.event === -1
            ? "No enabled event (stutter)"
            : object(event) && typeof event.operation === "string"
              ? event.operation
              : "Unmapped event",
      span:
        object(event) && object(event.span)
          ? (event.span as unknown as Span)
          : null,
      values,
      changes,
    });
  });
  return { total: witness.states.length, steps };
}
