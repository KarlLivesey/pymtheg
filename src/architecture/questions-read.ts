// SPDX-License-Identifier: MIT
/** The plan's questions as they are read: listed by whom they wait for and how
 * much work each holds up, or one of them whole. What a question is, is
 * question.ts; asking and answering is questions-change.ts. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { afterTalk, type TalkStands } from "./question-talk.js";
import {
  talkName,
  talkPage,
  talkSince,
  type TalkPage,
} from "./question-talk-files.js";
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
  lastAnswer,
  sameWho,
  sidesOf,
  meaningOf,
  questionFields,
  recordsAbout,
  turnsOf,
  wouldSettle,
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
  /** Who said that the talk is resolved. */
  resolved?: TalkStands["resolved"];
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
/** One that waits, as it is told apart from what it was before. */
export interface Waiting {
  question: string;
  /** Another text whenever somebody has said something. */
  said: string;
  /** You were the last who did. */
  byYou?: true;
}
export interface QuestionList {
  revision: string;
  waitsForYou: number;
  waitsForOthers: number;
  answered: number;
  setAside: number;
  /** Who has asked, answered or been asked, by name, where that was asked
   * for. */
  names?: string[];
  /** All that wait for you, where that was asked for. */
  yours?: Waiting[];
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
  /** Given only to a reader who said who they are. */
  waitsForYou?: true;
  /** What it waits for is a reply: somebody only asked back. */
  askedBack?: true;
  /** Their answer would settle it. */
  youDecide?: true;
  /** For whom it would wait if they asked back. */
  asksBack?: string;
  /** The last answer is theirs, and can be taken back. */
  canTakeBack?: true;
  resolved?: TalkStands["resolved"];
  asked: Asked;
  /** The choices that count now, and who offered them. */
  offer?: Pick<Answer, "pick" | "meanwhile"> & {
    choices: Choice[];
    by?: string;
  };
  /** What stands. Without `by`, a record says it that nobody gave as an
   * answer, or that was changed since. */
  answer?: StandingAnswer;
  holdsUp: { total: number; records: Resting[] };
  /** What rests on the answer, held up or not. */
  rests: { total: number; records: Resting[] };
  /** The answers with their number, the latest first. */
  turns: (Answer & { turn: number })[];
  turnsTotal: number;
  nextOffset: number | null;
  /** What was said beside the answers, the latest first. */
  talk: TalkPage;
  /** Records that settle it without having been given as an answer. */
  alsoAnsweredBy: string[];
  revision: string;
}

type ReadInput = CodeLinkOptions;
/** Whom a question can be for, beside a name. */
const kindsOfWho = new Set(["person", "agent", "anyone"]);
const namesShown = 50;
/** Most records one question is read with. */
const listed = 20;
const situationShown = 6000;
export const questions: ReadonlySet<string> = new Set(["question"]);

/** The plan as its questions are read: code as last indexed, since a
 * question must not wait for an index. */
export interface Reading {
  root: string;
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
      (store, plan, code, root) =>
        use({
          root,
          store,
          plan,
          code,
          judge: statusJudge(plan.records, code),
        }),
    );
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return null;
    throw error;
  }
}

/** A question with what follows from its turns and from the plan. */
export interface Question {
  record: PlanItem;
  asked: Asked;
  answers: Answer[];
  isOther: boolean;
  /** From the turns alone. */
  said: Conversation;
  stands: Stands;
  /** With what was said since its last answer. */
  waitsFor: string | null;
  resolved?: TalkStands["resolved"];
  /** It waits for them since somebody asked back: a reply will do. */
  askedBack?: true;
  /** Who waits for them. */
  speaker: Who | undefined;
  /** The last that was said to it. */
  last: { at?: string | undefined; by?: Who | undefined };
  /** The records that settle it. */
  settledBy: string[];
  /** What stands now; none while nothing does. */
  answer?: StandingAnswer;
}
/** What stands: the plan's record of it, where there is one, and else what
 * was told. The turn it came from says who and when, while the record still
 * says the same. */
