// SPDX-License-Identifier: MIT
/** The plan's questions as they are read: listed by whom they wait for and how
 * much work each holds up, or one of them whole. What a question is, is
 * question.ts; asking and answering is questions-change.ts. */
import type { CodeLinkOptions } from "./code-links-types.js";
import type { PlanCode } from "./plan-code.js";
import { openWaits } from "./plan-next.js";
import { bare } from "./plan-records-read.js";
import { withPlan } from "./plan-snapshot.js";
import { statusJudge } from "./plan-status.js";
import type { PlanReading } from "./plan-version-shape.js";
import * as table from "./plan-versions-table.js";
import { PlanVersionError } from "./plan-versions.js";
import { waitingFor } from "./plan-waits.js";
import {
  conversation,
  isFor,
  meaningOf,
  questionFields,
  recordsAbout,
  turnsOf,
  type Answer,
  type Asked,
  type Choice,
  type Conversation,
  type Who,
} from "./question.js";
import type { PlanItem } from "./schema.js";
import type { ArchitectureStore } from "./store.js";

/** `answered` also where only another record settles it. */
export type Stands = "waits" | "answered" | "set-aside";

/** A record that a question holds up or that rests on it. */
export interface Resting {
  record: string;
  title: string;
  state: string;
}
export interface QuestionRow {
  question: string;
  title: string;
  stands: Stands;
  /** person, agent, anyone or a name. */
  waitsFor?: string;
  waitsForYou?: true;
  /** Records that wait until it is settled, those behind them too. */
  holdsUp: number;
  askedBy?: string;
  /** How it could be, in one line: the choice that whoever offered them
   * would take, or what somebody suggested since. */
  pick?: { title: string; by: string };
  answer?: string;
  answeredBy?: string;
  /** Whose words the answer is in, where somebody only agreed. */
  agreedWith?: string;
  /** What rests on the answer, counted by how far it is. */
  became?: Record<string, number>;
}
export interface QuestionList {
  revision: string;
  waitsForYou: number;
  waitsForOthers: number;
  answered: number;
  setAside: number;
  items: QuestionRow[];
  offset: number;
  nextOffset: number | null;
}
export interface QuestionDetail {
  question: string;
  title: string;
  situation: string;
  /** The situation is longer than what is given here. */
  situationCut?: true;
  stands: Stands;
  waitsFor?: string;
  asked: Asked;
  /** The choices that count now, and who offered them. */
  offer?: Pick<Answer, "pick" | "meanwhile"> & {
    choices: Choice[];
    by?: string;
  };
  answer?: {
    title: string;
    text: string;
    by: Who;
    /** Whose words they are, where `by` only agreed. */
    agreedWith?: string;
    at: string;
    /** The plan's record of it, where it was decided. */
    decision?: string;
  };
  holdsUp: { total: number; records: Resting[] };
  /** What rests on the answer, held up or not. */
  rests: { total: number; records: Resting[] };
  /** The answers with their number, the latest first. */
  turns: (Answer & { turn: number })[];
  turnsTotal: number;
  nextOffset: number | null;
  /** Records that settle it without having been given as an answer. */
  alsoAnsweredBy: string[];
  revision: string;
}

type ReadInput = CodeLinkOptions;
/** Most records one question is read with. */
const listed = 20;
const situationShown = 6000;
export const questions: ReadonlySet<string> = new Set(["question"]);

/** The plan as its questions are read: code as last indexed, since a
 * question must not wait for an index. */
export interface Reading {
  store: ArchitectureStore;
  plan: PlanReading;
  code: PlanCode;
  judge: ReturnType<typeof statusJudge>;
}
/** `use` on the head plan, or null in a project without one. */
export async function reading<T>(input: ReadInput, use: (now: Reading) => T) {
  try {
    return await withPlan(
      { ...input, noSync: true, storedGraph: true, orEmpty: true },
      false,
      (store, plan, code) =>
        use({ store, plan, code, judge: statusJudge(plan.records, code) }),
    );
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return null;
    throw error;
  }
}

