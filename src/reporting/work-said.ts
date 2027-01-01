// SPDX-License-Identifier: MIT
// How much work a design makes, in words: what it comes to at most, what it is
// allowed, and what the count takes the design's word for. A unit is said by the
// name the design gives it; what that means nobody here knows.
import { formatDuration } from "../language/duration.js";
import { listed } from "./explain-about.js";
import type { AnalysisResult } from "./report.js";

/** One thing the design says and the count rests on. */
export interface WorkPart {
  /** What it is said of, by its symbol. */
  id: string;
  name: string;
  words: string;
}
export interface WorkSaid {
  property: string;
  /** The flow or operation it is of, by its symbol. */
  id: string;
  name: string;
  isOver: boolean;
  /** As the design calls it: its singular nobody here knows, so a number stands
   * behind it and not before. */
  unit: string;
  /** What it comes to, and what is allowed: read together. */
  sum: string;
  allowed: string;
  /** Both as numbers, where both are. */
  scale: { most: number; allowed: number } | null;
  /** How that comes about, and what is not known of it. */
  how: string[];
  parts: WorkPart[];
  /** What else of the design's word it rests on. */
  taken: WorkPart[];
  /** Counted from what it calls; what it states of itself; or it is an
   * operation that states nothing, which is told with the flows that call it. */
  from: "calls" | "its-word" | "nothing";
}

const nameOf = (id: string) => id.slice(id.lastIndexOf("#") + 1);
const ownerOf = (property: string) => {
  const end = property.indexOf("/", property.lastIndexOf("#"));
  return end < 0 ? property : property.slice(0, end);
};
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
/** A number is one here, and its digits in a report that was kept. */
const textOf = (value: unknown) =>
  typeof value === "string"
    ? value
    : typeof value === "bigint" || typeof value === "number"
      ? value.toString()
      : "?";
const isNumber = (text: string) => /^\d+$/.test(text);
/** "2 * N" as one writes it. */
const written = (sum: string) => sum.replaceAll(" * ", " × ");

/** The sum as the checker keeps it, with what is open in it. */
interface Sum {
  vary: Set<string>;
  open: Set<string>;
  /** Without what is open; null where that varies. */
  known: bigint | null;
}
function sumOf(value: unknown): Sum {
  const none: Sum = { vary: new Set(), open: new Set(), known: null };
  if (!object(value)) return none;
  const { kind, terms } = value;
  if (kind === "constant" && isNumber(String(value.value)))
    return { ...none, known: BigInt(String(value.value)) };
  if (kind === "variable")
    return { ...none, vary: new Set([String(value.name)]) };
  if (kind === "unknown")
    return { ...none, open: new Set([String(value.reason)]), known: 0n };
  if (!Array.isArray(terms)) return none;
  const of = terms.map(sumOf),
    known = of.map((one) => one.known);
  return {
    vary: new Set(of.flatMap((one) => [...one.vary])),
    open: new Set(of.flatMap((one) => [...one.open])),
    known: known.some((n) => n === null)
      ? null
      : (known as bigint[]).reduce((a, b) =>
          kind === "multiply" ? a * b : kind === "add" ? a + b : a > b ? a : b,
        ),
  };
}

/** An operation that states no cost at all: then the sum is not known. */
const unstated = /^no \S+ summary for (\S+)$/;
type Note = [form: RegExp, words: (id: string, more: string) => string];
/** What else the checker notes beside a count, in words: of the design's word,
 * or of how it is counted. */
