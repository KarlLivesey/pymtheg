// SPDX-License-Identifier: MIT
// What a run settled and what it did not, for somebody who asks whether they
// can rely on it: what is broken first, then what is not known, what holds, what
// that takes for granted, and how far it was tried.
import type { Span } from "../shared/identity.js";
import { orNoted, type Open } from "../shared/open.js";
import type { Taken } from "../shared/taken.js";
import { isStop, openLines, type OpenSaid } from "./open-sentence.js";
import type { AnalysisResult } from "./report.js";
import {
  isAdvice,
  isBroken,
  isSettled,
  isStated,
  isTrusted,
  isUnproven,
  nameOfOwner,
  ownerOf,
} from "./standing.js";
import { propertyLabel } from "./status.js";
import {
  limitSentence,
  outcomeWords,
  takenLines,
  type TakenLine,
} from "./taken-sentence.js";

/** A declaration and what was asked of it, as the list of checks names that. */
export interface Asked {
  /** The declaration, by its ID. */
  id: string;
  name: string;
  what: string;
}
export interface Broken extends Asked {
  result: AnalysisResult;
}
/** One declaration, and all that is so of it. */
export interface Of {
  id: string;
  name: string;
  says: string[];
}
/** What is open for one and the same reason. */
export interface StillOpen {
  /** In the words of the command line, of the first that waits for it. */
  says: string;
  /** What one can do first, and where; none for a sentence of the checker's
   * own, which is said of all of them. */
  stop?: {
    nextStep: string;
    at: Span | undefined;
    first: Asked;
    kind: Open["kind"];
    /** The question that is open, where it is one. */
    what: string | undefined;
    /** That there is more after that, as a sentence; "" with nothing. */
    more: string;
  };
  /** Of a sentence that stops nothing else: where it is so, how to close it,
   * and what one would write there, as far as that can be said for everybody.
   * Code in it stands in backticks. */
  close?: {
    at: Span | undefined;
    nextStep: string | undefined;
    write: string | undefined;
    /** Those that wait for it and are not named in the sentence. */
    unnamed: Of[];
  };
  /** Those that wait for it; not the first where that is named already. */
  of: Of[];
}
/** One search through the states of a flow or a machine. */
export interface Tried {
  id: string;
  name: string;
  says: string;
  /** What each input and state could be. */
  within: string[];
  /** Samples: nothing is proven by them. */
  isSampled: boolean;
}
/** What the check of these does not look at, as one sentence. */
export interface LeftOut {
  says: string;
  of: Pick<Asked, "id" | "name">[];
}
export interface CheckedSaid {
  open: StillOpen[];
  /** The work of these is not known, or not whether their budget holds. */
  openWork: Asked[];
  broken: Broken[];
  holds: Of[];
  /** By samples alone. */
  notBroken: Of[];
  /** How many of them, at most. */
  samples: number;
  takes: TakenLine[];
  /** Of some of it, which it needs was too much to ask: all in reach is told. */
  isAllInReach: boolean;
  /** Something was settled without a record of what that takes for granted, as
   * in a run of an earlier version. */
  isUnrecorded: boolean;
  tried: Tried[];
  leftOut: LeftOut[];
  /** What the checker notes beside its results, in its own words. */
  notes: string[];
}

export const notRecorded = "This run did not record what it took for granted.";
const noReason = "No reason was recorded.";
export const noProof = "That is no proof.";
export const ofTheDesign = "It reads the design, not the program.";

function askedBy(result: AnalysisResult): Asked {
  const id = ownerOf(result.propertyId),
    name = nameOfOwner(id),
    label = propertyLabel(result),
    lead = `${name} · `;
  return {
    ...{ id, name },
    what: label.startsWith(lead) ? label.slice(lead.length) : label,
  };
}
const isWork = ({ analysisKind }: AnalysisResult) => analysisKind === "cost";
/** Whether it is of a declaration whose name has these words, in small letters. */
export const isOfName = (result: AnalysisResult, words: string) =>
  askedBy(result).name.toLowerCase().includes(words);

