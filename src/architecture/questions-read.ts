// SPDX-License-Identifier: MIT
/** The plan's questions as they are read, and one of them whole. What a
 * question is, is question.ts; asking and answering is questions-change.ts;
 * the list of them is questions-list.ts. */
import type { OtherCheckout } from "../shared/git-folders.js";
import {
  betweenCheckouts,
  talkPlaces,
  type Between,
  type Copy,
  type Checkouts,
  type Owner,
} from "./question-copies.js";
import { projectRoot } from "./code-links-store.js";
import {
  decisionAfter,
  idOf,
  loosened,
  together,
  wordingOf,
  type Edit,
  type Loose,
} from "./question-together.js";
import { linkedWorktree } from "../shared/linked-worktree.js";
import { draftsIn, type Draft } from "./question-drafts.js";
import { withPhotos, type TalkShown } from "./photo-files.js";
import { newPlanItem } from "./planning.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { afterTalk, type TalkStands } from "./question-talk.js";
import {
  talkName,
  designsWithTalk,
  feedbackName,
  talkPage,
  talkSince,
  type TalkPlace,
} from "./question-talk-files.js";
import type { PlanCode } from "./plan-code.js";
import { openWaits } from "./plan-next.js";
import { bare, planRecordsOf } from "./plan-records-read.js";
import { withPlan } from "./plan-snapshot.js";
import { answeredInWords } from "./plan-progress.js";
import { shownStates } from "./plan-shown-state.js";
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
  type Settled,
  type Who,
} from "./question.js";
import type { PlanItem } from "./schema.js";
import type { ArchitectureStore } from "./store.js";

/** `answered` also where only another record settles it. */
export type Stands = "waits" | "answered" | "set-aside";

/** A record that a question holds up or that rests on it. */
export interface Resting {
  record: string;
  kind: string;
  title: string;
  state: string;
  /** It cannot go on before whoever reads the question has answered it. */
  waitsForYou?: true;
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
  askedIn?: string;
  /** An answer decided this before the plan was changed to what stands. */
  overruled?: { title: string; by?: string };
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
  talk: TalkShown;
  /** What was said only on this machine, the latest first. */
  onlyHere?: (Draft & { worktree?: string })[];
  onlyHereTotal?: number;
  /** Which there are, where not all are on the page. */
  onlyHereIds?: string[];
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
  root: string;
  /** What other checkouts say of questions; looked for when first asked. */
  checkouts: () => Checkouts;
  /** Whether a checkout's design has talk of a question, by its talk's name. */
  hasTalk: (root: string, name: string) => boolean;
  /** Neither where the project has no plan yet: other checkouts can have
   * questions all the same. */
  store: ArchitectureStore | null;
  code: PlanCode | null;
  plan: PlanReading;
  judge: ReturnType<typeof statusJudge>;
  /** The IDs that records have now whose ID was this one when somebody wrote
   * it; none where there is no such record any more. */
  idsNow: (id: string) => readonly string[];
  /** Whether the open version has put a record away (`table.putAway`). */
  isPutAway: (id: string) => boolean;
}
/** What is read of a plan that is open. */
export function readingOf(
  root: string,
  plan: PlanReading,
  { store, code }: Pick<Reading, "store" | "code">,
  /** The other checkouts, where they are known already. */
  among?: readonly OtherCheckout[],
): Reading {
  let checkouts: Checkouts | undefined,
    putAway: ReadonlySet<string> | undefined,
    renamed: ReturnType<PlanReading["records"]["byEarlierId"]> | undefined;
  return {
    root,
    checkouts: () => (checkouts ??= betweenCheckouts(root, "all", among)),
    hasTalk: designsWithTalk(),
    store,
    code,
    plan,
    idsNow: (id) =>
      plan.records.record(id)
        ? [bare(id)]
        : ((renamed ??= plan.records.byEarlierId()).get(bare(id)) ?? []),
    judge: statusJudge(plan.records, code ?? { linksOf: () => [] }),
    isPutAway: (id) => !!store && (putAway ??= table.putAway(store.db)).has(id),
  };
}
/** `use` on the head plan, or an empty one. */
export async function reading<T>(
  input: ReadInput,
  use: (now: Reading) => T,
): Promise<T> {
  const read = (
    root: string,
    plan: PlanReading,
    from: Pick<Reading, "store" | "code">,
  ) => use(readingOf(root, plan, from));
  try {
    return await withPlan(
      { ...input, noSync: true, storedGraph: true, orEmpty: true },
      false,
      (store, plan, code, root) => read(root, plan, { store, code }),
    );
  } catch (error) {
    if (!(error instanceof PlanVersionError) || error.code !== "no-plan")
      throw error;
    const root = await projectRoot(input.root);
    return read(
      root,
      { revision: "", records: planRecordsOf([]) },
      { store: null, code: null },
    );
  }
}

