// SPDX-License-Identifier: MIT
// What a run settled and what it did not, for somebody who asks whether they
// can rely on it: what is not known first, then what is broken, what holds, what
// that takes for granted, and how far it was tried.
import type { Taken } from "../shared/taken.js";
import type { AnalysisResult } from "./report.js";
import {
  isAdvice,
  isBroken,
  isSettled,
  isStated,
  isTrusted,
  isUnproven,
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
  /** As the checker wrote it: nobody has other words for it yet. */
  reasons: readonly string[];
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
export const noProof = "That is no proof.";
export const ofTheDesign = "It reads the design, not the program.";

const ownerOf = (property: string) => {
  const end = property.indexOf("/", property.lastIndexOf("#"));
  return end < 0 ? property : property.slice(0, end);
};
function askedBy(result: AnalysisResult): Asked {
  const id = ownerOf(result.propertyId),
    name = id.slice(id.lastIndexOf("#") + 1),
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
    return {
      says: of.length > 1 ? says.replace(/^its types/, "types") : says,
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

export function checkedSaid(all: readonly AnalysisResult[]): CheckedSaid {
  const results = all.filter((one) => !isAdvice(one)),
    settled = results.filter(isSettled),
    // Work is told by itself; here only whether a budget is kept.
    told = settled.filter((one) => !isWork(one) || isStated(one));
  const open = new Map<string, AnalysisResult[]>();
  for (const result of results) {
    if (!isUnproven(result) || isWork(result)) continue;
    const key = JSON.stringify([...new Set(result.outstandingObligations)]),
      same = open.get(key);
    if (same) same.push(result);
    else open.set(key, [result]);
  }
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
    open: [...open].map(([reasons, of]) => ({
      reasons: JSON.parse(reasons) as string[],
      of: byOwner(of),
    })),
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
