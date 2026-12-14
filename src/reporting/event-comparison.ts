// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import type { Report } from "./report.js";
import { recordedEvents, type EventRow } from "./recorded-events.js";
import { searchDomain } from "./search-comparison.js";

export function reportEvents(report: Report) {
  const domain = searchDomain(report);
  return domain && recordedEvents(domain);
}

type EventPair = {
  name: string;
  previous?: EventRow;
  current?: EventRow;
  pathDifference?: { index: number; previous: string[]; current: string[] };
};
export type Events = NonNullable<ReturnType<typeof reportEvents>>;

// A failed requirement (null) differs from an event that wasn't required.
function requiredLength(events: Events, row: EventRow) {
  const required = events.required;
  if (required?.row === row) return required.path?.length ?? null;
}

export function eventDiffers(
  pair: EventPair,
  { current, previous }: NonNullable<ReturnType<typeof compareEvents>>,
) {
  const a = pair.current;
  const b = pair.previous;
  return (
    !a ||
    !b ||
    pair.pathDifference !== undefined ||
    a.enabledStates !== b.enabledStates ||
    a.transitionsTaken !== b.transitionsTaken ||
    requiredLength(current, a) !== requiredLength(previous, b)
  );
}

export function compareEvents(current: Report, previous: Report) {
  if (current.session.entry !== previous.session.entry) return;
  const a = reportEvents(current);
  const b = reportEvents(previous);
  if (!a || !b) return;
  const pairs = new Map<string, EventPair>();
  for (const [side, events] of [
    ["current", a],
    ["previous", b],
  ] as const) {
    for (const row of events.rows) {
      const pair: EventPair = pairs.get(row.name) ?? { name: row.name };
      // Duplicate names in an import would make the pairing ambiguous.
      if (pair[side]) return;
      pair[side] = row;
      pairs.set(row.name, pair);
    }
  }
  // Compare the recorded operations, including bindings. Equal lengths
  // alone can hide a different route to the same required event.
  const now = a.required;
  const before = b.required;
  if (now?.path && before?.path && now.row.name === before.row.name) {
    const length = Math.max(now.path.length, before.path.length);
    for (let i = 0; i < length; i++) {
      if (now.path[i] !== before.path[i]) {
        pairs.get(now.row.name)!.pathDifference = {
          index: i,
          previous: before.path,
          current: now.path,
        };
        break;
      }
    }
  }
  return {
    current: a,
    previous: b,
    comparable: a.sampled === b.sampled,
    rows: [...pairs.values()],
  };
}

type Locate = (
  span: Span,
) => (Span & { line: number; column: number }) | undefined;

function counts(events: Events, row: EventRow | undefined, locate: Locate) {
  if (!row) return null;
  return {
    enabledStates: row.enabledStates,
    transitionsTaken: row.transitionsTaken,
    shortestPathLength: requiredLength(events, row),
    span: locate(row.span),
  };
}

// Simulate counts executions. Only Verify counts explored transitions.
export function eventDifferences(previous: Report, current: Report) {
  const comparison = compareEvents(current, previous);
  if (!comparison?.comparable) return;
  const rows = comparison.rows.filter((pair) => eventDiffers(pair, comparison));
  return { ...comparison, rows };
}

// Only format rows requested by this page, keeping the recorded pair order.
export function* eventDifferencePage(
  differences: NonNullable<ReturnType<typeof eventDifferences>>,
  offset: number,
  limit: number,
  locations: { previous: Locate; current: Locate },
) {
  const end = Math.min(differences.rows.length, offset + limit);
  for (let index = offset; index < end; index++) {
    const pair = differences.rows[index]!;
    yield {
      name: pair.name,
      firstPathDifferenceIndex: pair.pathDifference?.index,
      previous: counts(differences.previous, pair.previous, locations.previous),
      current: counts(differences.current, pair.current, locations.current),
    };
  }
}