/** A question with what follows from its turns and from the plan. */
export interface Question {
  record: PlanItem;
  asked: Asked;
  answers: readonly Answer[];
  isOther: boolean;
  /** From the turns alone. */
  said: Conversation;
  stands: Stands;
  /** Why it is set aside: it was withdrawn for good, or the open version has
   * dropped it or switched it off, and it can come back. */
  setAside?: "withdrawn" | "dropped";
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
  /** The decisions its answers made, the first one first, and which of them
   * count now. A copy of an earlier release does not say. */
  decisions?: Decided;
  /** What stands now; none while nothing does. */
  answer?: StandingAnswer;
  /** Its talk's name, and where that is. */
  talk: { name: string; places: TalkPlace[] };
  /** Another checkout gave an answer, or took one back, that the plan here
   * does not have yet. */
  isNews: boolean;
  /** The answers the plan has that it was asked in. */
  known: readonly Answer[];
  /** Its decision was edited there after them. */
  edit?: Edit;
  /** What was last decided in an answer, where the plan says otherwise since. */
  overruled?: { title: string; by?: string };
  /** The other checkout that asked it: it writes the answers into its plan,
   * also where Git has brought the question here. */
  owner?: Owner;
  isInPlan: boolean;
}
/** What stands: the plan's record of it, where there is one, and else what
 * was told. The turn it came from says who and when, while the record still
 * says the same. */
interface StandingAnswer {
  title: string;
  text: string;
  /** The plan's record of it. */
  decision?: string;
  /** An agent told a person how it is: nobody decided that. */
  isTold?: true;
  turn?: number;
  by?: Who;
  /** The choice it is, by its ID. */
  choice?: string;
  /** Whose words they are, where `by` only agreed. */
  agreedWith?: string;
  at?: string;
}
type Decided = NonNullable<Copy["decisions"]>;
/** The decision an answer made or changed. */
export const decisionOfTurn = (
  question: string,
  decisions: Decided,
  { decision }: Answer,
) =>
  decisions.find(({ id }) => id === (decision ?? decisionId(question))) ??
  (decision === undefined ? decisions[0] : undefined);
/** Whether what `turn` decided stands again once those after it are taken
 * back: not where its decision was dropped since. */
export const standsAgain = (
  {
    record,
    owner,
    decisions,
  }: Pick<Question, "record" | "owner" | "decisions">,
  turn: Answer,
) =>
  !decisions ||
  !!decisionOfTurn(owner?.copy.question ?? record.id, decisions, turn)?.counts;
const has = (list: readonly Answer[], answer: Answer) =>
  list.some((one) => idOf(one) === idOf(answer));
type Wording = Pick<StandingAnswer, "title" | "text" | "decision">;
const saysTheSame = (a: Wording | undefined, b: Wording | undefined) =>
  a?.title === b?.title && a?.text === b?.text;
const editOf = (
  stands: Wording | undefined,
  loose: readonly Loose[],
): Edit => ({
  stands: stands && wordingOf(stands),
  over: new Map(loose.map(({ id, over }) => [id, over])),
});
/** What stands, and for whom the question waits then, when `answers` came to
 * those the plan has (`known`). What the plan says (`planned`) stands until
 * they change its decision, by the rule that writes it there; so it reads the
 * same before and after they are taken. */
