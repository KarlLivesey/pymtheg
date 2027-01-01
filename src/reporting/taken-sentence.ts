// SPDX-License-Identifier: MIT
/** What a result takes for granted, in words: who, does what, and only that.
 * The same everywhere it is shown. */
import { either, listed, one } from "./explain-about.js";
import type { AnalysisResult } from "./report.js";
import type { Limit, Taken, TakenKind } from "../shared/taken.js";

/** Above the sentences. */
export const takesForGranted = "It takes for granted, and did not check:";
const said: Partial<
  Record<
    TakenKind,
    (name: string, what: string | undefined, rest: Taken) => string
  >
> = {
  outcomes: (name, _, { ends }) =>
    ends ? `${name} ends only as ${either(ends)}.` : `${name} always answers.`,
  effects: (name, _, { effects }) =>
    `${name} does nothing outside${effects ? ` but ${effects.join(", ")}` : ""}.`,
  answers: (name, what) => `${name} answers with ${what}.`,
  callers: (name, what) => `Whoever calls ${name} gives it ${what}.`,
  // A unit is a name of the design's own: the number stands behind it.
  cost: (name, _, taken) => `${name} counts as ${muchOf(taken)} each time.`,
  "cost-not-named": (name, what) =>
    `${name} does not name ${what}, so it counts as none.`,
  timeout: (name, what) => `${name} is given up after ${what} at the latest.`,
  rounds: (name, what) =>
    `The loop in ${name} goes round at most ${times(what)}.`,
  overhead: (name, _, taken) =>
    `${name} itself, beside what it calls, counts as ${muchOf(taken)} each time.`,
  settles: (name, what, { ends }) =>
    `${name} is done with ${what}${ends ? ` ${whenEnded(ends)}` : ", however it ends"}.`,
  "gives-back": (name, what) =>
    `${name} leaves ${what} in the state it was in.`,
  creates: (name, what = "") =>
    what.startsWith("List<")
      ? `${name} gives ${one(what)}, new each time.`
      : `${name} gives a new ${what} each time.`,
  protocol: (name, what) => `${name} keeps to ${what}.`,
  "same-answers": (name) => `${name} answers the same for the same.`,
  "event-whole": (name) =>
    `${name || "Each event"} happens as a whole, or not at all.`,
  fair: (_, what) => `${what} comes at some time if it stays possible.`,
  progress: () => "As long as something can happen, something does.",
  "time-steps": (_, what) => `Time passes in steps of ${what}.`,
  scenario: (_, what = "") =>
    `As you said with this run: ${what}${/[.!?]$/.test(what) ? "" : "."}`,
};
/** "calls: at most 2": a unit is a name of the design's own. */
const muchOf = ({ what, amount, quality }: Taken) =>
  `${what}: ${quality === "exact" ? "exactly" : "at most"} ${amount}`;
const times = (what: string | undefined) =>
  what === "1" ? "once" : `${what} times`;
/** Being cancelled is no outcome that it gives. */
function whenEnded(named: readonly string[]): string {
  const ends = named.filter((end) => end !== "Cancelled"),
    isCancelled = ends.length < named.length;
  // An answer without a name of its own.
  const isPlain = ["Unit", "Return"].includes(ends.join());
  return [
    ...(ends.length
      ? [isPlain ? "when it answers" : `when it ends as ${either(ends)}`]
      : []),
    ...(isCancelled ? ["when it is cancelled"] : []),
  ].join(" or ");
}

const nameOf = ({ of }: Taken) => of?.slice(of.lastIndexOf("#") + 1) ?? "";

/** Above what a check leaves out. */
export const looksNotAt = "It does not look at:";
const leftOut: Record<string, (limit: Limit) => string> = {
  "one-instance": () => "Two at the same time: one alone was tried.",
  "safety-only": () =>
    "Whether anything ever gets done: only whether something forbidden can happen.",
  "fixed-parameters": ({ sizes = [] }) =>
    `Any other than ${sizes.map(({ name, value }) => `${name} = ${value}`).join(", ")}.`,
  "chosen-scope": ({ names = [] }) =>
    `Other values than those chosen for ${names.join(", ")}.`,
  "nothing-asked": () =>
    "Anything but that it runs: it asserts nothing, and no rule is linked to it.",
};
export const limitSentence = (limit: Limit): string =>
  (Object.hasOwn(leftOut, limit.kind) ? leftOut[limit.kind] : undefined)?.(
    limit,
  ) ?? `${limit.kind}.`;