const taken: Note[] = [
  [
    /^Cost contract for (.+) assumes its declared preconditions$/,
    () => "is only called where what it requires holds",
  ],
  [
    /^Result size of (.+) assumes its declared \w+$/,
    () => "gives back no more than it says",
  ],
  [
    /^(.+): time is at most its timeout (.+)$/,
    (_, time) => `is given up after ${time} at the latest`,
  ],
];
const counted: Note[] = [
  [
    /^(.+): \S+ is the maximum over its (\d+) implementation\(s\) in this project$/,
    (id, n) =>
      n === "1"
        ? `${nameOf(id)} counts as its one implementation in this project does.`
        : `Of the ${n} implementations of ${nameOf(id)} in this project the costliest counts.`,
  ],
];
/** The note does not say whose cancel it is, and a caller has it too. */
const cancelled = /^Cancellation may follow any prefix; /;
/** "#price: remote_calls exact 1" */
const promised = /^(.+#[^:/]+): (\S+) (exact|upper) (.+)$/;
function partOf(assumption: string, metric: string): WorkPart | undefined {
  const [, id, of, quality, amount] = promised.exec(assumption) ?? [];
  if (!id || of !== metric) return;
  const name = nameOf(id);
  return {
    ...{ id, name },
    words: amount!.endsWith("(not declared)")
      ? // It says what it costs, only not in this unit.
        `does not name ${metric}, so it counts as none`
      : `makes ${quality === "exact" ? "exactly" : "at most"} ${written(amount!)} each time`,
  };
}

/** What stands for a note of the checker, where one of these is known for it. */
function match(known: readonly Note[], note: string): WorkPart | undefined {
  for (const [form, words] of known) {
    const found = form.exec(note);
    if (!found) continue;
    const [, id = "", more = ""] = found;
    return { id, name: nameOf(id), words: words(id, more) };
  }
  return;
}

export function workSaid(
  result: AnalysisResult,
  /** Those it calls whose cancel it counts; none where that is its own. */
  cancels: readonly string[] = [],
): WorkSaid {
  const w = object(result.witnessOrDerivation)
      ? result.witnessOrDerivation
      : {},
    metric = typeof w.metric === "string" ? w.metric : "work",
    isTime = metric === "time",
    { vary, open, known } = sumOf(w.algebra);
  const amount = (n: string | bigint) =>
      isTime ? formatDuration(BigInt(n)) : BigInt(n).toLocaleString("en"),
    formula = written(textOf(w.expression));
  const most = typeof w.maximum === "string" ? w.maximum : null,
    limits = object(w.bounds) ? w.bounds : {},
    free = [...vary].filter((name) => limits[name] === undefined);
  const budgets = (Array.isArray(w.budgetChecks) ? w.budgetChecks : [])
      .filter(object)
      .map(({ expression, status, inputs }) => ({
        allowed: String(expression),
        status,
        inputs: object(inputs) ? inputs : {},
      })),
    over = budgets.find(({ status }) => status === "exceeded"),
    unsure = budgets.find(({ status }) => status === "unresolved"),
    budget = over ?? unsure ?? budgets[0];
  const id = ownerOf(result.propertyId),
    how: string[] = [];
  const sum = open.size
    ? known
      ? `at most ${amount(known)}, not counting the part that is still open.`
      : "the most is not known."
    : most === null
      ? `${formula}.`
      : `${w.classification === "exact" && !vary.size ? "exactly" : "at most"} ${amount(most)}.`;
  for (const reason of open) {
    const silent = unstated.exec(reason)?.[1];
    how.push(
      silent
        ? `${silent} does not say what it costs.`
        : `Still open: ${reason}.`,
    );
  }
  if (!open.size && most === null)
    how.push(
      free.length
        ? `It grows with ${listed(free)}, and the count has no limit for ${listed(free)} to go by.`
        : "What it comes to at most is not known.",
    );
  if (most !== null && vary.size)
    how.push(
      `${formula}, and ${listed([...vary].map((name) => `${name} is at most ${textOf(limits[name])}`))}.`,
    );
  if (over) {
    const at = Object.entries(over.inputs).map(
      ([name, value]) => `${name} = ${textOf(value)}`,
    );
    if (at.length) how.push(`With ${listed(at)} it is more than is allowed.`);
    if (result.witnessValidation === "unvalidated")
      how.push(
        "Whether a run ever does that much is not known: it was reckoned, not tried.",
      );
  }
  const allowed = budget ? written(budget.allowed) : "";
  if (budget && !over && unsure)
    how.push("Whether it stays within what is allowed is not known.");
  // Two numbers anyone can compare; with an input in them one cannot.
  if (
    budget?.status === "covered" &&
    (most === null || !/^\d+\w*$/.test(allowed))
  )
    how.push("It never comes to more than is allowed.");
  const parts: WorkPart[] = [],
    rests: WorkPart[] = [];
  let from: WorkSaid["from"] = [...open].some(
    (reason) => unstated.exec(reason)?.[1] === nameOf(id),
  )
    ? "nothing"
    : "calls";
  for (const assumption of result.assumptions) {
    const part = partOf(assumption, metric);
    if (cancelled.test(assumption))
      how.push(
        `${cancels.length ? listed(cancels) : "It"} can be cancelled at any step, so what is done then is counted on top of all the rest.`,
      );
    else if (!part) {
      const word = match(taken, assumption),
        way = match(counted, assumption);
      if (way) how.push(way.words);
      else rests.push(word ?? { id: "", name: "", words: assumption });
    } else if (part.id !== id) parts.push(part);
    else from = "its-word";
  }
  return {
    ...{ property: result.propertyId, id, name: nameOf(id), isOver: !!over },
    unit: metric,
    sum,
    allowed: budget
      ? `You allow ${isNumber(allowed) ? BigInt(allowed).toLocaleString("en") : allowed}.`
      : "",
    scale:
      budget && most !== null && isNumber(budget.allowed) && !isTime
        ? { most: Number(most), allowed: Number(budget.allowed) }
        : null,
    ...{ how, parts, taken: rests },
    from,
  };
}

const hasCancel = ({ assumptions }: AnalysisResult) =>
  assumptions.some((note) => cancelled.test(note));
const unitOf = (property: string) => property.slice(property.lastIndexOf("/"));
/** Those a flow calls, also through others, whose own cancel its count has: they
 * have the note, and none that they call has it. */
function cancelsOf(
  result: AnalysisResult,
  /** All that have the note. */
  all: readonly AnalysisResult[],
): string[] {
  if (!hasCancel(result)) return [];
  const unit = unitOf(result.propertyId),
    noted = all.filter(({ propertyId }) => unitOf(propertyId) === unit);
  const calledBy = (of: AnalysisResult) => {
    const w = of.witnessOrDerivation,
      names = object(w) && Array.isArray(w.contributors) ? w.contributors : [];
    return noted.filter(
      (one) => one !== of && names.includes(nameOf(ownerOf(one.propertyId))),
    );
  };
  return calledBy(result)
    .filter((one) => !calledBy(one).length)
    .map(({ propertyId }) => nameOf(ownerOf(propertyId)));
}

/** All that is to be told of a design: each unit for itself, what is over its
 * budget first, then the other flows. What an operation says of its own cost is
 * told with the flows that rest on it, and alone only where none does; one that
 * says nothing of its cost is not told of alone, nor is a unit of which there
 * is none and nothing allowed. */
export function allWork(results: readonly AnalysisResult[]): WorkSaid[] {
  const costs = results.filter((one) => one.analysisKind === "cost"),
    noted = costs.filter(hasCancel),
    said = costs.map((one) => workSaid(one, cancelsOf(one, noted)));
  const used = new Set(
    said.flatMap(({ property, parts }) =>
      parts.map(({ id }) => id + unitOf(property)),
    ),
  );
  return said
    .filter(
      ({ id, property, from, sum, allowed }) =>
        from !== "nothing" &&
        (allowed || sum !== "exactly 0.") &&
        !used.has(id + unitOf(property)),
    )
    .sort(
      (a, b) =>
        Number(b.isOver) - Number(a.isOver) ||
        Number(b.from === "calls") - Number(a.from === "calls"),
    );
}

/** "Counted before this: at most 400." Undefined where that was the
 * same, or this was not counted. */
export function workBefore(
  now: WorkSaid,
  earlier: readonly AnalysisResult[] | undefined,
): string | undefined {
  const same = earlier?.find(
    ({ propertyId, analysisKind }) =>
      analysisKind === "cost" && propertyId === now.property,
  );
  if (!same) return;
  const before = workSaid(same);
  if (before.sum === now.sum) return;
  return `Counted before this: ${before.sum}`;
}
