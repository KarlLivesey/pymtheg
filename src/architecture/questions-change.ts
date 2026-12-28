// SPDX-License-Identifier: MIT
/** Questions asked, answered and taken back in the plan. The CLI (`pymtheg
 * questions`) and MCP (`questions`) call the same functions.
 *
 * Every change is one checkpoint, made again on the newer plan when another
 * writer saved first. A repeated question or answer saves nothing. */
import { projectRoot } from "./code-links-store.js";
import { saidSomething, whoSaw, turnOf } from "./questions-seen.js";
import {
  decisionAfter,
  idOf,
  loosened,
  wordingOf,
} from "./question-together.js";
import {
  betweenCheckouts,
  canTake,
  giveAnswer,
  keepCopy,
  newAnswerId,
  nothing,
  readCopy,
  removeOld,
  removeTaken,
  type Between,
} from "./question-copies.js";
import { randomUUID } from "node:crypto";
import { StaleRevision, staleAttempts } from "./import-merge.js";
import { answeredInWords } from "./plan-progress.js";
import {
  planToChange,
  saveRecords,
  type RecordWriteInput,
} from "./plan-record-checkpoint.js";
import { planRecords, type PlanRecordInput } from "./plan-records.js";
import { bare } from "./plan-records-read.js";
import * as table from "./plan-versions-table.js";
import { PlanVersionError, staleConflict } from "./plan-versions.js";
import {
  askedFrom,
  conversation,
  goingOnWith,
  questionFields,
  lastAnswer,
  offerFrom,
  recordsAbout,
  replySchema,
  sameTurn,
  sameWho,
  turnFrom,
  turnsOf,
  type Answer,
  type Ask,
  type Conversation,
  type Reply,
  type Who,
} from "./question.js";
import type { Does, Message } from "./question-talk.js";
import {
  addNext,
  bringTalk,
  inDesign,
  onThisMachine,
  talkName,
  talkPage,
  allSince,
  talkSince,
  timeAfter,
} from "./question-talk-files.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  bringPhotos,
  notesOf,
  photosNow,
  withPhotosKept,
  type NewPhoto,
  type PhotoNow,
} from "./photo-files.js";
import type { PlanItem } from "./schema.js";
import {
  type Reading,
  reading,
  questionFrom,
  findQuestion,
  decisionId,
  heldUpBy,
  type Question,
  decisionOfTurn,
  standsAgain,
  whySetAside,
  restingOn,
  questions,
  whyNotTakenBack,
} from "./questions-read.js";

type WriteInput = RecordWriteInput;

/** `once` again while another writer saves first. */
async function onNewestPlan<T>(once: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++)
    try {
      return await once();
    } catch (error) {
      if (
        !(staleConflict(error) || error instanceof StaleRevision) ||
        attempt >= staleAttempts
      )
        throw error;
    }
}

/** Saves records on the plan as it was read at `revision`, and refuses as
 * stale when it is another by then: what was decided from it may not hold. */
async function save(
  input: WriteInput,
  revision: string,
  records: readonly PlanRecordInput[],
  /** Fields the plan's own inputs do not have, by record. */
  fields: Readonly<Record<string, Partial<PlanItem>>>,
  label: string,
  also: (target: table.VersionTarget) => void = () => {},
): Promise<string> {
  const { root, snapshot, elsewhere } = await planToChange(
    input,
    records.flatMap(({ item, connections }) => [
      item,
      ...(connections ?? []).map(({ to }) => to),
    ]),
    { renamed: [] },
  );
  const stale = () =>
    new StaleRevision("The plan changed while this was prepared.");
  if (snapshot.revision !== revision) throw stale();
  const { parentsOutside, positionOf } = snapshot;
  const next = planRecords(
    snapshot.plan.items,
    records,
    revision,
    (id) => elsewhere.get(id) ?? [],
    parentsOutside && positionOf ? { parentsOutside, positionOf } : undefined,
  ).map((item) => {
    const more = fields[item.id];
    if (!more) return item;
    const rest = { ...item };
    delete rest.previousDecision;
    // Who changes an answer agrees to the new one: it stays accepted, where an
    // edit of a decision's words is proposed again (decision-text.ts).
    return { ...rest, ...more };
  });
  return saveRecords(
    input,
    root,
    snapshot,
    next,
    label,
    (db, recorded, _saved, parent) => {
      if ((parent ?? "") !== revision) throw stale();
      also({ db, recorded });
    },
  );
}

const shortened = (text: string) =>
  text.length > 100 ? text.slice(0, 99) + "…" : text;

/** The first ID made by `named` that no record has or had. */
function freeId({ plan, store }: Reading, named: (n: number) => string) {
  const had = store?.db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
    .get()
    ? store.db.prepare("SELECT 1 FROM plan_record_history WHERE id = ? LIMIT 1")
    : null;
  for (let n = 1; ; n++) {
    const id = named(n);
    if (
      !plan.records.record(id) &&
      !plan.records.definedIn(id).length &&
      !had?.get(id)
    )
      return id;
  }
}