/** Each declaration once, with all that `says` has of it. */
function byOwner(
  results: readonly AnalysisResult[],
  says = (result: AnalysisResult) => askedBy(result).what,
): Of[] {
  const owners = new Map<string, Of>();
  for (const result of results) {
    const { id, name } = askedBy(result),
      one = owners.get(id) ?? { id, name, says: [] },
      said = says(result);
    if (!one.says.includes(said)) one.says.push(said);
    owners.set(id, one);
  }
  return [...owners.values()];
}
/** Those of which the very same is so, together: nobody reads it fifty times. */
export function bySame(all: readonly Of[]): { says: string; of: Of[] }[] {
  const same = new Map<string, Of[]>();
  for (const one of all) {
    const key = JSON.stringify(one.says);
    const others = same.get(key);
    if (others) others.push(one);
    else same.set(key, [one]);
  }
  return [...same.values()].map((of) => {
    const says = of[0]!.says.join(" · ");
    // It begins the line there; a name of the design's own stays as it is.
    return {
      says:
        of.length > 1
          ? says.replace(/^its types /, "Types ").replace(/^every /, "Every ")
          : says,
      of,
    };
  });
}
/** "Holds" stands above them all, and the bare outcome would say too much. */
function heldWords(result: AnalysisResult) {
  // It is told only where a budget is stated, and then every one was compared.
  if (isWork(result))
    return `${result.propertyId.split("/cost/")[1] ?? "its work"} stays within its budget`;
  const words = outcomeWords(result);
  return words === result.outcome || words === "holds"
    ? askedBy(result).what
    : words;
}

const count = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
/** What a search was given beside the values: how far it may go. */
const isLimit = (name: string) => /^(?:max[A-Z]|stateBudget$)/.test(name);

function triedBy(result: AnalysisResult): Tried | undefined {
  const { measurements, scope, method, exhaustive } = result,
    { samples, distinctStates: states, feasibleInputTuples } = measurements,
    { id, name } = askedBy(result),
    bounds = Object.entries(scope.bounds ?? {}),
    isSampled = method === "simulation";
  const inputs =
    feasibleInputTuples === undefined
      ? ""
      : `, with ${count(feasibleInputTuples, "combination", "combinations")} of inputs`;
  const steps = scope.bounds?.maxSteps;
  const says = isSampled
    ? samples &&
      `${count(samples, "sample was", "samples were")} tried${steps ? `, each of at most ${steps} steps` : ""}.`
    : states &&
      (exhaustive
        ? `Every state was tried: ${states.toLocaleString("en")}${inputs}.`
        : `${count(states, "state was", "states were")} tried${inputs}, and not every one.`);
  if (!says) return;
  return {
    ...{ id, name, says, isSampled },
    within: bounds
      .filter(([bound]) => !isLimit(bound))
      .map(([bound, values]) => `${bound}: ${values}`),
  };
}

/** Each limit once, with those that it is of: another search can have none. */
function limitsOf(results: readonly AnalysisResult[]): LeftOut[] {
  const limits = new Map<string, Map<string, string>>();
  for (const result of results)
    for (const limit of result.limits ?? []) {
      const says = limitSentence(limit),
        { id, name } = askedBy(result),
        of = limits.get(says) ?? new Map<string, string>();
      limits.set(says, of.set(id, name));
    }
  return [...limits].map(([says, of]) => ({
    says,
    of: [...of].map(([id, name]) => ({ id, name })),
  }));
}

type PlaceOf = Parameters<typeof openLines>[1];
/** Each reason once, with all that wait for it: what stops the look at one stops
 * it at all that use it. */