export function takenSentence(taken: Taken): string {
  const name = nameOf(taken),
    words = Object.hasOwn(said, taken.kind)
      ? said[taken.kind as TakenKind]
      : undefined;
  if (words) return words(name, taken.what, taken);
  const what = taken.what === undefined ? "" : `, ${taken.what}`;
  return `${name ? `${name}: ` : ""}${taken.kind}${what}.`;
}

/** So many names stand in one sentence. */
const mostNames = 5;
const namesOf = (taken: readonly Taken[]) =>
  listed(
    taken.length > mostNames
      ? [
          ...taken.slice(0, mostNames - 1).map(nameOf),
          `${taken.length - mostNames + 1} more`,
        ]
      : taken.map(nameOf),
  );
/** One line of what a result takes for granted, and all that it stands for. */
export interface TakenLine {
  readonly says: string;
  readonly taken: readonly Taken[];
}
/** The lines: an operation that says something of its own has one; those that
 * always answer, and the effects of several, have one together. */
export function takenLines(takes: readonly Taken[]): TakenLine[] {
  const lines: TakenLine[] = [];
  const together = (
    taken: readonly Taken[],
    says: (names: string) => string,
  ) => {
    if (taken.length > 1) lines.push({ says: says(namesOf(taken)), taken });
    else lines.push(...taken.map(alone));
  };
  const alone = (one: Taken) => ({ says: takenSentence(one), taken: [one] });
  const isEffect = ({ kind }: Taken) => kind === "effects";
  const answers = ({ kind, ends }: Taken) =>
    kind === "outcomes" && ends === undefined;
  for (const one of takes) {
    const same = takes.filter(
      ({ kind, of, what }) =>
        kind === "rounds" && of === one.of && what === one.what,
    );
    if (isEffect(one) || answers(one)) continue;
    if (one.kind !== "rounds" || same.length === 1) lines.push(alone(one));
    else if (one === same[0])
      lines.push({
        says: `The loops in ${nameOf(one)} go round at most ${times(one.what)} each.`,
        taken: same,
      });
  }
  together(takes.filter(answers), (names) => `${names} always answer.`);
  const effects = takes.filter(isEffect);
  together(effects, (names) =>
    effects.some(({ effects }) => effects !== undefined)
      ? `${names} do nothing outside but the effects that they name.`
      : `${names} do nothing outside.`,
  );
  return lines;
}

/** Beside a list that has all that is in reach. */
export const takesAllInReach =
  "Which of these it needs was not tried one by one, so this can be more than it needs.";

/** "Established" alone says too much where something is taken for granted, and
 * too little where nothing is called. */
export const outcomeWords = ({
  outcome,
  analysisKind,
  propertyId,
  takes,
  exhaustive,
}: AnalysisResult): string => {
  if (outcome === "no_counterexample" && propertyId.endsWith("/state-domains"))
    return exhaustive
      ? "no value leaves the limits it was given"
      : "no value left the limits it was given in any sample";
  if (outcome !== "established" || !takes) return outcome;
  if (analysisKind === "types-effects-outcomes")
    return takes.length ? "every outcome is handled" : "its types fit together";
  return takes.length ? "holds" : outcome;
};
/** Whether it says that something is so, as far as it was looked for. */
export const isSaidToHold = ({ outcome }: AnalysisResult) =>
  outcome === "established" || outcome === "no_counterexample";
/** The same for a search, which tries. */
export const standsWords = (result: AnalysisResult): string =>
  outcomeWords(result) !== "no_counterexample"
    ? outcomeWords(result)
    : result.exhaustive
      ? "every state was tried, and none breaks it"
      : "no sample broke it";