/** A question with what follows from its turns and from the plan. */
interface Question {
  record: PlanItem;
  asked: Asked;
  answers: Answer[];
  isOther: boolean;
  /** From the turns alone. */
  said: Conversation;
  stands: Stands;
  waitsFor: string | null;
  /** The records that settle it. */
  settledBy: string[];
}
export function questionFrom(
  { plan, judge }: Reading,
  record: PlanItem,
): Question {
  const fields = questionFields(record),
    said = conversation(fields.asked, fields.answers);
  const status = judge.status(record);
  // The plan has the last word: another record can settle a question, and an
  // edited decision settles none until it is accepted again.
  const waitsFor =
    status === "superseded"
      ? null
      : status === "answered"
        ? said.settled
          ? said.waitsFor
          : null
        : (said.waitsFor ?? fields.asked.for);
  return {
    record,
    ...fields,
    said,
    stands:
      status === "superseded"
        ? "set-aside"
        : waitsFor === null
          ? "answered"
          : "waits",
    waitsFor,
    settledBy: plan.records
      .satisfiersOf(record.id)
      .filter((id) => ["accepted", "built"].includes(judge.progress(id))),
  };
}
export function findQuestion(now: Reading | null, id: string): Question {
  const record = now?.plan.records.record(id);
  if (now && record?.kind === "question") return questionFrom(now, record);
  throw new PlanVersionError(
    "item-not-found",
    record ? `${id} is a ${record.kind}, no question.` : `No question ${id}.`,
    [id],
  );
}
/** The decision its answers made, where there is one. */
export const decisionId = (question: string) =>
  `${question.slice(0, 100)}-answer`;
export const decisionOf = ({ plan }: Reading, id: string) =>
  plan.records
    .satisfiersOf(id)
    .find(
      (one) =>
        one === decisionId(id) &&
        plan.records.progressFacts(one)?.kind === "decision",
    );

const resting = ({ plan, judge }: Reading, ids: readonly string[]) =>
  ids.map(
    (id): Resting => ({
      record: id,
      title: plan.records.record(id)?.title ?? "",
      state: judge.progress(id),
    }),
  );
/** The records that rest on a question: those that depend on it, and those
 * it is about. */
export const restingOn = (
  { plan }: Reading,
  { record, asked, answers }: Question,
) => [
  ...new Set([
    ...dependents(plan, record.id),
    ...recordsAbout(turnsOf(asked, answers)).filter(
      (id) => plan.records.progressFacts(id) !== undefined,
    ),
  ]),
];
const dependents = ({ records }: PlanReading, id: string) =>
  records
    .connectionsInto(id)
    .filter(({ kind }) => kind === "depends-on")
    .map(({ from }) => bare(from));

/** Whose words the turn agreed to. */
const agreedWith = (turns: readonly Partial<Answer>[], turn: number) => {
  const agrees = turns[turn]?.agrees;
  const name = agrees === undefined ? undefined : turns[agrees]?.by?.name;
  return name === undefined ? {} : { agreedWith: name };
};

/** Which records a question holds up. The open version knows who waits for
 * whom; a record outside it waits if it depends on the question itself. */
function heldUpBy({ store, plan, code, judge }: Reading) {
  const waiting = waitingFor(openWaits(store.db, plan, code));
  const open = table.openVersion(store.db)?.id;
  return (question: string): string[] => [
    ...new Set([
      ...waiting([question]),
      ...dependents(plan, question).filter(
        (id) =>
          !(open && table.versionEntry(store.db, open, id)) &&
          judge.progress(id) === "planned",
      ),
    ]),
  ];
}

function rowOf(
  now: Reading,
  question: Question,
  holdsUp: number,
  isYours: boolean,
): QuestionRow {
  const { record, asked, answers, said, stands, waitsFor, settledBy } =
    question;
  const turns = turnsOf(asked, answers);
  const pick =
    said.proposal === undefined ? undefined : meaningOf(turns, said.proposal);
  const isAnswered = now.judge.status(record) === "answered";
  const settled = isAnswered ? said.settled : undefined;
  const became: Record<string, number> = {};
  if (isAnswered)
    for (const { state } of resting(now, restingOn(now, question)))
      became[state] = (became[state] ?? 0) + 1;
  return {
    question: record.id,
    title: record.title,
    stands,
    ...(waitsFor === null ? {} : { waitsFor }),
    ...(isYours ? { waitsForYou: true as const } : {}),
    holdsUp,
    ...(asked.by ? { askedBy: asked.by.name } : {}),
    ...(pick && stands === "waits"
      ? {
          pick: {
            title: pick.title,
            by: turns[said.proposal!]!.by?.name ?? "",
          },
        }
      : {}),
    ...(isAnswered
      ? {
          answer:
            settled?.title ??
            now.plan.records.record(settledBy[0] ?? "")?.title ??
            "",
          ...(settled
            ? {
                answeredBy: turns[settled.turn]!.by!.name,
                ...agreedWith(turns, settled.turn),
              }
            : {}),
          became,
        }
      : {}),
  };
}

/** Every question of the plan as `you` see it: what waits for you, then what
 * waits for others, each by how much work it holds up and then by age; then
 * what is answered, the latest first; then what was set aside. */
