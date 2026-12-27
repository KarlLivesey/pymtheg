// SPDX-License-Identifier: MIT
/** Questions asked, answered and taken back in the plan. The CLI (`pymtheg
 * questions`) and MCP (`questions`) call the same functions.
 *
 * Every change is one checkpoint, made again on the newer plan when another
 * writer saved first. A repeated question or answer saves nothing. */
import { randomUUID } from "node:crypto";
import { StaleRevision, staleAttempts } from "./import-merge.js";
import { answeredInWords, settledStatuses } from "./plan-progress.js";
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
  lastAnswer,
  recordsAbout,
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
  addMessage,
  talkName,
  talkPage,
  talkSince,
} from "./question-talk-files.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { planItemSchema, type PlanItem } from "./schema.js";
import {
  type Reading,
  reading,
  questionFrom,
  findQuestion,
  decisionId,
  type Question,
  decisionOf,
  restingOn,
  notThere,
  questions,
  readQuestion,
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
  const had = store.db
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
function requireRecords({ plan }: Reading, about: readonly string[]) {
  const unknown = about.filter((id) => !plan.records.progressFacts(id));
  if (unknown.length)
    throw new PlanVersionError(
      "item-not-found",
      `No planning record ${unknown.join(", ")}. Nothing was saved.`,
      unknown,
    );
}

export interface AskedQuestion {
  question: string;
  /** For whom it waits: person, agent, anyone or a name. */
  waitsFor: string;
  /** Records that wait for it now. */
  holdsUp: number;
  /** Records it is about that do not wait: they are built or settled, or an
   * imported document defines them. */
  notHeld: string[];
  /** It was asked before and still waits: nothing was saved. */
  already: boolean;
  revision: string;
}
/** Asks a question. Where the asker says that they wait, the records it is
 * about and still to do depend on it from now on, and it joins the open
 * version with them. */
export async function askQuestion(
  input: WriteInput & { ask: Ask; by: Who; now?: Date },
): Promise<AskedQuestion> {
  const { title, situation } = input.ask;
  const asked = askedFrom(input.ask, {
    key: randomUUID(),
    by: input.by,
    at: (input.now ?? new Date()).toISOString(),
  });
  const turn = turnsOf(asked, [])[0]!,
    about = recordsAbout([turn]);
  const saved = await onNewestPlan(async () => {
    const found = await reading(input, (now) => {
      requireRecords(now, about);
      for (const record of now.plan.records.ofKinds(questions)) {
        if (record.title !== title || record.detail !== situation) continue;
        const before = questionFrom(now, record);
        if (
          before.stands === "waits" &&
          !before.answers.length &&
          sameTurn(turnsOf(before.asked, [])[0]!, turn)
        )
          return { id: record.id, already: true, revision: now.plan.revision };
      }
      return {
        id: freeId(now, (n) => `Q${n}`),
        already: false,
        held: heldFrom(now, turn, about),
        revision: now.plan.revision,
      };
    });
    if (!found && about.length)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${about.join(", ")}. Nothing was saved.`,
        about,
      );
    const {
      id,
      already,
      held = [],
      revision,
    } = found ?? { id: "Q1", already: false, revision: "" };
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
  const { holdsUp, waitsFor } = await readQuestion({
    ...input,
    question: saved.id,
  });
  return {
    question: saved.id,
    waitsFor: waitsFor ?? asked.for,
    holdsUp: holdsUp.total,
    notHeld: saved.notHeld,
    already: saved.already,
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
  /** The number of the answer. */
  turn: number;
  /** For whom it waits now; none when it is settled. */
  waitsFor?: string;
  /** What is settled now, and the plan's record of it if it was decided. */
  answer?: { title: string; decision?: string };
  /** What was settled before and is not any more. */
  replaced?: string;
  /** It is a suggestion: whom the question is for has still to say. */
  isSuggestion: boolean;
  /** The last answer said the same: nothing was saved. */
  already: boolean;
  revision: string;
}
/** The time of what is said now: after everything one can see of the question,
 * however the clocks differ. The order of time is the order of the talk. */
function timeOfNext(
  { root }: Reading,
  { record, asked, answers }: Question,
  now = new Date(),
): string {
  const said = talkPage(root, talkName(record.id, asked), 0, 1).messages[0];
  const last = Math.max(
    ...[asked.at, answers.at(-1)?.at, said?.at].map(
      (at) => (at === undefined ? 0 : Date.parse(at)) || 0,
    ),
  );
  return new Date(Math.max(now.getTime(), last + 1)).toISOString();
}

/** What was built before was built on: the decision, or what the asker went
 * on with. */
const builtOn = ({
  asked,
  answers,
  said,
  answer,
}: Pick<Question, "asked" | "answers" | "said" | "answer">) =>
  answer?.decision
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
  const built = restingOn(now, question).filter((one) =>
    ["built", "unverified"].includes(now.judge.progress(one)),
  );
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

/** What is told of a question after a change of it. */
const standing = ({
  waitsFor,
  answer,
}: {
  waitsFor?: string | null;
  answer?: { title: string; decision?: string };
}): Pick<AnsweredQuestion, "waitsFor" | "answer"> => ({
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
    const found = await reading(input, (now) => {
      const question = findQuestion(now, id);
      const { asked, answers, said, stands, answer } = question;
      if (stands === "set-aside")
        throw new PlanVersionError(
          "invalid-input",
          `${id} was set aside. Ask it again to have it answered.`,
          [id],
        );
      if (question.isOther)
        throw new PlanVersionError(
          "invalid-input",
          `The record ${id} uses asked or answers for something else. Nothing was saved.`,
          [id],
        );
      const last = answers.at(-1),
        at = timeOfNext(now, question, input.now);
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
      const own = decisionOf(now, id),
        ownRecord = own && now.plan.records.record(own);
      const turn: Answer = {
        ...turnFrom(input.reply, { by: input.by, at }, asked, answers),
        ...(ownRecord && !(answer?.decision === own && answer?.turn)
          ? {
              stood: {
                title: ownRecord.title,
                text: ownRecord.detail,
                status: ownRecord.status,
              },
            }
          : {}),
      };
      const about = recordsAbout([turn]);
      requireRecords(now, about);
      const next = conversation(asked, [...answers, turn]);
      const isNew = next.settled?.turn === answers.length + 1;
      const turns = turnsOf(asked, answers);
      if (isNew && next.settled?.isDecision && !input.evenIfBuilt)
        refuseIfBuilt(now, question, builtOn(question), next.settled);
      const all = recordsAbout([...turns, turn]);
      return {
        question,
        already: false,
        revision: now.plan.revision,
        turn,
        next,
        decision:
          isNew && next.settled?.isDecision
            ? {
                id:
                  own ??
                  freeId(now, (n) => decisionId(id) + (n > 1 ? `-${n}` : "")),
                isNew: !own,
                settled: next.settled,
              }
            : undefined,
        about,
        held: turn.choices ? heldFrom(now, turn, all) : [],
      };
    });
    if (!found) return notThere(id);
    const { question, already, revision, turn, next, decision } = found,
      { held = [], about = [] } = found;
    const { answers, said, record, answer } = question;
    if (already || !turn || !next) {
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
    const status = questionStatus(record, next);
    const checkpoint = await save(
      input,
      revision,
      [
        { item: id, status, ...connectedTo(about, held) },
        ...waitingOn(id, held),
        ...(decision
          ? [
              {
                item: decision.id,
                title: decision.settled.title,
                kind: "decision" as const,
                note: decision.settled.text,
                ...(decision.isNew
                  ? { connections: [{ kind: "satisfies" as const, to: id }] }
                  : {}),
              },
            ]
          : []),
      ],
      {
        [id]: { answers: [...answers, turn] },
        ...(decision ? { [decision.id]: { status: "accepted" } } : {}),
      },
      `Answered ${id}: ${shortened(record.title)}`,
      held.length ? inOpenVersion(id) : undefined,
    );
    // What stands is read as everybody reads it, after the save.
    const after = await readQuestion({ ...input, question: id });
    return {
      question: id,
      turn: answers.length + 1,
      ...standing(after),
      ...(answer && after.answer && answer.title !== after.answer.title
        ? { replaced: answer.title }
        : {}),
      isSuggestion: !turn.choices && next.settled?.turn !== answers.length + 1,
      already: false,
      revision: checkpoint,
    };
  });
}

/** Takes one's own last answer back, while nobody has said anything since: it
 * counts no more, and the question waits again. A decision it made is set
 * aside, or says again what it said before; refused as `answer-is-built` like
 * another answer. An offer is not taken back: a better one follows it. */
export function takeBackAnswer(
  input: WriteInput & {
    question: string;
    by: Who;
    /** Both as for an answer. A caller that may repeat its call says what it
     * has seen: the same call after another answer would take that one back. */
    seen?: number;
    evenIfBuilt?: boolean;
    now?: Date;
  },
): Promise<{
  question: string;
  waitsFor?: string;
  /** What stands again. */
  answer?: { title: string; decision?: string };
  /** It was taken back before: nothing was saved. */
  already: boolean;
  revision: string;
}> {
  const id = bare(input.question);
  let seen = input.seen;
  return onNewestPlan(async () => {
    const found = await reading(input, (now) => {
      const question = findQuestion(now, id);
      const { record, asked, answers, said, answer, stands } = question,
        { revision } = now.plan;
      const refuse = (why: string) =>
        new PlanVersionError("invalid-input", `${why} Nothing was changed.`, [
          id,
        ]);
      const last = answers.at(-1);
      if (last?.takenBack && sameWho(last.takenBack.by, input.by))
        return { already: true as const, revision };
      if (!last || last.takenBack || stands === "set-aside")
        throw refuse(`${id} has no answer to take back.`);
      if ((seen ??= answers.length) !== answers.length)
        throw refuse(`${id} got another answer meanwhile.`);
      if (!sameWho(last.by, input.by))
        throw refuse(
          `The last answer to ${id} is not yours: only ${last.by.name} can take it back.`,
        );
      if (last.choices || last.about?.length)
        throw refuse(
          "An answer that offers choices or names records is not taken back. Give a better one.",
        );
      const since = talkSince(now.root, talkName(id, asked), last.at)[0];
      if (since)
        throw refuse(
          `${since.by.name} has written something since. Give another answer instead.`,
        );
      const isDecided =
        said.settled?.turn === answers.length && said.settled.isDecision;
      if (isDecided && answer?.turn !== answers.length)
        throw refuse(
          "The decision was changed in the plan since. Give another answer instead.",
        );
      const at = timeOfNext(now, question, input.now);
      const marked = [
        ...answers.slice(0, -1),
        { ...last, takenBack: { by: input.by, at } },
      ];
      const then = conversation(asked, marked);
      const before: (Wording & { status: PlanItem["status"] }) | undefined =
        last.stood
          ? {
              title: last.stood.title,
              text: last.stood.text,
              // Any other word is none that a record can have.
              status:
                planItemSchema.shape.status.safeParse(last.stood.status).data ??
                "proposed",
            }
          : then.settled?.isDecision
            ? { ...then.settled, status: "accepted" }
            : undefined;
      if (isDecided && !input.evenIfBuilt)
        refuseIfBuilt(
          now,
          question,
          answer,
          before && settledStatuses.has(before.status)
            ? before
            : builtOn({ asked, answers: marked, said: then }),
        );
      return {
        already: false as const,
        record,
        marked,
        then,
        before,
        decision: isDecided ? answer?.decision : undefined,
        revision,
      };
    });
    if (!found) return notThere(id);
    if (found.already)
      return {
        question: id,
        ...standing(await readQuestion({ ...input, question: id })),
        already: true,
        revision: found.revision,
      };
    const { record, marked, then, before, decision, revision } = found;
    const checkpoint = await save(
      input,
      revision,
      [
        { item: id, status: questionStatus(record, then) },
        ...(decision
          ? [
              before
                ? { item: decision, title: before.title, note: before.text }
                : { item: decision, status: "superseded" as const },
            ]
          : []),
      ],
      {
        [id]: { answers: marked },
        ...(decision && before
          ? { [decision]: { status: before.status } }
          : {}),
      },
      `Took an answer to ${id} back`,
    );
    return {
      question: id,
      ...standing(await readQuestion({ ...input, question: id })),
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
      isAnswered: now.judge.status(now.plan.records.record(id)!) === "answered",
      revision: now.plan.revision,
    }));
    if (!found) return notThere(id);
    const { question, isAnswered, revision } = found;
    if (question.stands === "set-aside")
      return { question: id, already: true, revision };
    if (isAnswered)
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
    return {
      question: id,
      already: false,
      revision: await save(
        input,
        revision,
        [{ item: id, status: "superseded" }],
        question.isOther
          ? {}
          : { [id]: { asked: { ...question.asked, withdrawn } } },
        `Set aside ${id}`,
      ),
    };
  });
}

export interface WrittenMessage {
  question: string;
  /** For whom the question waits now; none when for nobody. */
  waitsFor?: string;
  /** The last message says the same: nothing was written. */
  already: boolean;
}
/** Writes under a question, which answers nothing: a remark, asking back, or
 * that it is resolved. It goes into the design folder, and with it into Git,
 * without a change of the plan. */
export async function writeToQuestion(
  input: CodeLinkOptions & {
    question: string;
    by: Who;
    words?: string;
    does?: Does;
    now?: Date;
  },
): Promise<WrittenMessage> {
  const id = bare(input.question),
    words = input.words?.trim(),
    { by, does } = input;
  if (!words && does !== "resolves" && does !== "opens")
    throw new PlanVersionError("invalid-input", "Say something: words.");
  if (words && words.length > 4000)
    throw new PlanVersionError(
      "invalid-input",
      "A message has at most 4,000 characters. Write several.",
    );
  const written = await reading(input, (now) => {
    const question = findQuestion(now, id);
    const { stands, asked, answers, isOther, resolved } = question;
    if (stands === "set-aside" || isOther)
      throw new PlanVersionError(
        "invalid-input",
        stands === "set-aside"
          ? `${id} was set aside. Ask it again to talk about it.`
          : `The record ${id} uses asked or answers for something else.`,
        [id],
      );
    if (
      does === "resolves" &&
      now.judge.status(now.plan.records.record(id)!) !== "answered"
    )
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
    const name = talkName(id, asked);
    // Said again, a message says nothing; after another answer it does.
    const last = talkSince(now.root, name, lastAnswer(answers)?.at ?? "").at(
      -1,
    );
    const message: Message = {
      by,
      at: timeOfNext(now, question, input.now),
      ...(words ? { words } : {}),
      ...(does ? { does } : {}),
    };
    if (last && sameTurn({ ...last }, { ...message })) return true;
    addMessage(now.root, name, message);
    return false;
  });
  if (written === null) return notThere(id);
  const { waitsFor } = await readQuestion({ ...input, question: id });
  return {
    question: id,
    ...(waitsFor === undefined ? {} : { waitsFor }),
    already: written,
  };
}