function standing(
  question: Pick<
    Question,
    | "record"
    | "asked"
    | "known"
    | "answers"
    | "said"
    | "edit"
    | "owner"
    | "decisions"
  >,
  planned: Wording | undefined,
): Pick<Question, "answer" | "overruled"> & { settledFor: string | null } {
  const { asked, known, answers, said, edit } = question,
    { settled } = said;
  const { is, isNew, isTakenBack } = decisionAfter(asked, known, answers, edit);
  // Words that decide nothing are in no record: the last ones stand.
  const isTold =
    settled &&
    !settled.isDecision &&
    (planned
      ? saysTheSame(planned, conversation(asked, known).settled)
      : !has(known, answers[settled.turn - 1]!));
  const stands: Wording | undefined =
    isNew || isTold
      ? settled
      : isTakenBack
        ? is && !standsAgain(question, is.given)
          ? undefined
          : settled
        : planned;
  const by = settled && answers[settled.turn - 1]?.by.name;
  return {
    ...(stands
      ? {
          answer:
            settled && saysTheSame(stands, settled)
              ? {
                  ...(planned?.decision && stands === planned
                    ? { decision: planned.decision }
                    : settled.isDecision
                      ? {}
                      : { isTold: true as const }),
                  ...answerOfTurn(turnsOf(asked, answers), settled),
                }
              : stands,
        }
      : {}),
    ...(edit && !isNew && settled?.isDecision
      ? { overruled: { title: settled.title, ...(by ? { by } : {}) } }
      : {}),
    settledFor: stands
      ? settled
        ? said.waitsFor
        : null
      : (said.waitsFor ?? said.target),
  };
}
/** An answer as its turn says it. */
function answerOfTurn(
  turns: readonly Partial<Answer>[],
  { turn, title, text }: Settled,
): StandingAnswer {
  const { by, at, agrees } = turns[turn]!;
  const meant = meaningOf(turns, turn),
    agreedWith = agrees === undefined ? undefined : meant?.saidBy;
  return {
    title,
    text,
    turn,
    ...(by ? { by } : {}),
    ...(meant?.choice === undefined ? {} : { choice: meant.choice }),
    ...(agreedWith === undefined ? {} : { agreedWith }),
    ...(at === undefined ? {} : { at }),
  };
}
/** The latest of them; what has no time is before all that has. */
const latest = (said: readonly (Question["last"] | undefined)[]) =>
  said.reduce<Question["last"]>(
    (a, b) => (b && (b.at ?? "") >= (a.at ?? "") ? b : a),
    {},
  );
/** What was said of a question since its last answer, on top of the rest. */
function withTalk(
  question: Omit<
    Question,
    "stands" | "waitsFor" | "resolved" | "askedBack" | "speaker" | "last"
  >,
  settledFor: string | null,
  setAside: Question["setAside"],
): Question {
  const { asked, answers, said, talk } = question;
  const since = talkSince(
    talk.places,
    talk.name,
    lastAnswer(answers)?.at ?? asked.at ?? "",
  );
  const { waitsFor, speaker, resolved }: TalkStands = setAside
    ? { waitsFor: null }
    : afterTalk(asked, answers, said.decider, settledFor, since);
  return {
    ...question,
    ...(setAside ? { setAside } : {}),
    stands: setAside ? "set-aside" : waitsFor === null ? "answered" : "waits",
    waitsFor,
    ...(resolved ? { resolved } : {}),
    ...(speaker && !resolved ? { askedBack: true as const } : {}),
    speaker: speaker ?? said.speaker,
    last: latest([asked, answers.at(-1), since.at(-1)]),
  };
}
/** Another checkout's question, with all that was answered. */
function fromOwner(
  { root, hasTalk }: Reading,
  owner: Owner,
  between: Between,
  record: PlanItem,
  /** What the plan here has of it. */
  own?: { answers: readonly Answer[]; settledBy: string[] },
): Question {
  const { asked, answers: known, stands, isSetAside, decisions } = owner.copy,
    decided = decisions ? { decisions } : {},
    name = talkName(record.id, asked);
  const turns = turnsOf(asked, own?.answers ?? []);
  const loose = [
    ...(own?.answers ?? []).map((answer) => loosened(answer, turns)),
    ...between.loose,
  ];
  const answers = together(asked, known, loose),
    said = conversation(asked, answers);
  const edit = owner.copy.isEdited ? editOf(stands, loose) : undefined;
  const { settledFor, ...standsThere } = standing(
    {
      record,
      asked,
      known,
      answers,
      said,
      owner,
      ...decided,
      ...(edit ? { edit } : {}),
    },
    stands,
  );
  return withTalk(
    {
      record,
      asked,
      answers,
      isOther: false,
      said,
      settledBy: own?.settledBy ?? [],
      ...decided,
      isNews: answers !== known,
      known,
      ...(edit ? { edit } : {}),
      talk: {
        name,
        places: talkPlaces(root, name, between, hasTalk),
      },
      owner,
      isInPlan: !!own,
      ...standsThere,
    },
    settledFor,
    isSetAside ? (asked.withdrawn ? "withdrawn" : "dropped") : undefined,
  );
}
/** The checkouts that have drafts of a question, by its talk's name. */
export const draftRoots = (now: Reading, name: string) =>
  now
    .checkouts()
    .of(name)
    .drafts.map(({ root }) => root);