export async function listQuestions(
  input: ReadInput & {
    you: { is: Who["is"]; name?: string };
    offset?: number;
    limit?: number;
  },
): Promise<QuestionList> {
  const { you, offset = 0, limit = 20 } = input;
  const counts = { yours: 0, others: 0, answered: 0, "set-aside": 0 };
  type Group = keyof typeof counts;
  const order = Object.keys(counts) as Group[];
  const page = await reading(input, (now) => {
    const places: { id: string; group: Group; holdsUp: number; at: string }[] =
      [];
    // Who waits for whom is read only if a question is open.
    let heldUp: ReturnType<typeof heldUpBy> | undefined;
    for (const record of now.plan.records.ofKinds(questions)) {
      const { stands, waitsFor, asked, answers } = questionFrom(now, record);
      const group: Group =
        waitsFor === null
          ? stands === "waits"
            ? "others"
            : stands
          : isFor(waitsFor, you)
            ? "yours"
            : "others";
      counts[group]++;
      places.push({
        id: record.id,
        group,
        holdsUp:
          waitsFor !== null && now.judge.status(record) !== "answered"
            ? (heldUp ??= heldUpBy(now))(record.id).length
            : 0,
        at: (stands === "answered" ? answers.at(-1)?.at : asked.at) ?? "",
      });
    }
    places.sort((a, b) => {
      const byTime = a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
      return (
        order.indexOf(a.group) - order.indexOf(b.group) ||
        b.holdsUp - a.holdsUp ||
        (a.group === "answered" || a.group === "set-aside" ? -byTime : byTime)
      );
    });
    return {
      revision: now.plan.revision,
      items: places
        .slice(offset, offset + limit)
        .map(({ id, holdsUp, group }) =>
          rowOf(now, findQuestion(now, id), holdsUp, group === "yours"),
        ),
      nextOffset: offset + limit < places.length ? offset + limit : null,
    };
  });
  return {
    revision: page?.revision ?? "",
    waitsForYou: counts.yours,
    waitsForOthers: counts.others,
    answered: counts.answered,
    setAside: counts["set-aside"],
    items: page?.items ?? [],
    offset,
    nextOffset: page?.nextOffset ?? null,
  };
}

/** One question whole: what is offered, what it holds up, what rests on it,
 * how it was settled, and a page of its answers, the latest first. */
export async function readQuestion(
  input: ReadInput & { question: string; offset?: number; limit?: number },
): Promise<QuestionDetail> {
  const id = bare(input.question),
    { offset = 0, limit = 10 } = input;
  const detail = await reading(input, (now): QuestionDetail => {
    const question = findQuestion(now, id);
    const { record, asked, answers, said, stands, waitsFor, settledBy } =
      question;
    const turns = turnsOf(asked, answers);
    const isAnswered = now.judge.status(record) === "answered";
    const first = (ids: readonly string[]) => ({
      total: ids.length,
      records: resting(now, ids.slice(0, listed)),
    });
    const offer = said.offer === undefined ? undefined : turns[said.offer]!;
    const settled = isAnswered ? said.settled : undefined,
      by = settled && answers[settled.turn - 1]!;
    const decision = settled?.isDecision ? decisionOf(now, id) : undefined;
    const numbered = answers
      .map((answer, index) => ({ turn: index + 1, ...answer }))
      .reverse();
    return {
      question: id,
      title: record.title,
      situation: record.detail.slice(0, situationShown),
      ...(record.detail.length > situationShown
        ? { situationCut: true as const }
        : {}),
      stands,
      ...(waitsFor === null ? {} : { waitsFor }),
      asked,
      ...(offer
        ? {
            offer: {
              choices: offer.choices!,
              ...(offer.pick ? { pick: offer.pick } : {}),
              ...(offer.meanwhile ? { meanwhile: offer.meanwhile } : {}),
              ...(offer.by ? { by: offer.by.name } : {}),
            },
          }
        : {}),
      ...(settled && by
        ? {
            answer: {
              title: settled.title,
              text: settled.text,
              by: by.by,
              ...agreedWith(turns, settled.turn),
              at: by.at,
              ...(decision ? { decision } : {}),
            },
          }
        : {}),
      holdsUp: first(waitsFor !== null && !isAnswered ? heldUpBy(now)(id) : []),
      rests: first(restingOn(now, question)),
      turns: numbered.slice(offset, offset + limit),
      turnsTotal: answers.length,
      nextOffset: offset + limit < answers.length ? offset + limit : null,
      alsoAnsweredBy: settledBy
        .filter((one) => one !== decision)
        .slice(0, listed),
      revision: now.plan.revision,
    };
  });
  return detail ?? notThere(id);
}
export const notThere = (id: string): never => {
  throw new PlanVersionError("item-not-found", `No question ${id}.`, [id]);
};
