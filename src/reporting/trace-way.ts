// SPDX-License-Identifier: MIT
/** The way to a broken rule as a person reads it: its steps, and of what the
 * design keeps only what changes on the way or what the rule speaks of. */
import { isSpan, object } from "../shared/guards.js";
import type { Span } from "../shared/identity.js";
import { saidAt, type Sentence } from "./sentence.js";
import { traceEnding, traceValues } from "./trace.js";

type Values = Readonly<Record<string, unknown>>;
export interface WayStep {
  /** As the trace has it: 0 is the start, which a flow's way leaves out, and
   * its head is 1. */
  index: number;
  /** Null: nothing could happen, and only the time goes on; undefined: the
   * report does not say which it was. */
  event: string | null | undefined;
  /** What a statement says, and what became of it here. */
  says: Sentence | undefined;
  /** Which way a statement goes that has more than one. */
  went: string | undefined;
  /** What it is where it does not run its statement ("cancelled"), as the
   * engine says (StepKind). */
  kind: string | undefined;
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
  /** What went wrong at the end, in words, where the last step says so. */
  violation: string | undefined;
  loopsTo?: number;
  stops?: true;
}

/** What the engine says of a flow's step, and nothing that the design keeps:
 * so it stands in reports up to 0.9.35, which have only the engine's values. */
const ofTheStep = (name: string) => name === "status" || name === "violation";
/** Such a one is known by its first step. No event of a machine has a space
 * before a bracket. */
const isEnginesFlow = (witness: Record<string, unknown>) =>
  !witness.written &&
  Array.isArray(witness.events) &&
  object(witness.events[0]) &&
  /^start \[\d+\]$/.test(String(witness.events[0].operation));

/** As the design writes them, where the engines keep them otherwise. */
function valuesAt(
  { states, written }: Record<string, unknown>,
  index: number,
): Values {
  const one: unknown =
    (Array.isArray(written) ? (written as unknown[])[index] : undefined) ??
    (states as Record<string, unknown>[])[index]!.values;
  return object(one) ? one : {};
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
  const isOfStatements = witness.steps === "statements",
    isEngines = isEnginesFlow(witness);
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
      // What the engine leaves out of a step, as in a branch, is not known
      // to be gone.
      for (const { name, after, changed: isOther } of traceValues(
        before,
        values,
      ))
        if (
          isOther &&
          !(isEngines && (after === undefined || ofTheStep(name)))
        ) {
          changed.add(name);
          times.set(name, (times.get(name) ?? 0) + 1);
        }
    before = values;
    const isIdle = index > 0 && idle(index),
      event = index > 0 && !isIdle && isWhole ? events[next++] : undefined;
    const operation = object(event) ? event.operation : undefined;
    return {
      index,
      says: saidAt(witness, index),
      went: wordAt(witness.went, index),
      kind: wordAt(witness.kind, index),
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
          !(isEngines && ofTheStep(name)),
      )
      .map(([name, value]) => ({ name, value })),
    isOfStatements,
    violation:
      isOfStatements || isEngines ? violationOf(states.at(-1)) : undefined,
    ...traceEnding(witness, states.length),
  };
  ways.set(witness, way);
  return way;
}

function violationOf(state: unknown): string | undefined {
  const values = object(state) ? state.values : undefined;
  return object(values) && typeof values.violation === "string"
    ? values.violation
    : undefined;
}

/** A statement in one line: of one with a block, what stands before it. */
export function statementLine(text: string): string {
  const head =
    /^(?:flow|if|match|for|while|retry|parallel|branch|select|own|event|fair)\b/.test(
      text,
    )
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