export function questionFrom(
  now: Reading,
  record: PlanItem,
  /** What other checkouts say of it: looked for, unless it is given. */
  given?: Between,
): Question {
  const { root, plan, judge } = now;
  const fields = questionFields(record),
    { asked } = fields,
    name = talkName(record.id, asked),
    between = given ?? now.checkouts().of(name);
  const settledBy = plan.records
    .satisfiersOf(record.id)
    .filter(
      (id) =>
        !now.isPutAway(id) &&
        ["accepted", "built"].includes(judge.progress(id)),
    );
  // As the plan shows it (plan-shown-state.ts): what the open version has put
  // away answers nothing, and waits for nobody.
  const status = now.isPutAway(record.id)
    ? "superseded"
    : settledBy.length || record.status === answeredInWords
      ? judge.status(record)
      : record.status === "superseded"
        ? record.status
        : "open";
  if (between.owner && !between.isOwn && !fields.isOther)
    return fromOwner(now, between.owner, between, record, {
      answers: fields.answers,
      settledBy,
    });
  const answers = fields.isOther
    ? fields.answers
    : together(asked, fields.answers, between.loose);
  const known = fields.answers,
    isNews = answers !== known,
    said = conversation(asked, answers);
  const decisions = decisionsOf(now, record.id).map((id) => ({
    id,
    counts: settledBy.includes(id),
  }));
  // The plan has the last word: another record can settle a question, and an
  // edited decision settles none until it is accepted again.
  const inPlan = () => {
    const decision =
      decisions.findLast(({ counts }) => counts)?.id ?? settledBy[0];
    const held = decision && plan.records.record(decision);
    if (held) return { title: held.title, text: held.detail, decision };
    const { settled } = conversation(asked, known);
    return settled?.isDecision ? undefined : settled;
  };
  const planned = status === "answered" ? inPlan() : undefined,
    edit = isAsDecided(now, { record, asked }, decisions)
      ? undefined
      : editOf(planned, between.loose);
  const { settledFor, ...stands } = standing(
    {
      record,
      asked,
      known,
      answers,
      said,
      decisions,
      ...(edit ? { edit } : {}),
    },
    planned,
  );
  return withTalk(
    {
      record,
      ...fields,
      answers,
      said,
      settledBy,
      decisions,
      isNews,
      known,
      ...(edit ? { edit } : {}),
      isInPlan: true,
      talk: { name, places: talkPlaces(root, name, between, now.hasTalk) },
      ...stands,
    },
    !isNews && status === "answered" && !stands.answer ? null : settledFor,
    status === "superseded"
      ? record.status === status
        ? "withdrawn"
        : "dropped"
      : undefined,
  );
}

/** The questions other checkouts asked that the plan here does not have, each
 * under its ID there and the checkout's name: `Q1@name`. */
