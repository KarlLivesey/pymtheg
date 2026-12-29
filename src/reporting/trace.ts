// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "./report.js";
import type { Span } from "../shared/identity.js";
import { saidAt, sentenceText } from "./sentence.js";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export interface TraceStep {
  index: number;
  operation: string;
  /** Of a flow's step: its statement as a sentence, and what became of it. */
  says?: string;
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

function traceValueChanged(before: unknown, after: unknown) {
  if (before === after) return false;
  // Within each of these types, distinct values have distinct encodings.
  // Across types a bigint and its decimal string can still match.
  if (
    typeof before === typeof after &&
    (typeof before === "bigint" ||
      typeof before === "string" ||
      typeof before === "boolean")
  )
    return true;
  return encoded(before) !== encoded(after);
}

/** Preserve absent sides as undefined so a recorded null stays distinct. */
export function traceChange(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
  name: string,
) {
  const before = Object.hasOwn(previous, name) ? previous[name] : undefined;
  const after = Object.hasOwn(current, name) ? current[name] : undefined;
  return traceValueChanged(before, after) ? { name, before, after } : undefined;
}

/** Include values that left scope as well as those present in the new state. */
export function* traceValues(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
) {
  // Adjacent machine states usually have the same names in the same order.
  // Keep the merged key order when values enter or leave scope.
  const previousNames = Object.keys(previous);
  const currentNames = Object.keys(current);
  const sameNames =
    previousNames.length === currentNames.length &&
    previousNames.every((name, index) => name === currentNames[index]);
  const names =
    sameNames || previousNames.length === 0
      ? currentNames
      : Object.keys({ ...previous, ...current });
  for (const name of names) {
    const before =
      sameNames || Object.hasOwn(previous, name) ? previous[name] : undefined;
    const after =
      sameNames || Object.hasOwn(current, name) ? current[name] : undefined;
    const changed = traceValueChanged(before, after);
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

function traceState(raw: unknown) {
  if (!object(raw) || !object(raw.values))
    throw Error("Malformed stored trace state");
  return raw as { values: Record<string, unknown>; event?: unknown };
}

// In a validated trace, state i consumes event i - 1 until the first
// stutter. Keep only that boundary, never the decoded steps or their values.
const firstStutter = new WeakMap<AnalysisResult, number>();

// Both event pages and changes to one value can select an exact operation.
export type TraceFilter =
  | { stateName: string; eventName?: string | undefined }
  | { eventName: string | undefined };

/** Validate the entire witness once for immutable results, on every read otherwise. */
export function tracePage(
  result: AnalysisResult,
  offset: number,
  limit: number,
  options?: { immutable: true; filter?: TraceFilter },
) {
  const witness = result.witnessOrDerivation;
  const steps: TraceStep[] = [];
  if (!hasTraceArrays(witness)) return { total: 0, steps };
  const { states, events } = witness;
  const boundary = options?.immutable ? firstStutter.get(result) : undefined;
  // Include the previous state for changes. After a stutter, resume there
  // so only real transitions advance the source event cursor.
  const start =
    boundary === undefined ? 0 : Math.max(0, Math.min(offset - 1, boundary));
  const filter = options?.filter;
  const end =
    boundary === undefined || filter
      ? states.length
      : Math.min(states.length, offset + limit);
  let eventIndex = Math.max(0, start - 1);
  let aligned = states.length;
  let values: Record<string, unknown> | undefined;
  for (let index = start; index < end; index++) {
    if (boundary !== undefined && steps.length >= limit) break;
    // Before the first stutter each event corresponds to one validated
    // state. Skip unrelated states, including their values and spans.
    if (
      boundary !== undefined &&
      index < boundary &&
      filter?.eventName !== undefined
    ) {
      if (index === 0) continue;
      const event = events[eventIndex];
      if (object(event) && event.operation !== filter.eventName) {
        eventIndex++;
        values = undefined;
        continue;
      }
    }
    const raw = traceState(states[index]);
    if (index > 0 && raw.event === -1 && index < aligned) aligned = index;
    const event = index === 0 || raw.event === -1 ? null : events[eventIndex++];
    if (
      index > 0 &&
      raw.event !== -1 &&
      (!object(event) ||
        typeof event.operation !== "string" ||
        !object(event.span))
    )
      throw Error("Stored trace is missing a source event");
    const previous = values;
    values = raw.values;
    if (index < offset) continue;
    // A filtered page counts matches, but offsets always refer to trace steps.
    // On the first read we must still validate the tail before caching it.
    if (steps.length >= limit) continue;
    const changes: TraceStep["changes"] = [];
    if (filter) {
      if (index === 0) continue;
      if (
        filter.eventName !== undefined &&
        (!object(event) || event.operation !== filter.eventName)
      )
        continue;
      if ("stateName" in filter) {
        // A skipped event may have changed this value.
        const change = traceChange(
          previous ?? traceState(states[index - 1]).values,
          values,
          filter.stateName,
        );
        if (!change) continue;
        changes.push(change);
      } else if (!object(event)) {
        // A stutter has no recorded operation to list.
        continue;
      }
    } else {
      for (const { name, before, after, changed } of traceValues(
        previous ?? {},
        values,
      )) {
        if (changed)
          changes.push({ name, before: before ?? null, after: after ?? null });
      }
    }
    const says = saidAt(witness, index);
    steps.push({
      index,
      ...(says && { says: sentenceText(says) }),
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
  }
  if (options?.immutable && boundary === undefined)
    firstStutter.set(result, aligned);
  return { total: states.length, steps };
}
