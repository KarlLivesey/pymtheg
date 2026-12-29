// SPDX-License-Identifier: MIT
/** The way to a broken rule as a person reads it: its steps, and of what the
 * design keeps only what changes on the way or what the rule speaks of. */
import { isSpan, object } from "../shared/guards.js";
import type { Span } from "../shared/identity.js";
import { traceEnding, traceValues } from "./trace.js";

type Values = Readonly<Record<string, unknown>>;
export interface WayStep {
  /** 0 is the start; of a flow, its head. */
  index: number;
  /** Null: nothing could happen, and only the time goes on; undefined: the
   * report does not say which it was. */
  event: string | null | undefined;
  /** Which way a statement goes that has more than one. */
  went: string | undefined;
  /** The name under which a call gave something back here, the same as before
   * or not. */
  gives: string | undefined;
  span: Span | undefined;
  values: Values;
  changed: ReadonlySet<string>;
}
export interface Way {
  steps: readonly WayStep[];
  /** What the rule speaks of, then what changes, the most often first. */
  names: readonly string[];
  speaksOf: ReadonlySet<string>;
  /** The rest is the same from the start to the end. */
  stays: readonly { name: string; value: unknown }[];
  isOfStatements: boolean;
  /** What a name is called, where all are of the same flow. */
  labelOf: (name: string) => string;
  /** What went wrong at the end, in words, where the last step says so. */
  violation: string | undefined;
  loopsTo?: number;
  stops?: true;
}

/** What a flow's step says of itself, and nothing that the design keeps. */
const ofTheStep = (name: string, value: unknown) =>
  name === "status" ||
  name === "violation" ||
  // It has none yet, or gives nothing back.
  (name === "result" && value === "unit");

function valuesAt(witness: Record<string, unknown>, index: number): Values {
  // As the design writes them, where the engines keep them otherwise.
  const { states, written } = witness;
  const one: unknown =
    (Array.isArray(written) ? (written as unknown[])[index] : undefined) ??
    (states as Record<string, unknown>[])[index]!.values;
  if (!object(one)) return {};
  if (witness.steps !== "statements") return one;
  return Object.fromEntries(
    Object.entries(one).map(([name, value]) => [name, asWritten(value)]),
  );
}

/** What a flow has at a name as its design writes it: "Failed", "Ok(3)",
 * "Pair { a: 1, b: 2 }", "[1, 2]". The report has the engine's own form. */