interface StandingAnswer {
  title: string;
  text: string;
  /** The plan's record of it. */
  decision?: string;
  turn?: number;
  by?: Who;
  /** The choice it is, by its ID. */
  choice?: string;
  /** Whose words they are, where `by` only agreed. */
  agreedWith?: string;
  at?: string;
}
function answerThatStands(
  { plan }: Reading,
  turns: readonly Partial<Answer>[],
  settled: Conversation["settled"],
  decision: string | undefined,
): StandingAnswer | undefined {
  const record = decision && plan.records.record(decision);
  const stands = record
    ? { title: record.title, text: record.detail, decision }
    : settled && !settled.isDecision
      ? { title: settled.title, text: settled.text }
      : undefined;
  if (
    !stands ||
    stands.title !== settled?.title ||
    stands.text !== settled.text
  )
    return stands;
  const { by, at, agrees } = turns[settled.turn]!;
  const meant = meaningOf(turns, settled.turn),
    agreedWith = agrees === undefined ? undefined : meant?.saidBy;
  return {
    ...stands,
    turn: settled.turn,
    ...(by ? { by } : {}),
    ...(meant?.choice === undefined ? {} : { choice: meant.choice }),
    ...(agreedWith === undefined ? {} : { agreedWith }),
    ...(at === undefined ? {} : { at }),
  };
}
export function questionFrom(now: Reading, record: PlanItem): Question {
  const { root, plan, judge } = now;
  const fields = questionFields(record),
    said = conversation(fields.asked, fields.answers);
  const status = judge.status(record);
  // The plan has the last word: another record can settle a question, and an
  // edited decision settles none until it is accepted again.
  const settledFor =
    status === "superseded"
      ? null
      : status === "answered"
        ? said.settled
          ? said.waitsFor
          : null
        : (said.waitsFor ?? said.target);
  const { asked, answers } = fields;
  const since = talkSince(
    root,
    talkName(record.id, asked),
    lastAnswer(answers)?.at ?? asked.at ?? "",
  );
  const { waitsFor, speaker, resolved }: TalkStands =
    status === "superseded"
      ? { waitsFor: null }
      : afterTalk(asked, answers, said.decider, settledFor, since);
  const settledBy = plan.records
    .satisfiersOf(record.id)
    .filter((id) => ["accepted", "built"].includes(judge.progress(id)));
  const own = decisionOf(now, record.id);
  const answer =
    status === "answered"
      ? answerThatStands(
          now,
          turnsOf(fields.asked, fields.answers),
          said.settled,
          own !== undefined && settledBy.includes(own) ? own : settledBy[0],
        )
      : undefined;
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
    ...(resolved ? { resolved } : {}),
    ...(speaker && !resolved ? { askedBack: true as const } : {}),
    speaker: speaker ?? said.speaker,
    last: latest([asked, answers.at(-1), since.at(-1)]),
    settledBy,
    ...(answer ? { answer } : {}),
  };
}
/** The latest of them; what has no time is before all that has. */
const latest = (said: readonly (Question["last"] | undefined)[]) =>
  said.reduce<Question["last"]>(
    (a, b) => (b && (b.at ?? "") >= (a.at ?? "") ? b : a),
    {},
  );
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
        one.startsWith(decisionId(id)) &&
        /^(-\d+)?$/.test(one.slice(decisionId(id).length)) &&
        plan.records.progressFacts(one)?.kind === "decision",
    );

/** Whether the decision's record is exactly as the answers left it, and nobody
 * edited it since, or put another decision in its place. */
export function isAsDecided(now: Reading, { record, said }: Question): boolean {
  const own = decisionOf(now, record.id),
    held = own && now.plan.records.record(own);
  if (!held) return !said.settled?.isDecision;
  return said.settled?.isDecision
    ? held.title === said.settled.title &&
        held.detail === said.settled.text &&
        held.status === "accepted"
    : held.status === "superseded";
}

/** Why `by` cannot take the last answer back: it is for a wrong press, so
 * nothing may have come after it or in between. */