export function questionsElsewhere(now: Reading): Question[] {
  const asked = [...now.checkouts().all].filter(([, { owner }]) => owner);
  if (!asked.length) return [];
  const here = new Set<string>();
  for (const record of now.plan.records.ofKinds(questions))
    here.add(talkName(record.id, questionFields(record).asked));
  return asked.flatMap(([name, between]) => {
    const { from, copy } = between.owner!;
    if (here.has(name) || talkName("", copy.asked) !== name) return [];
    return fromOwner(now, between.owner!, between, {
      ...newPlanItem(`${copy.question}@${from.name}`),
      kind: "question",
      title: copy.title,
      detail: copy.situation,
    });
  });
}
export function findQuestion(now: Reading, id: string): Question {
  const record = now.plan.records.record(id);
  if (record?.kind === "question") return questionFrom(now, record);
  const others = questionsElsewhere(now);
  const found = others.find((one) => one.record.id === id);
  if (found) return found;
  const like = others.filter((one) => one.owner?.copy.question === id);
  if (!record && feedbackName.test(id))
    throw new PlanVersionError(
      "invalid-input",
      `${id} is feedback: it has no answer. Write under it, or say that it is resolved.`,
      [id],
    );
  throw new PlanVersionError(
    "item-not-found",
    record
      ? `${id} is a ${record.kind}, no question.`
      : `No question ${id}${like.length ? ` here. Asked in another worktree: ${like.map((one) => one.record.id).join(", ")}` : ""}.`,
    [id],
  );
}
/** The first decision that its answers make; the next ones have a number. */
export const decisionId = (question: string) =>
  `${question.slice(0, 100)}-answer`;
/** Whether a decision has the ID that an answer to the question gives it. */
export const isIdOfDecision = (decision: string, question: string) =>
  decision.startsWith(decisionId(question)) &&
  /^(-\d+)?$/.test(decision.slice(decisionId(question).length));
/** The decisions its answers made, the first one first. */
export function decisionsOf({ plan }: Reading, id: string): string[] {
  const first = decisionId(id),
    numberOf = (one: string) => Number(one.slice(first.length + 1) || 1);
  return plan.records
    .satisfiersOf(id)
    .filter(
      (one) =>
        isIdOfDecision(one, id) &&
        plan.records.progressFacts(one)?.kind === "decision",
    )
    .sort((a, b) => numberOf(a) - numberOf(b));
}
/** What to say to who wants to go on with a question that is set aside. */
export const whySetAside = ({ record, owner, setAside }: Question) =>
  setAside === "withdrawn"
    ? `${record.id} was withdrawn. Ask it again.`
    : owner
      ? `${record.id} is set aside in the plan of ${owner.from.name}. Plan it again there first (replan ${owner.copy.question}).`
      : `${record.id} was dropped from the open version, or switched off in it. Plan it again first (replan ${record.id}).`;

/** Whether the decision's record is exactly as the answers left it, and nobody
 * edited it since, or put another decision in its place. */
export function isAsDecided(
  now: Reading,
  { record, asked }: Pick<Question, "record" | "asked">,
  decisions: Decided,
): boolean {
  const { answers } = questionFields(record),
    said = conversation(asked, answers);
  const own = said.settled?.isDecision
    ? decisionOfTurn(record.id, decisions, answers[said.settled.turn - 1]!)
    : decisions.at(-1);
  const held = own && now.plan.records.record(own.id);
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
  const { record, asked, answers, known, edit, said, setAside, talk } =
      question,
    last = answers.at(-1);
  if (setAside === "withdrawn") return `${record.id} was withdrawn.`;
  if (!last || last.takesBack)
    return `${record.id} has no answer to take back.`;
  if (!sameWho(last.by, by))
    return `The last answer to ${record.id} is not yours: only ${last.by.name} can take it back.`;
  if (last.choices || last.about || last.meanwhile)
    return "An answer that offers choices or names records is not taken back. Give a better one.";
  const since = talkSince(talk.places, talk.name, last.at)[0];
  if (since)
    return `${since.by.name} has written something since. Give another answer instead.`;
  if (
    said.settled?.turn === answers.length &&
    said.settled.isDecision &&
    (last.afterEdit || edit)
  ) {
    const isBefore =
      last.afterEdit || decisionAfter(asked, known, answers, edit).isNew;
    return `The decision was changed in the plan ${isBefore ? "before" : "since"} this answer. Give another answer instead.`;
  }
  return undefined;
}

/** Records with the state that they are shown with everywhere: those that the
 * plan here has. */
export function resting(
  { store, code, plan }: Reading,
  ids: readonly string[],
): Resting[] {
  const records = ids.flatMap((id) => plan.records.record(id) ?? []);
  return store && code
    ? [...shownStates(store.db, plan, code, records)].map(
        ([{ id, title, kind }, { state }]) => ({
          record: id,
          kind,
          title,
          state,
        }),
      )
    : [];
}
/** The records that rest on a question: those that depend on it, and those
 * it is about. */