function asWritten(value: unknown): unknown {
  if (value === "null") return "unit";
  if (typeof value !== "string" || !/^[[{]/.test(value)) return value;
  try {
    return inWords(JSON.parse(value)) ?? value;
  } catch {
    // A text that only looks like it.
    return value;
  }
}
/** Undefined for what has no such form. */
function inWords(value: unknown): string | undefined {
  if (value === null) return "unit";
  if (Array.isArray(value)) return listInWords(value);
  if (!object(value))
    return typeof value === "string" ? value : JSON.stringify(value);
  const { tag, record, fields } = value;
  if (typeof tag === "string") {
    if (value.value === null || value.value === undefined) return tag;
    const held = inWords(value.value);
    return held && `${tag}(${held})`;
  }
  if (typeof record !== "string" || !object(fields)) return undefined;
  const parts = Object.entries(fields).map(([name, one]) => {
    const words = inWords(one);
    return words && `${name}: ${words}`;
  });
  return parts.every((part) => part !== undefined)
    ? parts.length
      ? `${record} { ${parts.join(", ")} }`
      : record
    : undefined;
}
function listInWords(values: unknown[]) {
  const parts = values.map(inWords);
  return parts.every((part) => part !== undefined)
    ? `[${parts.join(", ")}]`
    : undefined;
}

const ways = new WeakMap<object, Way>();
/** Null where there is none. A recorded one never changes and is read once. */
export function wayOf(witness: unknown): Way | null {
  if (!object(witness) || !Array.isArray(witness.states)) return null;
  const states = witness.states as unknown[];
  if (!states.length || !states.every(object)) return null;
  const known = ways.get(witness);
  if (known) return known;
  const events: unknown[] = Array.isArray(witness.events) ? witness.events : [];
  const idle = (index: number) =>
    (states[index] as Record<string, unknown>).event === -1;
  // Only what really happened has an event. A list that does not fit the
  // steps, as one put together elsewhere may be, names none of them.
  const isWhole =
    events.length === states.filter((_, i) => i > 0 && !idle(i)).length;
  const isOfStatements = witness.steps === "statements";
  // To the engines a flow is there before it starts. Nobody asks for that:
  // it begins with its head.
  const first =
    isOfStatements && isWhole && states.length > 1 && !idle(1) ? 1 : 0;
  const wordAt = (list: unknown, index: number) => {
    const word: unknown = Array.isArray(list) ? list[index] : undefined;
    return typeof word === "string" ? word : undefined;
  };
  const times = new Map<string, number>();
  let next = 0,
    before: Values = {};
  const steps = states.slice(first).map((_, at): WayStep => {
    const index = at + first;
    const values = valuesAt(witness, index),
      changed = new Set<string>();
    if (at > 0)
      for (const { name, changed: isOther } of traceValues(before, values))
        if (isOther && !(isOfStatements && ofTheStep(name, values[name]))) {
          changed.add(name);
          times.set(name, (times.get(name) ?? 0) + 1);
        }
    before = values;
    const isIdle = index > 0 && idle(index),
      event = index > 0 && !isIdle && isWhole ? events[next++] : undefined;
    const operation = object(event) ? event.operation : undefined;
    return {
      index: at,
      went: wordAt(witness.went, index),
      gives: wordAt(witness.gives, index),
      event: isIdle
        ? null
        : typeof operation === "string"
          ? // One event is several to the engines where it does something else
            // in each case; they add which.
            operation.replace(/ when .*$/s, "")
          : undefined,
      span: object(event) && isSpan(event.span) ? event.span : undefined,
      values,
      changed,
    };
  });
  const speaksOf = new Set(
    Array.isArray(witness.speaksOf)
      ? witness.speaksOf.filter((name) => typeof name === "string")
      : [],
  );
  const last = steps.at(-1)!.values;
  // "pay.total" of a flow pay that calls no other is its total.
  const flows = new Set(
    isOfStatements
      ? steps.flatMap(({ values }) =>
          Object.keys(values).flatMap((name) => /^\w+\./.exec(name) ?? []),
        )
      : [],
  );
  const [only = ""] = flows.size === 1 ? flows : [];
  const way: Way = {
    steps,
    names: [
      ...speaksOf,
      ...[...times]
        .filter(([name]) => !speaksOf.has(name))
        .sort(([, a], [, b]) => b - a)
        .map(([name]) => name),
    ],
    speaksOf,
    stays: Object.entries(last)
      .filter(
        ([name]) =>
          !times.has(name) &&
          !speaksOf.has(name) &&
          !(isOfStatements && ofTheStep(name, last[name])),
      )
      .map(([name, value]) => ({ name, value })),
    isOfStatements,
    labelOf: (name) => (name.startsWith(only) ? name.slice(only.length) : name),
    violation:
      isOfStatements && typeof last.violation === "string"
        ? last.violation
        : undefined,
    ...traceEnding(witness, steps.length),
  };
  ways.set(witness, way);
  return way;
}

/** A statement in one line: of one with a block, what stands before it. */
export function statementLine(text: string): string {
  const head =
    /^(?:flow|if|match|for|while|retry|parallel|branch|select|own)\b/.test(text)
      ? text.split("{")[0]!
      : text;
  return head.trim().split("\n")[0]!.trim();
}

/** Up to so many steps stand there all; of more, the start and the last. */
const mostSteps = 15,
  lastSteps = 10;
export const furtherSteps = 200;
export const isLong = ({ steps }: Way) => steps.length - 1 > mostSteps;

/** The steps to show, and how many are left out before which of them.
 * `asked` is how many of those between were asked for; with `wanted` it is
 * those and the two ends, as one looks for something. */
export function stepsShown(
  way: Way,
  asked: number,
  wanted?: (step: WayStep) => boolean,
): { steps: readonly WayStep[]; left: number; before: number } {
  const { steps } = way;
  if (!wanted && !isLong(way)) return { steps, left: 0, before: 0 };
  const from = steps.length - (wanted ? 1 : lastSteps);
  const between = steps
    .slice(1, from)
    .filter((step) => !wanted || wanted(step));
  const seen = between.slice(0, wanted ? asked + furtherSteps : asked);
  return {
    steps: [steps[0]!, ...seen, ...steps.slice(from)],
    left: between.length - seen.length,
    before: steps[from]!.index,
  };
}
