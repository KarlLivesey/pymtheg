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

/** Validate the whole witness, but compute changes only for the requested steps. */
export function tracePage(
  result: AnalysisResult,
  offset: number,
  limit: number,
) {
  const witness = result.witnessOrDerivation;
  const steps: TraceStep[] = [];
  if (
    !object(witness) ||
    !Array.isArray(witness.states) ||
    !Array.isArray(witness.events)
  )
    return { total: 0, steps };
  const events: unknown[] = witness.events;
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(a, (_, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    ) ===
    JSON.stringify(b, (_, v: unknown) =>
      typeof v === "bigint" ? v.toString() : v,
    );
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
    const changes = Object.keys({ ...previous, ...values })
      .filter((key) => !equal(previous[key], values[key]))
      .map((name) => ({
        name,
        before: previous[name] ?? null,
        after: values[name] ?? null,
      }));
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
