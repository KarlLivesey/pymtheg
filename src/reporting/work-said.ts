// SPDX-License-Identifier: MIT
// How much work a design makes, in words: what it comes to at most, what it is
// allowed, and what the count takes the design's word for. A unit is said by the
// name the design gives it; what that means nobody here knows.
import { formatDuration } from "../language/duration.js";
import { listed } from "./explain-about.js";
import type { AnalysisResult } from "./report.js";
import { takenSentence } from "./taken-sentence.js";
import type { Span } from "../shared/identity.js";
import type { Taken } from "../shared/taken.js";

/** One thing the design says and the count rests on. */
export interface WorkPart {
  /** What it is said of, by its symbol. */
  id: string;
  name: string;
  words: string;
  /** Where the design says it, if the run has that. */
  span?: Span;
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
/** A list of a run. One that was kept can be of a version without it. */
const listOf = (value: unknown) =>
  Array.isArray(value) ? value.filter(object) : undefined;
type Row = Record<string, unknown>;
const is = (row: Row) => {
  const id = typeof row.of === "string" ? row.of : "",
    { start, end, file } = object(row.span) ? row.span : {};
  return {
    ...{ id, name: nameOf(id) },
    ...(typeof file === "string" &&
      typeof start === "number" &&
      typeof end === "number" && { span: { file, start, end } }),
  };
};
/** One part of the count, in words. */
function partOf(
  row: Row,
  metric: string,
  /** Whether it calls nothing. */
  isLone: (id: string) => boolean,
): WorkPart {
  const amount = written(textOf(row.amount)),
    much = `${row.says === "exact" ? "exactly" : "at most"} ${amount}`;
  return {
    ...is(row),
    words:
      row.says === "nothing"
        ? // It says what it costs, only not in this unit.
          `does not name ${metric}, so it counts as none`
        : row.says === "timeout"
          ? `is given up after ${amount} at the latest`
          : row.overhead
            ? `itself${isLone(is(row).id) ? "" : ", beside what it calls,"} makes ${much} each time`
            : `makes ${much} each time`,
  };
}
const inWords: Record<string, (what: string) => string> = {
  callers: (what) => `is only called with ${what}`,
  answers: (what) => `answers with ${what}`,
  rounds: (what) =>
    `goes round its loop at most ${what === "1" ? "once" : `${what} times`}`,
};
/** What the count rests on beside its parts. */
function takenOf(taken: Taken): WorkPart {
  const { kind, what } = taken,
    words = Object.hasOwn(inWords, kind) ? inWords[kind] : undefined;
  return words && what !== undefined
    ? { ...is({ ...taken }), words: words(written(what)) }
    : { id: "", name: "", words: takenSentence(taken).replace(/\.$/, "") };
}
/** These stand with the parts already. */
const ofParts = ["cost", "cost-not-named", "timeout", "overhead"];
/** How it is counted, which is not the design's word. */
function waysOf(rows: readonly Row[], own: string): string[] {
  const how = rows
      .filter(({ way }) => way === "implementations")
      .map((row) =>
        row.number === 1
          ? `${is(row).name} counts as its one implementation in this project does.`
          : `Of the ${textOf(row.number)} implementations of ${is(row).name} in this project the costliest counts.`,
      ),
    cancelled = new Set(
      rows.flatMap((row) => (row.way === "cancel" ? [is(row).id] : [])),
    );
  if (!cancelled.size) return how;
  const others = [...cancelled].filter((id) => id !== own).map(nameOf),
    all = [
      ...(cancelled.has(own) ? [others.length ? nameOf(own) : "It"] : []),
      ...others,
    ];
  return [
    ...how,
    `${listed(all)} can be cancelled at any step, so what is done then is counted on top of all the rest.`,
  ];
}

export function workSaid(
  result: AnalysisResult,
  lone: ReadonlySet<string> = new Set(),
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
  const rows = listOf(w.parts),
    ways = listOf(w.counted),
    isOwn = (row: Row) => is(row).id === id && !row.overhead,
    isTimeout = ({ says }: Row) => says === "timeout";
  const isLone = (one: string) =>
    lone.has(one) || (one === id && callsNothing(w));
  const isKept = rows && ways && result.takes;
  if (isKept) how.push(...waysOf(ways, id));
  else how.push("This run did not record what it takes for granted.");
  const from: WorkSaid["from"] = [...open].some(
    (reason) => unstated.exec(reason)?.[1] === nameOf(id),
  )
    ? "nothing"
    : rows?.some((row) => isOwn(row) && !isTimeout(row)) ||
        (!rows && callsNothing(w))
      ? "its-word"
      : "calls";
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
    how,
    parts: isKept
      ? rows
          .filter((row) => !isOwn(row) && !isTimeout(row))
          .map((row) => partOf(row, metric, isLone))
      : [],
    taken: isKept
      ? [
          ...rows.filter(isTimeout).map((row) => partOf(row, metric, isLone)),
          ...result
            .takes!.filter(({ kind }) => !ofParts.includes(kind))
            .map(takenOf),
        ]
      : [],
    from,
  };
}

const unitOf = (property: string) => property.slice(property.lastIndexOf("/"));
/** The names of what it goes through, its own first. */
const through = (w: Row) =>
  Array.isArray(w.contributors) ? w.contributors.map(String) : [];
const callsNothing = (w: Row) => through(w).length < 2;
/** The operations that a count goes through, with their unit. */
function countedIn(result: AnalysisResult): string[] {
  const w = object(result.witnessOrDerivation)
      ? result.witnessOrDerivation
      : {},
    own = ownerOf(result.propertyId),
    unit = unitOf(result.propertyId),
    rows = listOf(w.parts);
  // A run without the parts has the names alone.
  return rows
    ? rows
        .filter((row) => !row.overhead && is(row).id !== own)
        .map((row) => is(row).id + unit)
    : through(w)
        .slice(1)
        .map((name) => name + unit);
}

/** All that is to be told of a design: each unit for itself, what is over its
 * budget first, then the other flows. What an operation says of its own cost is
 * told with the flows that rest on it, and alone only where none does; one that
 * says nothing of its cost is not told of alone, nor is a unit of which there
 * is none and nothing allowed. */
export function allWork(results: readonly AnalysisResult[]): WorkSaid[] {
  const costs = results.filter((one) => one.analysisKind === "cost"),
    lone = new Set(
      costs.flatMap(({ propertyId, witnessOrDerivation: w }) =>
        object(w) && callsNothing(w) ? [ownerOf(propertyId)] : [],
      ),
    ),
    said = costs.map((one) => workSaid(one, lone)),
    used = new Set(costs.flatMap(countedIn));
  return said
    .filter(
      ({ id, name, property, from, sum, allowed }) =>
        from !== "nothing" &&
        (allowed || !/^(exactly|at most) 0(ms)?\.$/.test(sum)) &&
        !(
          from === "its-word" &&
          (used.has(id + unitOf(property)) || used.has(name + unitOf(property)))
        ),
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
