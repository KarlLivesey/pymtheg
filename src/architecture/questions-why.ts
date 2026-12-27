// SPDX-License-Identifier: MIT
/** Why something is as it is: what somebody decided and said of a record, a
 * decision, a place in the code, or what a few words find.
 *
 * From code the way goes over its links to the records, from a record to the
 * questions and decisions connected with it, and where nothing is said of it,
 * to what it satisfies and what it is part of. A question asked about a place
 * in a file is found there without any record. Only what is kept is told, with
 * the record it is from; where nothing says why, that is the answer. Reads only,
 * and never what was said only on this machine. */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isFileError } from "../shared/file-errors.js";
import type { GraphSymbol } from "../graph/types.js";
import { openGraph, runGraph } from "./code-links-graph.js";
import { requirementsFor } from "./code-links-list.js";
import { projectRoot } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import * as graphStore from "../graph/store.js";
import { bare } from "./plan-records-read.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  conversation,
  lastAnswer,
  turnsOf,
  type Answer,
  type Who,
} from "./question.js";
import { wordingOf } from "./question-together.js";
import { talkSince } from "./question-talk-files.js";
import {
  decisionsOf,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";
import { settledStatuses } from "./plan-progress.js";
import { shownStates } from "./plan-shown-state.js";
import * as table from "./plan-versions-table.js";
import type { PlanItem } from "./schema.js";

/** One thing that was decided or told. */
export interface Reason {
  /** What stands, in one line. */
  because: string;
  /** What the choice means, in the words of whoever offered it. */
  means?: string;
  /** What each said who decided it, in order: also whose words were agreed to. */
  said: { by?: string; words: string }[];
  /** All of it as the plan has it, where nobody said it in an answer. */
  text?: string;
  by?: Who;
  agreedWith?: string;
  at?: string;
  question?: string;
  questionTitle?: string;
  /** The other worktree the question is from. */
  askedIn?: string;
  /** The open version it is asked in again, and not decided there yet. */
  askedAgainIn?: string;
  /** Another worktree gave the answer, and the plan does not have it yet. */
  notInPlanYet?: true;
  decision?: string;
  /** What the answer was, where the plan was changed to something else. */
  overruled?: { title: string; by?: string };
  /** What whoever offered the choices would have taken. */
  pick?: { by?: string; title: string; why?: string };
  /** That is what was taken: its reason is one for what stands. */
  tookPick?: true;
  notTaken: { title: string; means?: string; isPick?: true }[];
  /** What stood earlier, the latest first. */
  before: { title: string; by?: string; at?: string }[];
  /** What was said since, the latest first. */
  since: { by: string; at: string; words: string }[];
  /** How one gets there from what was asked about, each step in words. */
  way: string[];
  /** Why it may not be about the code as it is now. */
  caution?: string;
}
/** What was said of it and does not stand. */
export interface Fallen {
  id: string;
  title: string;
  /** As the plan shows it: proposed, dropped, superseded, … */
  state: string;
  supersededBy?: string;
  /** What it says, or what a question was answered with. */
  note?: string;
}
/** What was asked and is not decided. */
export interface Undecided {
  id: string;
  title: string;
  waitsFor?: string;
  askedIn?: string;
  way: string[];
}
export interface Why {
  about: string;
  /** What it was taken for. */
  is: "record" | "code" | "words";
  /** The place in the code. */
  place?: {
    path: string;
    line?: number;
    symbol?: string;
    /** The line to ask about as it is now, with the words it is found by later,
     * and whether they are in the file only there. None where that cannot be
     * told for certain. */
    asks?: { line: number; text: string; isOnce?: true };
  };
  /** The nearest first. */
  reasons: Reason[];
  reasonsTotal: number;
  undecided: Undecided[];
  /** Said of it, and no reason: where nothing else is, or it was asked about. */
  fallen: Fallen[];
  /** Where it fits several: none is taken for it. */
  fits?: { id: string; title: string }[];
  fitsTotal?: number;
  /** Where nothing says why: the records nearest to it, and what they say. */
  nearest: { record: string; title: string; note: string }[];
  /** What limits the answer, in words. */
  notes: string[];
  revision: string;
}
const reasonsShown = 5,
  fitsShown = 10,
  listed = 10;
const cut = (text: string, length = 2000) =>
  text.length > length ? text.slice(0, length - 1) + "…" : text;

/** A place in the code, with the records that are linked to it. */
interface Place {
  path: string;
  line?: number;
  symbol?: string;
  /** The lines that symbol is in, the first and the last. */
  within?: readonly [number, number];
  linked: Start[];
  notes: string[];
}
/** A record from which the way goes on. */
interface Start {
  record: string;
  how: string;
  caution?: string;
}
type Target =
  | { is: "record" }
  | { is: "words" }
  | { is: "code"; place: Place }
  | { is: "code"; fits: NonNullable<Why["fits"]>; fitsTotal: number };

export async function whyOf(
  input: CodeLinkOptions & { about: string },
): Promise<Why> {
  const about = input.about.trim();
  if (!about || about.length > 1000)
    throw new PlanVersionError(
      "invalid-input",
      "Why what? Give a record, a place or symbol in the code, or a few words.",
    );
  const root = await projectRoot(input.root);
  const isRecord = await reading(input, (now) => !!named(now, about));
  const target: Target = isRecord
    ? { is: "record" }
    : ((await inCode(root, input, about)) ?? { is: "words" });
  return reading(input, (now) => answer(now, about, target));
}
const named = (now: Reading, id: string): PlanItem | Question | undefined =>
  now.plan.records.record(bare(id)) ??
  questionsElsewhere(now).find((one) => one.record.id === id);

const lineAt = (text: string, offset: number) =>
  text.slice(0, offset).split("\n").length;
/** A file of the project as it is now; none where it cannot be read. */
function textOf(root: string, path: string): string | undefined {
  try {
    const file = join(root, path);
    return statSync(file).isFile() ? readFileSync(file, "utf8") : undefined;
  } catch (error) {
    if (isFileError(error)) return undefined;
    throw error;
  }
}
/** The first and the last line of a symbol in its file as it is now. If the
 * file has changed since it was indexed, that is known only of what stands
 * whole above the first line that changed, or below the last. */
function whereNow(
  root: string,
  { file, range: { start, end } }: GraphSymbol,
): readonly [number, number] | undefined {
  const text = textOf(root, file),
    graph = text === undefined ? undefined : openGraph(root);
  if (text === undefined || !graph) return undefined;
  let indexed: string | undefined;
  try {
    indexed = graphStore.fileSnapshot(graph, file)?.text;
  } finally {
    graphStore.close(graph);
  }
  if (indexed === undefined) return undefined;
  const was = indexed.split("\n"),
    is = text.split("\n"),
    shorter = Math.min(was.length, is.length);
  let above = 0,
    below = 0;
  while (above < shorter && was[above] === is[above]) above++;
  while (below < shorter - above && was.at(-1 - below) === is.at(-1 - below))
    below++;
  const first = lineAt(indexed, start),
    last = lineAt(indexed, end),
    moved = is.length - was.length;
  if (last <= above) return [first, last];
  return first > was.length - below ? [first + moved, last + moved] : undefined;
}
/** What `about` names in the code, by the graph's own selectors. */
async function inCode(
  root: string,
  input: CodeLinkOptions,
  about: string,
): Promise<Extract<Target, { is: "code" }> | undefined> {
  const at = about.startsWith("symbol:")
      ? null
      : /^(.+?):(\d+)(?::\d+)?$/.exec(about),
    path = (at?.[1] ?? about).replace(/^\.\//, ""),
    line = at ? Number(at[2]) : undefined;
  const isInside = !/^\/|\\|(^|\/)\.\.(\/|$)/.test(path),
    text = isInside ? textOf(root, path) : undefined;
  if (text === undefined && /\s/.test(about)) return undefined;
  const place: Place = {
    path,
    ...(line === undefined ? {} : { line }),
    linked: [],
    notes: [],
  };
  const graph = openGraph(root);
  if (!graph) {
    if (text === undefined) return undefined;
    place.notes.push(
      "The code has not been indexed yet: its links are unread.",
    );
    return { is: "code", place };
  }
  graphStore.close(graph);
  const { signal } = input;
  const response = await runGraph(
    {
      command: "symbol",
      args: [line === undefined ? about : `${path}:${line}`],
      root,
      noSync: input.noSync ?? false,
    },
    signal,
  );
  const { symbol, inputs } = (response.data ?? {}) as {
    symbol?: GraphSymbol;
    inputs?: { matches?: GraphSymbol[]; totalAtLeast?: number }[];
  };
  if (!symbol) {
    const matches = inputs?.[0]?.matches ?? [];
    if (response.status === "ambiguous" && matches.length)
      return {
        is: "code",
        fits: matches.slice(0, fitsShown).map(({ id, identity, file }) => ({
          id,
          title: `${identity} in ${file}`,
        })),
        fitsTotal: Math.max(matches.length, inputs?.[0]?.totalAtLeast ?? 0),
      };
    return text === undefined ? undefined : { is: "code", place };
  }
  const isFile = symbol.kind === "module";
  place.path = symbol.file;
  if (!isFile) {
    const within = whereNow(root, symbol);
    if (!within)
      place.notes.push(
        `${symbol.file} has changed since it was indexed: where ${symbol.identity} is now is not known.`,
      );
    // What is on a line now is not told by an older index.
    if (
      line !== undefined &&
      !(within && line >= within[0] && line <= within[1])
    )
      return { is: "code", place };
    place.symbol = symbol.identity;
    if (within) place.within = within;
  }
  await addLinked(root, input, place, symbol, isFile && line === undefined);
  return { is: "code", place };
}
/** The records linked to a symbol, or else to what encloses it, the nearest
 * first; of a file as a whole, all that are linked in it. */
async function addLinked(
  root: string,
  { signal }: CodeLinkOptions,
  place: Place,
  symbol: GraphSymbol,
  isWhole: boolean,
) {
  const stored = { root, noSync: true, ...(signal ? { signal } : {}) };
  const { touched } = await requirementsFor({ ...stored, file: symbol.file });
  if (!touched.length) return;
  const idOf = (one: (typeof touched)[number]) =>
    "graphId" in one.symbol ? one.symbol.graphId : undefined;
  const add = (of: typeof touched, how: (identity: string) => string) => {
    for (const { record, symbol, state } of of) {
      const id = bare(record);
      // What is not there any more says nothing of what is there now.
      if (state === "missing") {
        place.notes.push(
          `${symbol.identity}, which was linked to ${id}, is not in ${place.path} any more.`,
        );
        continue;
      }
      const isSure = state === "ok" || state === "moved";
      place.linked.push({
        record: id,
        how: how(symbol.identity),
        ...(isSure
          ? {}
          : {
              caution:
                state === "changed"
                  ? `The code has changed since it was linked to ${id}: this may be about how it was then.`
                  : `Whether the code is still what was linked to ${id} cannot be told (${state}).`,
            }),
      });
    }
  };
  if (isWhole) return add(touched, (identity) => `${identity} is linked to it`);
  const response = await runGraph(
    { ...stored, command: "file", args: [symbol.file], limit: 10000 },
    signal,
  );
  const around = ((response.data?.symbols ?? []) as GraphSymbol[])
    .filter(
      ({ id, range }) =>
        id !== symbol.id &&
        range.start <= symbol.range.start &&
        range.end >= symbol.range.end,
    )
    .sort(
      (a, b) => a.range.end - a.range.start - (b.range.end - b.range.start),
    );
  for (const one of [symbol, ...around]) {
    const own = touched.filter((touch) => idOf(touch) === one.id);
    if (!own.length) continue;
    return add(own, (identity) =>
      one === symbol
        ? `${identity} is linked to it`
        : `${symbol.identity} is not linked, ${identity} around it is`,
    );
  }
  place.notes.push(
    `Nothing links ${symbol.identity} to the plan; other code in ${symbol.file} is linked.`,
  );
}

/** Something that may say why, once each however one gets there. */
interface Found {
  id: string;
  subject: Question | PlanItem;
  way: string[];
  caution?: string | undefined;
  /** The lower the nearer. */
  rank: number;
}
const isQuestion = (one: Question | PlanItem): one is Question =>
  "asked" in one && "said" in one;

function answer(now: Reading, about: string, target: Target): Why {
  const why: Why = {
    about,
    is: target.is,
    reasons: [],
    reasonsTotal: 0,
    undecided: [],
    fallen: [],
    nearest: [],
    notes: [],
    revision: now.plan.revision,
  };
  if ("fits" in target)
    return { ...why, fits: target.fits, fitsTotal: target.fitsTotal };
  const found = new Map<string, Found>();
  const add = (one: Omit<Found, "id">) => {
    const id = isQuestion(one.subject) ? one.subject.record.id : one.subject.id;
    if (!found.has(id)) found.set(id, { id, ...one });
  };
  let starts: Start[] = [];
  if (target.is === "words") {
    const fits = findWords(now, about);
    if (fits.length > 1)
      return {
        ...why,
        fits: fits
          .slice(0, fitsShown)
          .map((one) =>
            isQuestion(one)
              ? { id: one.record.id, title: one.record.title }
              : { id: one.id, title: one.title },
          ),
        fitsTotal: fits.length,
      };
    if (fits[0]) add({ subject: fits[0], way: [], rank: 0 });
  } else if (target.is === "code") {
    const { path, line, symbol, linked, notes } = target.place;
    why.place = {
      path,
      ...(line === undefined ? {} : { line }),
      ...(symbol === undefined ? {} : { symbol }),
    };
    const asks = line ?? target.place.within?.[0],
      lines = asks
        ? (textOf(now.root, path) ?? "").split("\n").map((one) => one.trim())
        : [],
      text = asks && lines[asks - 1];
    if (text) {
      const isOnce = lines.indexOf(text) === lines.lastIndexOf(text);
      why.place.asks = {
        line: asks,
        text: text.slice(0, 500),
        ...(isOnce ? { isOnce } : {}),
      };
    }
    why.notes.push(...new Set(notes));
    const asked = askedAt(now, target.place);
    for (const one of asked.found) add(one);
    why.notes.push(...asked.others.slice(0, reasonsShown));
    starts = linked;
  } else {
    const one = named(now, about)!;
    if (isQuestion(one)) add({ subject: one, way: [], rank: 0 });
    else {
      // What it says itself, and then what was asked about it.
      if (one.kind === "question" || one.kind === "decision")
        add({ subject: subjectOf(now, one), way: [], rank: 0 });
      starts = [{ record: one.id, how: "" }];
    }
  }
  const passed = climb(now, starts, add);
  const all = [...found.values()].sort((a, b) => a.rank - b.rank);
  const said = all.filter((one) => says(now, one.subject));
  why.reasonsTotal = said.length;
  why.reasons = said.slice(0, reasonsShown).map((one) => reasonOf(now, one));
  why.undecided = all
    .filter((one) => !said.includes(one))
    .flatMap((one) => undecided(now, one))
    .slice(0, reasonsShown);
  why.fallen = all
    .filter((one) => !said.includes(one) && (!said.length || !one.rank))
    .flatMap((one) => fallen(now, one))
    .slice(0, reasonsShown);
  if (!said.length)
    why.nearest = passed
      .filter(({ id, detail }) => detail.trim() && !found.has(id))
      .slice(0, 3)
      .map(({ id, title, detail }) => ({
        record: id,
        title,
        note: cut(detail.trim(), 600),
      }));
  return why;
}

/** From records to what is connected with them, and on from each to what it
 * satisfies and is part of, until something says why. Returns the records it
 * passed. */
function climb(
  now: Reading,
  starts: readonly Start[],
  add: (one: Omit<Found, "id">) => void,
): PlanItem[] {
  const { records } = now.plan;
  const passed = new Map<string, PlanItem>();
  let level = starts.map(({ record, how, caution }) => ({
    record,
    caution,
    way: how ? [`${record}: ${how}`] : [],
  }));
  for (let rank = 1; level.length; rank++) {
    const next: typeof level = [];
    let isSaid = false;
    for (const { record: id, way, caution } of level) {
      const record = records.record(id);
      if (!record || passed.has(id)) continue;
      passed.set(id, record);
      // It can be what was decided itself: then nothing is nearer. But not a
      // question that something on the way here answers.
      if (record.kind === "question" || record.kind === "decision") {
        const subject = subjectOf(now, record);
        const answered = isQuestion(subject) ? subject.answer?.decision : "";
        if (!answered || answered === id || !passed.has(answered)) {
          add({ subject, way, rank: rank - 0.5, caution });
          isSaid ||= says(now, subject);
        }
      }
      const outward = records.connectionsNear([id]).get(id) ?? [];
      // What only waits for this record, or takes its place, is none of its
      // reasons.
      const beside = [
        ...outward
          .filter(({ kind }) => kind === "depends-on" || kind === "satisfies")
          .map(({ to }) => bare(to)),
        ...records
          .connectionsInto(id)
          .filter(({ kind }) => kind === "supports" || kind === "satisfies")
          .map(({ from }) => bare(from)),
      ];
      for (const other of new Set(beside)) {
        const { kind } = records.progressFacts(other) ?? {};
        if (kind !== "question" && kind !== "decision") continue;
        const subject = subjectOf(now, records.record(other)!);
        // Nor is what this record itself answers.
        if (isQuestion(subject) && subject.answer?.decision === id) continue;
        add({ subject, way, rank, caution });
        isSaid ||= says(now, subject);
      }
      for (const { to, kind } of outward)
        if (kind === "satisfies" || kind === "part-of")
          next.push({
            record: bare(to),
            caution,
            way: [
              ...way,
              `${bare(to)}: ${id} ${kind === "satisfies" ? "satisfies it" : "is part of it"}`,
            ],
          });
    }
    if (isSaid) break;
    level = next;
  }
  return [...passed.values()];
}
/** A decision that answers a question is told with the question. */
function subjectOf(now: Reading, record: PlanItem): Question | PlanItem {
  if (record.kind === "question") return questionFrom(now, record);
  if (!stands(now, record)) return record;
  for (const { kind, target } of record.links) {
    if (kind !== "satisfies" || !target.startsWith("plan:")) continue;
    const question = now.plan.records.record(bare(target));
    if (
      question?.kind === "question" &&
      (decisionsOf(now, question.id).at(-1) === record.id ||
        questionFrom(now, question).answer?.decision === record.id)
    )
      return questionFrom(now, question);
  }
  return record;
}
/** The state a record is shown with everywhere: the open version can have
 * dropped what its own status still accepts. */
function stateOf(now: Reading, record: PlanItem): string {
  if (!now.store || !now.code) return record.status;
  const [shown] = shownStates(now.store.db, now.plan, now.code, [record]);
  return shown![1].state;
}
const stands = (now: Reading, record: PlanItem) => {
  const state = stateOf(now, record);
  return settledStatuses.has(state) || state === "built";
};
const says = (now: Reading, subject: Question | PlanItem): boolean =>
  isQuestion(subject)
    ? !!subject.answer && subject.stands !== "set-aside"
    : stands(now, subject);
/** What is said and does not stand; nothing of a question that is open. */
function fallen(now: Reading, { subject }: Found): Fallen[] {
  if (isQuestion(subject)) {
    const { record, asked, setAside, owner } = subject;
    if (!setAside) return [];
    const state =
      setAside === "withdrawn" && asked.withdrawn
        ? "withdrawn"
        : owner
          ? "set aside"
          : stateOf(now, record);
    return [{ id: record.id, title: record.title, state }];
  }
  const state = stateOf(now, subject);
  const [by] = now.plan.records
    .connectionsInto(subject.id)
    .filter(({ kind }) => kind === "supersedes");
  return [
    {
      id: subject.id,
      title: subject.title,
      state,
      ...(by && state === "superseded" ? { supersededBy: bare(by.from) } : {}),
      ...(subject.detail.trim()
        ? { note: cut(subject.detail.trim(), 600) }
        : {}),
    },
  ];
}
function undecided(now: Reading, { subject, way }: Found): Undecided[] {
  if (!isQuestion(subject) || subject.stands === "set-aside" || subject.answer)
    return [];
  return [
    {
      id: subject.record.id,
      title: subject.record.title,
      ...(subject.waitsFor === null ? {} : { waitsFor: subject.waitsFor }),
      ...(subject.owner ? { askedIn: subject.owner.from.name } : {}),
      way,
    },
  ];
}

/** Every question that can be seen from here. */
function* everyQuestion(now: Reading): Iterable<Question> {
  for (const record of now.plan.records.ofKinds(questions))
    yield questionFrom(now, record);
  yield* questionsElsewhere(now);
}
/** The questions asked about a place in a file: about this line, or in this
 * symbol, or of a file as a whole anywhere in it. One that was asked about
 * another place is only named (`others`). A line is known by its words, where
 * they are there once; else nobody can say where it is now. */
function askedAt(
  now: Reading,
  place: Place,
): { found: Omit<Found, "id">[]; others: string[] } {
  const { path, line, symbol, within } = place;
  let lines: string[] | undefined;
  const whereIs = (words: unknown) => {
    if (typeof words !== "string" || !words.trim()) return undefined;
    lines ??= (textOf(now.root, path) ?? "").split("\n").map((l) => l.trim());
    const first = lines.indexOf(words.trim());
    return first >= 0 && lines.indexOf(words.trim(), first + 1) < 0
      ? first + 1
      : undefined;
  };
  const isWhole = line === undefined && symbol === undefined;
  const found: Omit<Found, "id">[] = [],
    others: string[] = [];
  for (const question of everyQuestion(now)) {
    let how: string | undefined, other: string | undefined;
    for (const { about = [] } of turnsOf(question.asked, question.answers))
      for (const one of about) {
        if (one.of !== "file" || one.path !== path) continue;
        const at = whereIs(one.text);
        const isInSymbol =
          !!within && at !== undefined && at >= within[0] && at <= within[1];
        if (typeof one.line !== "number") {
          if (isWhole) how ??= "asked about this file";
          else other ??= "this file as a whole";
        } else if (at === undefined) {
          if (isWhole) how ??= `asked about line ${one.line} as it was then`;
          else
            other ??= `line ${one.line} of this file as it was then: where that is now is not known`;
        } else if (at === line) how = "asked about this line";
        else if (isWhole || (line === undefined && isInSymbol))
          how ??= `asked about line ${at}`;
        else if (isInSymbol) other = `line ${at}, also in ${symbol}`;
      }
    const { id, title } = question.record;
    if (how) found.push({ subject: question, way: [how], rank: 0 });
    else if (other) others.push(`${id} “${title}” was asked about ${other}.`);
  }
  return { found, others };
}
/** The questions and decisions in which all of the words are. */
function findWords(now: Reading, about: string): (Question | PlanItem)[] {
  const words = about.toLowerCase().split(/\s+/);
  const hasAll = (texts: readonly (string | undefined)[]) => {
    const text = texts.join("\n").toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const found: (Question | PlanItem)[] = [],
    told = new Set<string>();
  for (const question of everyQuestion(now)) {
    if (question.stands === "set-aside") continue;
    const { record, asked, answers, answer } = question;
    if (answer?.decision) told.add(answer.decision);
    const turns = turnsOf(asked, answers).flatMap(
      ({ words, title, choices }) => [
        words,
        title,
        ...(choices ?? []).flatMap((one) => [one.title, one.means]),
      ],
    );
    if (
      hasAll([
        record.title,
        record.detail,
        answer?.title,
        answer?.text,
        ...turns,
      ])
    )
      found.push(question);
  }
  for (const record of now.plan.records.ofKinds(new Set(["decision"])))
    if (
      !told.has(record.id) &&
      stands(now, record) &&
      hasAll([record.title, record.detail])
    )
      found.push(record);
  // Who gives a title means that one, though others have its words as well.
  const same = found.filter(
    (one) =>
      (isQuestion(one) ? one.record.title : one.title).toLowerCase() ===
      about.toLowerCase(),
  );
  return same.length === 1 ? same : found;
}

function reasonOf(now: Reading, { subject, way, caution }: Found): Reason {
  const how = { way, ...(caution ? { caution } : {}) };
  if (!isQuestion(subject))
    return {
      because: subject.title,
      said: [],
      ...(subject.detail.trim() ? { text: cut(subject.detail.trim()) } : {}),
      decision: subject.id,
      notTaken: [],
      before: [],
      since: [],
      ...how,
    };
  const { record, asked, answers, owner, overruled, talk } = subject,
    answer = subject.answer!;
  const again =
    now.store && !subject.isNews && !owner && stateOf(now, record) === "open"
      ? table.openVersion(now.store.db)?.id
      : undefined;
  const turns = turnsOf(asked, answers);
  // The offer that it is from: a later one has not been answered yet. An answer
  // in other words, or one that the plan gives, names no choice.
  const { choice } = answer,
    offers = turns
      .slice(0, answer.turn ?? subject.said.settled?.turn)
      .filter((turn) => !!turn.choices);
  const offer =
      offers.find(({ choices }) => choices!.some(({ id }) => id === choice)) ??
      offers.at(-1),
    pick = offer?.choices?.find(({ id }) => id === offer.pick?.choice);
  const since = talkSince(
    talk.places,
    talk.name,
    lastAnswer(answers)?.at ?? asked.at ?? "",
  );
  return {
    because: answer.title,
    ...whoseWords(turns, answer),
    ...(answer.by ? { by: answer.by } : {}),
    ...(answer.agreedWith ? { agreedWith: answer.agreedWith } : {}),
    ...(answer.at ? { at: answer.at } : {}),
    question: record.id,
    questionTitle: record.title,
    ...(owner ? { askedIn: owner.from.name } : {}),
    ...(subject.isNews ? { notInPlanYet: true } : {}),
    ...(again === undefined ? {} : { askedAgainIn: again }),
    ...(answer.decision ? { decision: answer.decision } : {}),
    ...(overruled ? { overruled } : {}),
    ...(pick
      ? {
          pick: {
            ...(offer?.by ? { by: offer.by.name } : {}),
            title: pick.title,
            ...(offer?.pick?.why ? { why: cut(offer.pick.why, 600) } : {}),
          },
        }
      : {}),
    ...(pick && pick.id === choice ? { tookPick: true as const } : {}),
    // One of the same title may be what was meant: that is not known.
    notTaken: (offer?.choices ?? [])
      .filter(({ id, title }) => id !== choice && title !== answer.title)
      .slice(0, listed)
      .map(({ id, title, means }) => ({
        title,
        ...(means ? { means: cut(means, 600) } : {}),
        ...(id === pick?.id ? { isPick: true as const } : {}),
      })),
    before: stoodBefore(subject, answers),
    since: since
      .filter(({ words }) => !!words)
      .slice(-3)
      .reverse()
      .map(({ by, at, words }) => ({
        by: by.name,
        at,
        words: cut(words!, 600),
      })),
    ...how,
  };
}
/** What was said, each by whom, and apart from that what the choice means. */
function whoseWords(
  turns: ReturnType<typeof turnsOf>,
  { title, text, turn, choice }: NonNullable<Question["answer"]>,
): Pick<Reason, "means" | "said" | "text"> {
  if (turn === undefined)
    return { said: [], ...(text && text !== title ? { text: cut(text) } : {}) };
  const said: Reason["said"] = [];
  for (let at: number | undefined = turn; at !== undefined; ) {
    const { by, words, choices, agrees }: Partial<Answer> = turns[at]!;
    // An offer's words lead to its choices, and the title says short ones whole.
    if (words && !choices && words !== title)
      said.unshift({ ...(by ? { by: by.name } : {}), words: cut(words) });
    at = agrees !== undefined && agrees < at ? agrees : undefined;
  }
  const means = turns
    .flatMap(({ choices }) => choices ?? [])
    .find(({ id }) => id === choice)?.means;
  return { ...(means ? { means: cut(means, 600) } : {}), said };
}
/** What was settled earlier and is not any more, the latest first. */
function stoodBefore(
  { asked, answer }: Question,
  answers: readonly Answer[],
): Reason["before"] {
  const stood: Reason["before"] = [];
  let last = answer && wordingOf(answer);
  for (let count = answers.length; count && stood.length < 3; count--) {
    const { settled } = conversation(asked, answers.slice(0, count));
    if (!settled || wordingOf(settled) === last) continue;
    last = wordingOf(settled);
    const { by, at } = answers[settled.turn - 1]!;
    stood.push({ title: settled.title, by: by.name, at });
  }
  return stood;
}