function openBy(
  results: readonly AnalysisResult[],
  placeOf: PlaceOf,
): StillOpen[] {
  const reasons = new Map<
    string,
    { lines: [OpenSaid, AnalysisResult][]; stops: boolean }
  >();
  for (const result of results) {
    const { propertyId, outstandingObligations } = result,
      // A run of an earlier version has the sentences alone.
      open = orNoted(
        result.open ?? [],
        // Whatever the head counts is named here, also without a reason.
        outstandingObligations.length ? outstandingObligations : [noReason],
      );
    for (const line of openLines({ propertyId, open }, placeOf)) {
      const [first] = line.open as [Open],
        { kind, span, what } = first,
        stops = isStop(first),
        key = JSON.stringify([
          ...(stops ? [kind, what] : [line.says]),
          ...[span?.file, span?.start],
        ]),
        one = reasons.get(key) ?? { lines: [], stops };
      one.lines.push([line, result]);
      reasons.set(key, one);
    }
  }
  return [...reasons.values()].map(({ lines, stops }) => {
    // Where it stands itself comes before those that use it.
    const [line, result] =
      lines.find(
        ([{ open }, result]) => open[0]!.of === ownerOf(result.propertyId),
      ) ?? lines[0]!;
    const of = byOwner(lines.map(([, one]) => one));
    const { says, nextStep, more = "" } = line,
      [{ kind, span: at, what, write }] = line.open as [Open];
    if (!stops) {
      const inIt = new Set(says.split(/\W+/)),
        unnamed = of.filter(({ name }) => !inIt.has(name));
      return at || nextStep
        ? { says, close: { at, nextStep, write, unnamed }, of }
        : { says, of };
    }
    const first = askedBy(result);
    return {
      says,
      stop: {
        ...{ at, first, kind, what, more },
        nextStep: nextStep!.slice(0, nextStep!.length - more.length),
      },
      of: of.filter(({ id }) => id !== first.id),
    };
  });
}

const becauseOf: Record<string, string> = {
  unread: "the text there cannot be read",
  fault: "there is a fault",
  undecided: "something is still to be decided",
};
/** What stops the look in the same way, together: what is so of all is said
 * once. Of one alone its own sentence says it. */
export function openBySame(
  all: readonly StillOpen[],
): { says?: string; all: StillOpen[] }[] {
  const same = new Map<string | StillOpen, StillOpen[]>();
  for (const one of all) {
    const key = one.stop?.kind ?? one,
      others = same.get(key);
    if (others) others.push(one);
    else same.set(key, [one]);
  }
  return [...same].map(([kind, all]) => {
    const because = typeof kind === "string" && becauseOf[kind];
    if (all.length < 2 || !because) return { all };
    const ids = new Set(
      all.flatMap(({ stop, of }) => [stop!.first, ...of].map(({ id }) => id)),
    );
    return {
      says: `${count(ids.size, "part", "parts")} could not be checked to the end, because ${because}:`,
      all,
    };
  });
}

export function checkedSaid(
  all: readonly AnalysisResult[],
  placeOf: PlaceOf = () => undefined,
): CheckedSaid {
  const results = all.filter((one) => !isAdvice(one)),
    settled = results.filter(isSettled),
    // Work is told by itself; here only whether a budget is kept.
    told = settled.filter((one) => !isWork(one) || isStated(one));
  const open = openBy(
    results.filter((one) => isUnproven(one) && !isWork(one)),
    placeOf,
  );
  const isSampled = ({ method }: AnalysisResult) => method === "simulation";
  const taken = new Map<string, Taken>(),
    resting = [...told, ...results.filter(isTrusted)];
  // Two loops of one flow can go round as often as each other.
  for (const { takes } of resting)
    for (const one of takes ?? [])
      taken.set(
        JSON.stringify([one.kind, one.of, one.what, one.span?.start]),
        one,
      );
  const tried = new Map<string, Tried>();
  for (const result of results) {
    if (result.analysisKind !== "behaviour") continue;
    const one = triedBy(result);
    if (one) tried.set(`${one.id} ${one.says}`, one);
  }
  return {
    open,
    openWork: results
      .filter((one) => isWork(one) && isUnproven(one))
      .map(askedBy),
    broken: results
      .filter(isBroken)
      .map((result) => ({ ...askedBy(result), result })),
    holds: byOwner(
      told.filter((one) => !isSampled(one)),
      heldWords,
    ),
    notBroken: byOwner(told.filter(isSampled), heldWords),
    samples: Math.max(
      0,
      ...told.filter(isSampled).map((one) => one.measurements.samples ?? 0),
    ),
    takes: takenLines([...taken.values()]),
    isAllInReach: resting.some(({ takesAll }) => takesAll),
    isUnrecorded: resting.some(({ takes }) => !takes),
    tried: [...tried.values()],
    leftOut: limitsOf(told),
    notes: [...new Set(results.flatMap(({ assumptions }) => assumptions))],
  };
}