/** The records that wait from now on for what `turn` asks: those it is about
 * and still to do. A connection more on what is built would ask for a review
 * of its code, and a record of an imported document is changed there. */
function heldFrom(
  { plan, judge }: Reading,
  turn: Partial<Answer>,
  about: readonly string[],
) {
  return turn.meanwhile === "waits"
    ? about.filter(
        (id) =>
          judge.progress(id) === "planned" &&
          plan.records.nativeDocuments.has(plan.records.documentOf(id) ?? ""),
      )
    : [];
}
/** The other records it is about are connected from the question's side, so
 * the way back from each to the question is there. */
const connectedTo = (about: readonly string[], held: readonly string[]) => {
  const connections = about
    .filter((to) => !held.includes(to))
    .map((to) => ({ kind: "supports" as const, to }));
  return connections.length ? { connections } : {};
};
const waitingOn = (id: string, held: readonly string[]): PlanRecordInput[] =>
  held.map((item) => ({
    item,
    connections: [{ kind: "depends-on", to: id }],
  }));
/** Plans the question into the open version, where its waits are read. */
const inOpenVersion = (id: string) => (target: table.VersionTarget) => {
  if (table.openVersion(target.db))
    table.planItemsIn(target, [{ item: id }], () => []);
};
type HasRecord = (id: string) => boolean;
const inPlan =
  ({ plan }: Reading): HasRecord =>
  (id) =>
    !!plan.records.progressFacts(id);