export const restingOn = (
  { plan }: Reading,
  { record, asked, answers, isInPlan }: Question,
) =>
  // Another plan's IDs mean nothing here.
  !isInPlan
    ? []
    : [
        ...new Set([
          ...dependents(plan, record.id),
          ...recordsAbout(turnsOf(asked, answers)).filter(
            (id) => plan.records.progressFacts(id) !== undefined,
          ),
        ]),
      ];
export const dependents = ({ records }: PlanReading, id: string) =>
  records
    .connectionsInto(id)
    .filter(({ kind }) => kind === "depends-on")
    .map(({ from }) => bare(from));

/** Which records a question holds up. The open version knows who waits for
 * whom; a record outside it waits if it depends on the question itself. */
export function heldUpBy({ store, plan, code, judge }: Reading) {
  if (!store || !code) return () => [];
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

/** Whoever looks. */
export interface You {
  is: Who["is"];
  name?: string;
}
/** Whether it waits for whoever looks. Nobody is to answer what they ask
 * themselves. */
export const isYours = (
  waitsFor: string,
  speaker: Who | undefined,
  { is, name }: You,
) =>
  isFor(waitsFor, { is, name }) &&
  !(name !== undefined && sameWho(speaker, { is, name }));

function onlyHere(
  now: Reading,
  { talk }: Question,
  limit: number,
): Pick<QuestionDetail, "onlyHere" | "onlyHereTotal" | "onlyHereIds"> {
  const drafts = draftsIn(draftRoots(now, talk.name), talk.name).reverse();
  if (!drafts.length) return {};
  return {
    onlyHere: drafts.slice(0, limit).map(({ id, by, at, words, ...one }) => {
      const worktree = linkedWorktree(one.root);
      return {
        id,
        by,
        at,
        words,
        onlyHere: true,
        ...(one.wasBeingShared ? { wasBeingShared: true as const } : {}),
        ...(worktree === undefined ? {} : { worktree }),
      };
    }),
    onlyHereTotal: drafts.length,
    ...(drafts.length > limit
      ? { onlyHereIds: drafts.map(({ id }) => id) }
      : {}),
  };
}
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
    /** With its drafts, as for the list. */
    withDrafts?: boolean;
    /** Told of the question that is read. */
    onShown?: (question: Question) => void;
  },
): Promise<QuestionDetail> {
  const id = bare(input.question),
    { you, offset = 0, talkOffset = 0, limit = 10 } = input;
  return reading(input, (now): QuestionDetail => {
    const question = findQuestion(now, id);
    input.onShown?.(question);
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
    const isYourTurn =
      !!you && waitsFor !== null && isYours(waitsFor, question.speaker, you);
    // Each of them, before the first are taken of it.
    const held =
      question.isInPlan && waitsFor !== null && !answer
        ? heldUpBy(now)(id)
        : [];
    const rests = restingOn(now, question);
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
      ...(isYourTurn ? { waitsForYou: true as const } : {}),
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
      ...(question.owner ? { askedIn: question.owner.from.name } : {}),
      ...(question.overruled ? { overruled: question.overruled } : {}),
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
      holdsUp: !question.isInPlan
        ? { total: answer ? 0 : question.owner!.copy.holdsUp, records: [] }
        : first(held),
      rests: {
        total: rests.length,
        records: first(rests).records.map((one) =>
          isYourTurn && held.includes(one.record)
            ? { ...one, waitsForYou: true as const }
            : one,
        ),
      },
      turns: numbered.slice(offset, offset + limit),
      turnsTotal: answers.length,
      nextOffset: offset + limit < answers.length ? offset + limit : null,
      talk: withPhotos(
        now.root,
        id,
        question.talk.name,
        talkPage(question.talk.places, question.talk.name, talkOffset, limit),
      ),
      ...(input.withDrafts ? onlyHere(now, question, limit) : {}),
      alsoAnsweredBy: settledBy
        .filter((one) => one !== answer?.decision)
        .slice(0, listed),
      revision: now.plan.revision,
    };
  });
}
