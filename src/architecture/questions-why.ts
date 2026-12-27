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
  decisionOf,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";
import type { PlanItem } from "./schema.js";

/** One thing that was decided or told. */
export interface Reason {
  /** What stands, in one line, and all of it where that is more. */
  because: string;
  text?: string;
  by?: Who;
  agreedWith?: string;
  at?: string;
  question?: string;
  questionTitle?: string;
  /** The other worktree the question is from. */
  askedIn?: string;
  /** Another worktree gave the answer, and the plan does not have it yet. */
  notInPlanYet?: true;
  decision?: string;
  /** What the answer was, where the plan was changed to something else. */
  overruled?: { title: string; by?: string };
  /** What whoever offered the choices would have taken. */
  pick?: { by?: string; title: string; why?: string };
  notTaken: { title: string; means?: string }[];
  /** What stood earlier, the latest first. */
  before: { title: string; by?: string; at?: string }[];
  /** What was said since, the latest first. */
  since: { by: string; at: string; words: string }[];
  /** How one gets there from what was asked about, each step in words. */
  way: string[];
}
/** What was asked and is not decided. */
export interface Undecided {
  id: string;
  title: string;
  /** Whom it waits for; none for a decision that is proposed. */
  waitsFor?: string;
  askedIn?: string;
  way: string[];
}
export interface Why {
  about: string;
  /** What it was taken for. */
  is: "record" | "code" | "words";
  /** The place in the code. */
  place?: { path: string; line?: number; symbol?: string };
  /** The nearest first. */
  reasons: Reason[];
  reasonsTotal: number;
  undecided: Undecided[];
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
  linked: { record: string; how: string }[];
  notes: string[];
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
/** What `about` names in the code, by the graph's own selectors. */
async function inCode(
  root: string,
  input: CodeLinkOptions,
  about: string,
): Promise<Extract<Target, { is: "code" }> | undefined> {
  const at = /^(.+?):(\d+)(?::\d+)?$/.exec(about),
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
          id: `symbol:${id}`,
          title: `${identity} in ${file}`,
        })),
        fitsTotal: Math.max(matches.length, inputs?.[0]?.totalAtLeast ?? 0),
      };
    return text === undefined ? undefined : { is: "code", place };
  }
  const isFile = symbol.kind === "module";
  const now = textOf(root, symbol.file) ?? "";
  if (!isFile) {
    place.symbol = symbol.identity;
    place.within = [
      lineAt(now, symbol.range.start),
      lineAt(now, symbol.range.end),
    ];
  }
  place.path = symbol.file;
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
    for (const one of of) {
      place.linked.push({
        record: bare(one.record),
        how: how(one.symbol.identity),
      });
      if (one.state !== "ok" && one.state !== "moved")
        place.notes.push(
          `The code linked to ${bare(one.record)} is ${one.state} since it was linked.`,
        );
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
  let starts: { record: string; how: string }[] = [];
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
    why.notes.push(...new Set(notes));
    const asked = askedAt(now, target.place);
    for (const one of asked.found) add(one);
    why.notes.push(...asked.lost.slice(0, reasonsShown));
    starts = linked;
  } else {
    const one = named(now, about)!;
    if (isQuestion(one)) add({ subject: one, way: [], rank: 0 });
    else if (one.kind === "question" || one.kind === "decision")
      add({ subject: subjectOf(now, one), way: [], rank: 0 });
    else starts = [{ record: one.id, how: "" }];
  }
  const passed = climb(now, starts, add);
  const all = [...found.values()].sort((a, b) => a.rank - b.rank);
  const isDirect = target.is === "record" && !starts.length;
  const said = all.filter((one) => says(now, one, isDirect));
  why.reasonsTotal = said.length;
  why.reasons = said.slice(0, reasonsShown).map((one) => reasonOf(now, one));
  why.undecided = all
    .filter((one) => !said.includes(one))
    .flatMap((one) => undecided(now, one))
    .slice(0, reasonsShown);
  if (!said.length)
    why.nearest = passed
      .filter(({ detail }) => detail.trim())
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
  starts: readonly { record: string; how: string }[],
  add: (one: Omit<Found, "id">) => void,
): PlanItem[] {
  const { records } = now.plan;
  const passed = new Map<string, PlanItem>();
  let level = starts.map(({ record, how }) => ({
    record,
    way: how ? [`${record}: ${how}`] : [],
  }));
  for (let rank = 1; level.length; rank++) {
    const next: typeof level = [];
    let isSaid = false;
    for (const { record: id, way } of level) {
      const record = records.record(id);
      if (!record || passed.has(id)) continue;
      passed.set(id, record);
      const outward = records.connectionsNear([id]).get(id) ?? [];
      const beside = [
        ...outward.map(({ to }) => bare(to)),
        ...records.connectionsInto(id).map(({ from }) => bare(from)),
      ];
      for (const other of new Set(beside)) {
        const { kind } = records.progressFacts(other) ?? {};
        if (kind !== "question" && kind !== "decision") continue;
        const subject = subjectOf(now, records.record(other)!);
        const one = { subject, way, rank };
        add(one);
        isSaid ||= says(now, one, false);
      }
      for (const { to, kind } of outward)
        if (kind === "satisfies" || kind === "part-of")
          next.push({
            record: bare(to),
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
  for (const { kind, target } of record.links) {
    if (kind !== "satisfies" || !target.startsWith("plan:")) continue;
    const question = now.plan.records.record(bare(target));
    if (
      question?.kind === "question" &&
      (decisionOf(now, question.id) === record.id ||
        questionFrom(now, question).answer?.decision === record.id)
    )
      return questionFrom(now, question);
  }
  return record;
}
function says(
  now: Reading,
  { subject }: Pick<Found, "subject">,
  isDirect: boolean,
): boolean {
  if (isQuestion(subject))
    return !!subject.answer && subject.stands !== "set-aside";
  // A decision that was given up is told only to whoever asks about it.
  const state = now.judge.progress(subject.id);
  return isDirect ? !!subject.detail.trim() : isSettled(state);
}
const isSettled = (state: string) => ["accepted", "built"].includes(state);
function undecided(now: Reading, { subject, way }: Found): Undecided[] {
  if (!isQuestion(subject))
    return subject.status === "superseded"
      ? []
      : [{ id: subject.id, title: subject.title, way }];
  if (subject.stands === "set-aside") return [];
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
/** The questions asked about a place in a file. A line is known by its words,
 * where they are there once. Else nobody can say where it is now: such a
 * question is only named (`lost`), and is no reason for another line. */
function askedAt(
  now: Reading,
  place: Place,
): { found: Omit<Found, "id">[]; lost: string[] } {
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
    lost: string[] = [];
  for (const question of everyQuestion(now)) {
    const near: { rank: number; how: string }[] = [];
    let wasAt: number | undefined;
    for (const { about = [] } of turnsOf(question.asked, question.answers))
      for (const one of about) {
        if (one.of !== "file" || one.path !== path) continue;
        const at = whereIs(one.text);
        if (typeof one.line !== "number")
          near.push({
            rank: isWhole ? 0 : afterRecords,
            how: "asked about this file",
          });
        else if (at === undefined) wasAt ??= one.line;
        else if (at === line)
          near.push({ rank: 0, how: "asked about this line" });
        else if (within && at >= within[0] && at <= within[1])
          near.push({ rank: 0.5, how: `asked about line ${at}, in ${symbol}` });
        else if (isWhole) near.push({ rank: 0, how: `asked about line ${at}` });
      }
    if (isWhole && wasAt !== undefined)
      near.push({ rank: 0.5, how: `asked about line ${wasAt} as it was then` });
    const [nearest] = near.sort((a, b) => a.rank - b.rank);
    if (nearest)
      found.push({ subject: question, way: [nearest.how], rank: nearest.rank });
    else if (wasAt !== undefined)
      lost.push(
        `${question.record.id} “${question.record.title}” was asked about line ${wasAt} of this file as it was then: where that is now is not known.`,
      );
  }
  return { found, lost };
}
/** Of the file as a whole, asked about a place in it: after all records. */
const afterRecords = 1000;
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
      isSettled(now.judge.progress(record.id)) &&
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

function reasonOf(now: Reading, { subject, way }: Found): Reason {
  if (!isQuestion(subject))
    return {
      because: subject.title,
      ...(subject.detail.trim() ? { text: cut(subject.detail.trim()) } : {}),
      decision: subject.id,
      notTaken: [],
      before: [],
      since: [],
      way: isSettled(now.judge.progress(subject.id))
        ? way
        : [...way, `${subject.id} is ${subject.status}`],
    };
  const { record, asked, answers, owner, overruled, talk } = subject,
    answer = subject.answer!;
  const turns = turnsOf(asked, answers);
  const offer = turns.findLast((turn) => !!turn.choices),
    pick = offer?.choices?.find(({ id }) => id === offer.pick?.choice);
  const since = talkSince(
    talk.places,
    talk.name,
    lastAnswer(answers)?.at ?? asked.at ?? "",
  );
  return {
    because: answer.title,
    ...(answer.text && answer.text !== answer.title
      ? { text: cut(answer.text) }
      : {}),
    ...(answer.by ? { by: answer.by } : {}),
    ...(answer.agreedWith ? { agreedWith: answer.agreedWith } : {}),
    ...(answer.at ? { at: answer.at } : {}),
    question: record.id,
    questionTitle: record.title,
    ...(owner ? { askedIn: owner.from.name } : {}),
    ...(subject.isNews ? { notInPlanYet: true } : {}),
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
    notTaken: (offer?.choices ?? [])
      .filter(({ title }) => title !== answer.title)
      .slice(0, listed)
      .map(({ title, means }) => ({
        title,
        ...(means ? { means: cut(means, 600) } : {}),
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
    way,
  };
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