function requireRecords(hasRecord: HasRecord, about: readonly string[]) {
  const unknown = about.filter((id) => !hasRecord(id));
  if (unknown.length)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${unknown.join(", ")}. Nothing was saved.`,
      unknown,
    );
}
function questionBegins({
  ask,
  by,
  now,
  key = randomUUID(),
}: {
  ask: Ask;
  by: Who;
  now?: Date;
  key?: string | undefined;
}) {
  const asked = askedFrom(ask, {
    key,
    by,
    at: (now ?? new Date()).toISOString(),
  });
  const turn = turnsOf(asked, [])[0]!;
  return { asked, turn, about: recordsAbout([turn]) };
}
/** Refuses what cannot be asked where there is no plan yet, and writes
 * nothing: to be called before one is set up. */
export const checkFirstQuestion = (ask: Ask) =>
  requireRecords(() => false, recordsAbout([offerFrom(ask, [])]));

export interface AskedQuestion {
  question: string;
  /** For whom it waits: person, agent, anyone or a name. */
  waitsFor: string;
  /** Records that wait for it now. */
  holdsUp: number;
  /** Records it is about that do not wait: they are built or settled, or an
   * imported document defines them. */
  notHeld: string[];
  /** It was asked before: nothing was saved. */
  already: boolean;
  /** Asked before with the same key, and it waits for nobody any more. */
  isOver?: true;
  revision: string;
}
/** Asks a question. Where the asker says that they wait, the records it is
 * about and still to do depend on it from now on, and it joins the open
 * version with them. */
export async function askQuestion(
  input: WriteInput & {
    ask: Ask;
    by: Who;
    now?: Date;
    /** Its own from before it is sent, for somebody who may not hear what
     * became of it: sent again it is the same question, whatever was done
     * with it meanwhile. */
    key?: string | undefined;
  },
): Promise<AskedQuestion> {
  const { title, situation } = input.ask,
    { asked, turn, about } = questionBegins(input);
  const saved = await onNewestPlan(async () => {
    const found = await reading(input, (now) => {
      const { revision } = now.plan;
      let same: string | undefined;
      for (const record of now.plan.records.ofKinds(questions)) {
        const { id } = record;
        if (input.key && questionFields(record).asked.key === input.key)
          return { id, already: true, revision };
        if (same || record.title !== title || record.detail !== situation)
          continue;
        const before = questionFrom(now, record);
        if (
          before.stands === "waits" &&
          !before.answers.length &&
          sameTurn(turnsOf(before.asked, [])[0]!, turn)
        )
          same = id;
      }
      requireRecords(inPlan(now), about);
      if (same) return { id: same, already: true, revision };
      return {
        id: freeId(now, (n) => `Q${n}`),
        already: false,
        held: heldFrom(now, turn, about),
        revision,
      };
    });
    const { id, already, held = [], revision } = found;
    if (already) return { id, already, notHeld: [], revision };
    return {
      id,
      already,
      notHeld:
        turn.meanwhile === "waits"
          ? about.filter((one) => !held.includes(one))
          : [],
      revision: await save(
        input,
        revision,
        [
          {
            item: id,
            title,
            kind: "question",
            note: situation,
            ...connectedTo(about, held),
          },
          ...waitingOn(id, held),
        ],
        { [id]: { asked } },
        `Asked ${id}: ${shortened(title)}`,
        held.length ? inOpenVersion(id) : undefined,
      ),
    };
  });
  const { holdsUp, waitsFor } = await afterwards(input, saved.id, true);
  return {
    question: saved.id,
    waitsFor: waitsFor ?? asked.for,
    holdsUp,
    notHeld: saved.notHeld,
    already: saved.already,
    ...(saved.already && waitsFor === undefined ? { isOver: true } : {}),
    revision: saved.revision,
  };
}

const inWords = (names: readonly string[]) => {
  const shown = names.slice(0, 5),
    more = names.length - shown.length;
  if (more) return `${shown.join(", ")} and ${more} more`;
  const last = shown.pop()!;
  return shown.length ? `${shown.join(", ")} and ${last}` : last;
};

/** Answered in words, a question is settled by its own status; decided, by the
 * decision; and it is open again when there is more to decide. */
const questionStatus = (
  { status }: PlanItem,
  { settled }: Conversation,
): PlanItem["status"] =>
  settled && !settled.isDecision
    ? answeredInWords
    : status === answeredInWords
      ? "proposed"
      : status;

export interface AnsweredQuestion {
  question: string;
  /** The other worktree it was asked in, which takes the answer. */
  askedIn?: string;
  /** The number of the answer. */
  turn: number;
  /** For whom it waits now; none when it is settled. */
  waitsFor?: string;
  /** What is settled now, and the plan's record of it if it was decided. */
  answer?: { title: string; decision?: string };
  /** What was settled before and is not any more. */
  replaced?: string;
  /** The agents that had seen that. They are told when they next look. */
  seenBy?: string[];
  /** It is a suggestion: whom the question is for has still to say. */
  isSuggestion: boolean;
  /** The last answer said the same: nothing was saved. */
  already: boolean;
  revision: string;
}
/** Publishes a question asked here for the other checkouts of the repository:
 * what the plan has of it, and nothing that is only read with it. They remove
 * the answers they gave once these are in it. */
function publish(
  now: Reading,
  record: PlanItem,
  heldUp: ReturnType<typeof heldUpBy>,
) {
  const question = questionFrom(now, record, nothing()),
    { asked, answers, answer, waitsFor, talk } = question;
  keepCopy(now.root, talk.name, {
    question: record.id,
    title: record.title,
    situation: record.detail.slice(0, 6000),
    asked,
    answers,
    isSetAside: question.stands === "set-aside",
    ...(answer ? { stands: { title: answer.title, text: answer.text } } : {}),
    ...(question.decisions ? { decisions: question.decisions } : {}),
    isEdited: !!question.edit,
    holdsUp: waitsFor !== null && !answer ? heldUp(record.id).length : 0,
    built: builtUnder(now, question).slice(0, 50),
  });
}

/** Reads a question as everybody does after a change of it, and publishes one
 * asked here. */
async function afterwards(
  input: CodeLinkOptions,
  id: string,
  isAsked = false,
): Promise<{
  waitsFor?: string;
  answer?: NonNullable<Question["answer"]>;
  askedIn?: string;
  holdsUp: number;
  answers: readonly Answer[];
  /** The answer that brought what stands (`turnOf`). */
  turn?: string | undefined;
}> {
  return reading(input, (now) => {
    const question = findQuestion(now, id);
    const { record, answers, answer, waitsFor, talk, owner } = question;
    const heldUp = once(() => heldUpBy(now));
    const holdsUp = !question.isInPlan
      ? owner!.copy.holdsUp
      : waitsFor !== null && !answer
        ? heldUp(id).length
        : 0;
    if (!owner && (isAsked || readCopy(now.root, talk.name))) {
      publish(now, record, heldUp);
      removeOld(now.root, (name, question) => {
        const held = now.plan.records.record(question);
        return (
          !!held && talkName(question, questionFields(held).asked) === name
        );
      });
    }
    return {
      ...(waitsFor === null ? {} : { waitsFor }),
      ...(answer ? { answer } : {}),
      ...(owner ? { askedIn: owner.from.name } : {}),
      holdsUp,
      answers,
      turn: turnOf(question),
    };
  });
}
/** What a question holds up, made ready when the first is looked up. */
const once = (make: () => ReturnType<typeof heldUpBy>) => {
  let made: ReturnType<typeof heldUpBy> | undefined;
  return (id: string) => (made ??= make())(id);
};
const builtUnder = (now: Reading, question: Question): string[] =>
  question.owner?.copy.built ??
  restingOn(now, question).filter((one) =>
    ["built", "unverified"].includes(now.judge.progress(one)),
  );
/** The time of what is said to a question now. */
const timeOfNext = ({ asked, answers, talk }: Question, now?: Date) =>
  timeAfter(
    [
      asked.at,
      answers.at(-1)?.at,
      talkPage(talk.places, talk.name, 0, 1).messages[0]?.at,
    ],
    now,
  );

/** What was built before was built on: the decision, or what the asker went
 * on with. */
const builtOn = ({
  asked,
  answers,
  said,
  answer,
}: Pick<Question, "asked" | "answers" | "said" | "answer">) =>
  answer && (answer.decision || said.settled?.isDecision)
    ? answer
    : said.settled?.isDecision
      ? said.settled
      : goingOnWith(turnsOf(asked, answers));
type Wording = { title: string; text: string };
/** Refuses to change under what is built what it was built on. With nothing in
 * its place, the question is open again. */
function refuseIfBuilt(
  now: Reading,
  question: Question,
  from: Wording | undefined,
  to: Wording | undefined,
) {
  if (!from || (from.title === to?.title && from.text === to.text)) return;
  const built = builtUnder(now, question);
  if (!built.length) return;
  const isOne = built.length === 1;
  const other = !to
    ? "Without that answer"
    : from.title === to.title
      ? "With its new wording"
      : `With “${shortened(to.title)}”`;
  throw new PlanVersionError(
    "answer-is-built",
    `${inWords(built)} ${isOne ? "is" : "are"} built already, for “${shortened(from.title)}”. ${other} ${isOne ? "it" : "they"} may have to be built again. Nothing was changed.`,
    built,
  );
}

/** What the plan's records of a question say when `answers` are its answers.
 * Its decision is written where another turn settles it now. Where the turn
 * that did is taken back, it says what was decided before, or is set aside; but
 * not where somebody edited it. Else it is left as it is.
 *
 * What the open version dropped stays dropped, with its reason: the next answer
 * makes a decision of its own, and its turn says which. Taken back, that one is
 * set aside, and the plan has the word on the earlier one. */
function settling(
  now: Reading,
  question: Question,
  answers: readonly Answer[],
): {
  records: PlanRecordInput[];
  fields: Record<string, Partial<PlanItem>>;
} {
  const { record, asked, edit } = question,
    known = questionFields(record).answers,
    made = (question.decisions ?? []).map(({ id }) => id);
  const { was, is, isNew, isTakenBack } = decisionAfter(
    asked,
    known,
    answers,
    edit,
  );
  const of = (turn: Answer) =>
    decisionOfTurn(record.id, question.decisions ?? [], turn)?.id;
  const before = was ? of(was.given) : made.at(-1);
  // What is taken back was all that its decision said.
  const isAllOfIt = isTakenBack && (!is || of(is.given) !== before);
  const own =
    before !== undefined && (isTakenBack || !now.isPutAway(before))
      ? before
      : undefined;
  const item =
    own ?? freeId(now, (n) => decisionId(record.id) + (n > 1 ? `-${n}` : ""));
  const decision: PlanRecordInput[] =
    is && (isNew || (isTakenBack && !isAllOfIt))
      ? [
          {
            item,
            title: is.title,
            kind: "decision",
            note: is.text,
            ...(own
              ? {}
              : { connections: [{ kind: "satisfies", to: record.id }] }),
          },
        ]
      : isAllOfIt && own
        ? [{ item: own, status: "superseded" }]
        : [];
  // Several can come at once: each that decided is one of this decision, so
  // that it is still known when those after it are taken back.
  const isNamed = item !== decisionId(record.id),
    has = new Set(known.map(idOf));
  const decidedAt = (index: number) => {
    const { settled } = conversation(asked, answers.slice(0, index + 1));
    return settled?.isDecision && settled.turn === index + 1;
  };
  return {
    records: [
      {
        item: record.id,
        status: questionStatus(record, conversation(asked, answers)),
      },
      ...decision,
    ],
    fields: {
      [record.id]: {
        answers:
          isNew && (edit || isNamed)
            ? answers.map((turn, index) => ({
                ...turn,
                ...(edit && idOf(turn) === is?.id
                  ? { afterEdit: true as const }
                  : {}),
                ...(isNamed && !has.has(idOf(turn)) && decidedAt(index)
                  ? { decision: item }
                  : {}),
              }))
            : answers,
      },
      ...(decision.length && !isAllOfIt
        ? { [item]: { status: "accepted" } }
        : {}),
    },
  };
}
/** Gives an answer to another checkout's question, for that one to take. */
const give = (
  { root }: Reading,
  { asked, talk, answer }: Question,
  answers: readonly Answer[],
) =>
  giveAnswer(root, talk.name, {
    ...loosened(answers.at(-1)!, turnsOf(asked, answers)),
    ...(answer ? { over: wordingOf(answer) } : {}),
  });

export interface TakenAnswer {
  question: string;
  title: string;
  answer?: string;
  by?: string;
  /** What is built on what was decided before. */
  built?: string[];
  /** An answer decided this without knowing that the plan was changed. The
   * plan stands. */
  overruled?: NonNullable<Question["overruled"]>;
}
/** Writes into the plan what other checkouts answered to questions asked here,
 * or took back, and brings what was said there. Only the question and its
 * decision change. What was answered here to a question whose checkout is gone
 * is taken here, if the plan has it. Costs a look at the other checkouts where
 * nothing is new. A checkout that cannot be written to takes nothing: it shows
 * the answers all the same. */
export async function takeAnswers(input: WriteInput): Promise<TakenAnswer[]> {
  const root = await projectRoot(input.root),
    taken: TakenAnswer[] = [];
  const { all } = betweenCheckouts(root, "mine");
  if (!all.size) return taken;
  const isHere = await publishAgain(input, all);
  if (!canTake(root)) return taken;
  for (const [name, { owner, isOwn, loose, roots }] of all) {
    if (owner && !isOwn) {
      removeTaken(root, name, {
        root: owner.from.root,
        answers: owner.copy.answers,
      });
      continue;
    }
    // On another branch, perhaps: what is new waits until it is here again.
    if (!isHere.has(name)) continue;
    const known = new Set(readCopy(root, name)?.answers.map(idOf));
    if (loose.some(({ id }) => !known.has(id))) {
      const one = await takeOne(input, name);
      if (one) taken.push(one);
    }
    if (isOwn) {
      const from = roots.map((one) => ({ root: one, base: onThisMachine }));
      bringTalk(root, from, name);
      bringPhotos(root, from, name);
    }
  }
  return taken;
}
/** Publishes again what was asked here and says something else in the plan now:
 * a save was not published, or the branch is another. Returns which of `all`
 * the plan has. */
const publishAgain = (
  input: WriteInput,
  all: ReadonlyMap<string, Between>,
): Promise<ReadonlySet<string>> =>
  reading(input, (now) => {
    const isHere = new Set<string>(),
      heldUp = once(() => heldUpBy(now));
    for (const record of now.plan.records.ofKinds(questions)) {
      const name = talkName(record.id, questionFields(record).asked),
        between = all.get(name);
      if (!between) continue;
      isHere.add(name);
      if (between.isOwn) publish(now, record, heldUp);
    }
    return isHere;
  });
/** Whether what was last decided is an answer the plan does not have yet. */
const isLate = ({ said, answers, known }: Question) => {
  const last = said.settled && answers[said.settled.turn - 1];
  return !!last && !known.some((one) => idOf(one) === idOf(last));
};
function takeOne(
  input: WriteInput,
  name: string,
): Promise<TakenAnswer | undefined> {
  return onNewestPlan(async () => {
    const found = await reading(input, (now) => {
      for (const record of now.plan.records.ofKinds(questions)) {
        const { asked, answers: known } = questionFields(record);
        if (talkName(record.id, asked) !== name) continue;
        const question = questionFrom(now, record);
        const was = conversation(asked, known).settled;
        return {
          id: record.id,
          question,
          revision: now.plan.revision,
          built:
            was?.isDecision && was.title !== question.answer?.title
              ? builtUnder(now, question)
              : [],
          overruled: isLate(question) ? question.overruled : undefined,
          change: settling(now, question, question.answers),
        };
      }
      return undefined;
    });
    if (!found) return undefined;
    const { id, question, change, revision, built, overruled } = found,
      { record, answer, answers, isNews } = question;
    if (isNews)
      await save(
        input,
        revision,
        change.records,
        change.fields,
        `Took answers to ${id}: ${shortened(record.title)}`,
      );
    await afterwards(input, id);
    const root = await projectRoot(input.root);
    removeTaken(root, name, { root, answers });
    if (!isNews) return undefined;
    return {
      question: id,
      title: record.title,
      ...(answer ? { answer: answer.title } : {}),
      ...(answer?.by ? { by: answer.by.name } : {}),
      ...(built.length ? { built } : {}),
      ...(overruled ? { overruled } : {}),
    };
  });
}

/** What is told of a question after a change of it. */
const standing = ({
  waitsFor,
  answer,
  askedIn,
}: {
  waitsFor?: string | null;
  askedIn?: string;
  answer?: { title: string; decision?: string };
}): Pick<AnsweredQuestion, "waitsFor" | "answer" | "askedIn"> => ({
  ...(askedIn ? { askedIn } : {}),
  ...(waitsFor ? { waitsFor } : {}),
  ...(answer
    ? {
        answer: {
          title: answer.title,
          ...(answer.decision ? { decision: answer.decision } : {}),
        },
      }
    : {}),
});
/** Adds an answer: words, a choice, an agreement, or choices for the other
 * side. What it settles as a decision becomes a decision of the plan. Refused
 * as `answer-is-built` where that takes the place of something that is built
 * already, unless the caller has said so (`evenIfBuilt`). */
export function answerQuestion(
  input: WriteInput & {
    question: string;
    reply: Reply;
    by: Who;
    /** How many answers the caller has seen: another since is refused, since
     * it may change what is agreed to. */
    seen?: number;
    evenIfBuilt?: boolean;
    now?: Date;
  },
): Promise<AnsweredQuestion> {
  const id = bare(input.question);
  let seen = input.seen;
  return onNewestPlan(async () => {
    // What a later read would refuse is not saved.
    const { error } = replySchema.safeParse(input.reply);
    if (error)
      throw new PlanVersionError(
        "invalid-input",
        `This cannot be an answer: ${error.issues[0]!.path.join(".")}: ${error.issues[0]!.message}. Nothing was saved.`,
        [id],
      );
    const found = await reading(input, (now) => {
      const question = findQuestion(now, id);
      const { asked, answers, said, answer } = question;
      if (question.setAside)
        throw new PlanVersionError(
          "invalid-input",
          `${whySetAside(question)} Nothing was saved.`,
          [id],
        );
      if (question.isOther)
        throw new PlanVersionError(
          "invalid-input",
          `The record ${id} uses asked or answers for something else. Nothing was saved.`,
          [id],
        );
      const last = answers.at(-1),
        at = timeOfNext(question, input.now);
      // A repeated call: its answer is there already.
      if (last && (seen === undefined || seen <= answers.length)) {
        const before = answers.slice(0, -1);
        let again: Answer | undefined;
        try {
          again = turnFrom(input.reply, { by: input.by, at }, asked, before);
        } catch {
          // It would be another answer now.
        }
        // Unless what it settled was changed since: then it is said anew.
        const stillStands =
          said.settled?.turn !== answers.length ||
          answer?.turn === answers.length;
        // Nor does it say more to agree again to one's own decision.
        const { agree, words, title } = input.reply;
        const isAgreed =
          agree &&
          !words &&
          !title &&
          answer?.decision !== undefined &&
          answer.turn === said.proposal &&
          sameWho(answer.by, input.by);
        if (isAgreed || (again && sameTurn(again, last) && stillStands))
          return { question, already: true, revision: now.plan.revision };
      }
      if ((seen ??= answers.length) !== answers.length)
        throw new PlanVersionError(
          "conflict",
          `${id} got another answer meanwhile. Read it again before you answer; nothing was saved.`,
          [id],
        );
      if (
        input.reply.agree &&
        answer &&
        answer.turn === undefined &&
        said.settled?.turn === said.proposal
      )
        throw new PlanVersionError(
          "invalid-input",
          `The plan says “${shortened(answer.title)}” now: it was changed there. Answer in words if it is to be something else; nothing was saved.`,
          [id],
        );
      const turn: Answer = {
        id: newAnswerId(at),
        ...turnFrom(input.reply, { by: input.by, at }, asked, answers),
      };
      const about = question.owner ? [] : recordsAbout([turn]);
      requireRecords(inPlan(now), about);
      const next = conversation(asked, [...answers, turn]);
      const isNew = next.settled?.turn === answers.length + 1;
      const turns = turnsOf(asked, answers);
      if (isNew && next.settled?.isDecision && !input.evenIfBuilt)
        refuseIfBuilt(now, question, builtOn(question), next.settled);
      if (question.owner) give(now, question, [...answers, turn]);
      const held =
        turn.choices && !question.owner
          ? heldFrom(now, turn, recordsAbout([...turns, turn]))
          : [];
      return {
        question,
        already: false,
        revision: now.plan.revision,
        turn,
        next,
        seenBy: whoSaw(now, question, input.by),
        change: settling(now, question, [...answers, turn]),
        about,
        held,
      };
    });
    const { question, already, revision, turn, next, change } = found,
      { held = [], about = [], seenBy = [] } = found;
    const { answers, said, record, answer } = question;
    if (already || !turn || !next || !change) {
      return {
        question: id,
        turn: answers.length,
        ...standing(question),
        isSuggestion:
          !answers.at(-1)?.choices && said.settled?.turn !== answers.length,
        already: true,
        revision,
      };
    }
    const [own, ...others] = change.records;
    const checkpoint = question.owner
      ? revision
      : await save(
          input,
          revision,
          [
            { ...own!, ...connectedTo(about, held) },
            ...waitingOn(id, held),
            ...others,
          ],
          change.fields,
          `Answered ${id}: ${shortened(record.title)}`,
          held.length ? inOpenVersion(id) : undefined,
        );
    // What stands is read as everybody reads it, after the save.
    const after = await afterwards(input, id);
    return {
      question: id,
      turn: after.answers.findIndex((one) => idOf(one) === turn.id) + 1,
      ...standing(after),
      ...(answer && after.answer && answer.title !== after.answer.title
        ? { replaced: answer.title }
        : {}),
      ...(await hadSeen(
        input,
        { name: question.talk.name, question: id, turn: after.turn },
        answer,
        after.answer,
        seenBy,
      )),
      isSuggestion: !turn.choices && next.settled?.turn !== answers.length + 1,
      already: false,
      revision: checkpoint,
    };
  });
}

/** After a change by `by`: who is told that what stood stands no more. */
async function hadSeen(
  input: { root?: string | undefined; by: Who },
  noted: Parameters<typeof saidSomething>[1],
  before: Wording | undefined,
  after: Wording | undefined,
  seenBy: readonly string[],
): Promise<{ seenBy?: string[] }> {
  saidSomething(await projectRoot(input.root), noted, input.by, before, after);
  const isSame = before?.title === after?.title && before?.text === after?.text;
  return isSame || !seenBy.length ? {} : { seenBy: [...seenBy] };
}

/** Takes one's own last answer back, while nobody has said anything since: it
 * counts no more, and the question waits again. A decision it made is set
 * aside, or says again what was decided before; refused as `answer-is-built`
 * like another answer. It is for a wrong press: an offer is not taken back, nor
 * an answer where the decision was edited in between; another one follows. */
export function takeBackAnswer(
  input: WriteInput & {
    question: string;
    by: Who;
    /** Both as for an answer. A caller that may repeat its call says what it
     * has seen. */
    seen?: number;
    evenIfBuilt?: boolean;
    now?: Date;
  },
): Promise<{
  question: string;
  askedIn?: string;
  waitsFor?: string;
  /** What stands again. */
  answer?: { title: string; decision?: string };
  /** The agents that had seen it. They are told when they next look. */
  seenBy?: string[];
  /** It was taken back before: nothing was saved. */
  already: boolean;
  revision: string;
}> {
  const id = bare(input.question);
  let seen = input.seen;
  return onNewestPlan(async () => {
    const found = await reading(input, (now) => {
      const question = findQuestion(now, id);
      const { asked, answers, said, answer } = question,
        { revision } = now.plan;
      const refuse = (why: string) =>
        new PlanVersionError("invalid-input", `${why} Nothing was changed.`, [
          id,
        ]);
      const last = answers.at(-1);
      if (last?.takesBack && sameWho(last.by, input.by))
        return { already: true as const, revision };
      if (last && (seen ??= answers.length) !== answers.length)
        throw refuse(`${id} got another answer meanwhile.`);
      const why = whyNotTakenBack(now, question, input.by);
      if (why) throw refuse(why);
      const isDecided =
        said.settled?.turn === answers.length && said.settled.isDecision;
      const at = timeOfNext(question, input.now);
      const next: Answer[] = [
        ...answers,
        {
          id: newAnswerId(at),
          by: input.by,
          at,
          takesBack: answers.length,
        },
      ];
      const then = conversation(asked, next),
        again = then.settled && next[then.settled.turn - 1]!;
      if (isDecided && !input.evenIfBuilt)
        refuseIfBuilt(
          now,
          question,
          answer,
          then.settled?.isDecision && !standsAgain(question, again!)
            ? undefined
            : builtOn({ asked, answers: next, said: then }),
        );
      if (question.owner) give(now, question, next);
      return {
        already: false as const,
        isElsewhere: !!question.owner,
        answer,
        talk: question.talk.name,
        seenBy: whoSaw(now, question, input.by),
        change: settling(now, question, next),
        revision,
      };
    });
    if (found.already)
      return {
        question: id,
        ...standing(await afterwards(input, id)),
        already: true,
        revision: found.revision,
      };
    const { isElsewhere, change, answer, talk, seenBy, revision } = found;
    const checkpoint = isElsewhere
      ? revision
      : await save(
          input,
          revision,
          change.records,
          change.fields,
          `Took an answer to ${id} back`,
        );
    const after = await afterwards(input, id);
    return {
      question: id,
      ...standing(after),
      ...(await hadSeen(
        input,
        { name: talk, question: id, turn: after.turn },
        answer,
        after.answer,
        seenBy,
      )),
      already: false,
      revision: checkpoint,
    };
  });
}

/** Takes a question back: nothing waits for it any more. */
export function withdrawQuestion(
  input: WriteInput & {
    question: string;
    by: Who;
    reason?: string;
    now?: Date;
  },
): Promise<{ question: string; already: boolean; revision: string }> {
  const id = bare(input.question),
    reason = input.reason?.trim();
  return onNewestPlan(async () => {
    const found = await reading(input, (now) => ({
      question: findQuestion(now, id),
      revision: now.plan.revision,
    }));
    const { question, revision } = found;
    if (question.owner)
      throw new PlanVersionError(
        "invalid-input",
        `${id} was asked in ${question.owner.from.name}: withdraw it there.`,
        [id],
      );
    if (question.setAside === "withdrawn")
      return { question: id, already: true, revision };
    if (
      question.answer ||
      question.settledBy.length ||
      question.record.status === answeredInWords
    )
      throw new PlanVersionError(
        "invalid-input",
        `${id} is answered. Change the answer instead; nothing was changed.`,
        [id],
      );
    const withdrawn = {
      by: input.by,
      at: (input.now ?? new Date()).toISOString(),
      ...(reason ? { reason } : {}),
    };
    const checkpoint = await save(
      input,
      revision,
      [{ item: id, status: "superseded" }],
      question.isOther
        ? {}
        : { [id]: { asked: { ...question.asked, withdrawn } } },
      `Set aside ${id}`,
    );
    await afterwards(input, id);
    return { question: id, already: false, revision: checkpoint };
  });
}

export interface WrittenMessage {
  question: string;
  askedIn?: string;
  /** For whom the question waits now; none when for nobody. */
  waitsFor?: string;
  /** The last message says the same: nothing was written. */
  already: boolean;
  /** Those that came with it, and where they are. */
  photos?: PhotoNow[];
}
/** What photos without words say. Right after what the same hand asked or
 * answered they are a part of that; else, a reply perhaps, they are a turn of
 * their own. */
function ofPhotos(
  { answers, asked, talk }: Pick<Question, "answers" | "asked" | "talk">,
  by: Who,
): Pick<Message, "words" | "partOf"> {
  const answer = answers.at(-1),
    before = answer ?? asked;
  if (
    answer?.takesBack ||
    !before.by ||
    !sameWho(before.by, by) ||
    talkSince(talk.places, talk.name, before.at ?? "").length
  )
    return { words: "Photos" };
  return answer
    ? { words: "Photos with the answer", partOf: answer.id ?? answer.at }
    : withQuestion;
}
const withQuestion = {
  words: "Photos with the question",
  partOf: "question",
};
/** Writes under a question, which answers nothing: a remark, asking back, or
 * that it is resolved. It goes into the design folder, and with it into Git,
 * without a change of the plan. */
export async function writeToQuestion(
  input: CodeLinkOptions & {
    question: string;
    by: Who;
    words?: string | undefined;
    does?: Does | undefined;
    /** Without words they get some, since 0.9.24 shows a message without any
     * as none. */
    photos?: readonly NewPhoto[];
    /** The photos are the question's own, whatever was said since. */
    isOfAsking?: boolean;
    now?: Date;
  },
): Promise<WrittenMessage> {
  const id = bare(input.question),
    said = input.words?.trim(),
    { by, does, photos = [] } = input;
  if (!said && !photos.length && does !== "resolves" && does !== "opens")
    throw new PlanVersionError("invalid-input", "Say something: words.");
  if (said && said.length > 4000)
    throw new PlanVersionError(
      "invalid-input",
      "A message has at most 4,000 characters. Write several.",
    );
  const written = await reading(input, (now) => {
    const question = findQuestion(now, id);
    const { setAside, answers, isOther, resolved } = question;
    const { name, places } = question.talk;
    const message: Message = {
      by,
      at: timeOfNext(question, input.now),
      ...(said
        ? { words: said }
        : photos.length
          ? input.isOfAsking
            ? withQuestion
            : does
              ? { words: "Photos" }
              : ofPhotos(question, by)
          : {}),
      ...(does ? { does } : {}),
      ...notesOf(photos),
    };
    const photosHere = () => photosNow(now.root, id, name, message);
    // The question's own are shown once, whatever became of it since.
    if (
      input.isOfAsking &&
      allSince(places, name, "").some((one) => sameTurn(one, message))
    )
      return { isNew: false, photos: photosHere() };
    if (setAside || isOther)
      throw new PlanVersionError(
        "invalid-input",
        setAside
          ? `${whySetAside(question)} Nothing was written.`
          : `The record ${id} uses asked or answers for something else.`,
        [id],
      );
    if (does === "resolves" && !question.answer)
      throw new PlanVersionError(
        "invalid-input",
        `${id} is not answered yet. Answer it, or withdraw it if it no longer matters.`,
        [id],
      );
    if (does === "opens" && !resolved)
      throw new PlanVersionError(
        "invalid-input",
        `${id} is not marked as resolved.`,
        [id],
      );
    // Said again, a message says nothing; after another answer it does.
    const last = allSince(places, name, lastAnswer(answers)?.at ?? "").at(-1);
    // To another checkout's question it goes there first, and into the design
    // from there.
    const base = question.owner ? onThisMachine : inDesign;
    const isNew = withPhotosKept(now.root, name, photos, () =>
      addNext({ root: now.root, base }, name, message, last),
    );
    return { isNew, photos: photosHere() };
  });
  const { waitsFor, askedIn } = await afterwards(input, id);
  return {
    question: id,
    ...(askedIn ? { askedIn } : {}),
    ...(waitsFor === undefined ? {} : { waitsFor }),
    already: !written.isNew,
    ...(written.photos.length ? { photos: written.photos } : {}),
  };
}