export function whyNotTakenBack(
  now: Reading,
  question: Question,
  by: Who,
): string | undefined {
  const { record, asked, answers, said, stands } = question,
    last = answers.at(-1);
  if (!last || last.takesBack || stands === "set-aside")
    return `${record.id} has no answer to take back.`;
  if (!sameWho(last.by, by))
    return `The last answer to ${record.id} is not yours: only ${last.by.name} can take it back.`;
  if (last.choices || last.about || last.meanwhile)
    return "An answer that offers choices or names records is not taken back. Give a better one.";
  const since = talkSince(now.root, talkName(record.id, asked), last.at)[0];
  if (since)
    return `${since.by.name} has written something since. Give another answer instead.`;
  if (
    said.settled?.turn === answers.length &&
    said.settled.isDecision &&
    (last.afterEdit || !isAsDecided(now, question))
  )
    return `The decision was changed in the plan ${last.afterEdit ? "before" : "since"} this answer. Give another answer instead.`;
  return undefined;
}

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
  const { record, asked, answers, said, stands, waitsFor, answer } = question;
  const turns = turnsOf(asked, answers);
  const pick =
    said.proposal === undefined ? undefined : meaningOf(turns, said.proposal);
  const became: Record<string, number> = {};
  if (answer)
    for (const { state } of resting(now, restingOn(now, question)))
      became[state] = (became[state] ?? 0) + 1;
  return {
    question: record.id,
    title: record.title,
    stands,
    ...(waitsFor === null ? {} : { waitsFor }),
    ...(question.resolved ? { resolved: question.resolved } : {}),
    ...(isYours ? { waitsForYou: true as const } : {}),
    holdsUp,
    ...(asked.by ? { askedBy: asked.by.name } : {}),
    ...(pick && stands === "waits" && !answer
      ? {
          pick: {
            title: pick.title,
            by: turns[said.proposal!]!.by?.name ?? "",
          },
        }
      : {}),
    ...(answer
      ? {
          answer: answer.title,
          ...(answer.by ? { answeredBy: answer.by.name } : {}),
          ...(answer.agreedWith ? { agreedWith: answer.agreedWith } : {}),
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
    you: You;
    offset?: number;
    limit?: number;
    withYours?: boolean;
    withNames?: boolean;
  },
): Promise<QuestionList> {
  const { you, offset = 0, limit = 20 } = input;
  const counts = { yours: 0, others: 0, answered: 0, "set-aside": 0 };
  const names = new Set<string>();
  type Group = keyof typeof counts;
  const order = Object.keys(counts) as Group[];
  const page = await reading(input, (now) => {
    const places: { id: string; group: Group; holdsUp: number; at: string }[] =
      [];
    const yours: Waiting[] = [];
    // Who waits for whom is read only if a question is open.
    let heldUp: ReturnType<typeof heldUpBy> | undefined;
    for (const record of now.plan.records.ofKinds(questions)) {
      const { stands, waitsFor, asked, answers, speaker, answer, last } =
        questionFrom(now, record);
      const group: Group =
        waitsFor === null
          ? stands === "waits"
            ? "others"
            : stands
          : isYours(waitsFor, speaker, you)
            ? "yours"
            : "others";
      counts[group]++;
      if (group === "yours")
        yours.push({
          question: record.id,
          said: `${answers.length} ${last.at ?? ""}`,
          ...(you.name !== undefined &&
          sameWho(last.by, { is: you.is, name: you.name })
            ? { byYou: true as const }
            : {}),
        });
      for (const name of [
        asked.by?.name,
        asked.for,
        ...answers.map((a) => a.by.name),
      ])
        if (name && !kindsOfWho.has(name)) names.add(name);
      places.push({
        id: record.id,
        group,
        holdsUp:
          waitsFor !== null && !answer
            ? (heldUp ??= heldUpBy(now))(record.id).length
            : 0,
        at: (stands === "answered" ? lastAnswer(answers)?.at : asked.at) ?? "",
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
      yours,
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
    ...(input.withNames
      ? { names: [...names].sort().slice(0, namesShown) }
      : {}),
    ...(input.withYours ? { yours: page?.yours ?? [] } : {}),
    items: page?.items ?? [],
    offset,
    nextOffset: page?.nextOffset ?? null,
  };
}

/** Whoever looks. */
interface You {
  is: Who["is"];
  name?: string;
}
/** Whether it waits for whoever looks. Nobody is to answer what they ask
 * themselves. */
const isYours = (
  waitsFor: string,
  speaker: Who | undefined,
  { is, name }: You,
) =>
  isFor(waitsFor, { is, name }) &&
  !(name !== undefined && sameWho(speaker, { is, name }));

/** One question whole: what is offered, what it holds up, what rests on it,
 * how it was settled, and a page of its answers, the latest first. */
export async function readQuestion(
  input: ReadInput & {
    question: string;
    /** Whoever looks: then it says whether it waits for them, and whether
     * they can take their answer back. */
    you?: You;
    offset?: number;
    talkOffset?: number;
    limit?: number;
  },
): Promise<QuestionDetail> {
  const id = bare(input.question),
    { you, offset = 0, talkOffset = 0, limit = 10 } = input;
  const detail = await reading(input, (now): QuestionDetail => {
    const question = findQuestion(now, id);
    const {
      record,
      asked,
      answers,
      said,
      stands,
      waitsFor,
      answer,
      settledBy,
    } = question;
    const turns = turnsOf(asked, answers);
    const first = (ids: readonly string[]) => ({
      total: ids.length,
      records: resting(now, ids.slice(0, listed)),
    });
    const offer = said.offer === undefined ? undefined : turns[said.offer]!;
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
      ...(you && waitsFor !== null && isYours(waitsFor, question.speaker, you)
        ? { waitsForYou: true as const }
        : {}),
      ...(question.askedBack ? { askedBack: true as const } : {}),
      ...(you
        ? {
            asksBack: sidesOf(asked, answers).otherSide(
              { is: you.is, name: you.name ?? "" },
              said.decider,
            ),
          }
        : {}),
      ...(you &&
      wouldSettle(asked, answers, { is: you.is, name: you.name ?? "" })
        ? { youDecide: true as const }
        : {}),
      ...(you?.name !== undefined &&
      !whyNotTakenBack(now, question, { is: you.is, name: you.name })
        ? { canTakeBack: true as const }
        : {}),
      ...(question.resolved ? { resolved: question.resolved } : {}),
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
      ...(answer ? { answer } : {}),
      holdsUp: first(waitsFor !== null && !answer ? heldUpBy(now)(id) : []),
      rests: first(restingOn(now, question)),
      turns: numbered.slice(offset, offset + limit),
      turnsTotal: answers.length,
      nextOffset: offset + limit < answers.length ? offset + limit : null,
      talk: talkPage(now.root, talkName(id, asked), talkOffset, limit),
      alsoAnsweredBy: settledBy
        .filter((one) => one !== answer?.decision)
        .slice(0, listed),
      revision: now.plan.revision,
    };
  });
  return detail ?? notThere(id);
}
export const notThere = (id: string): never => {
  throw new PlanVersionError("item-not-found", `No question ${id}.`, [id]);
};
