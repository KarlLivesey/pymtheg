// SPDX-License-Identifier: MIT
/** What waits for whom: the plan's questions and the feedback in one list, by
 * one order. What each is, is questions-read.ts and feedback-read.ts. */
import { hash } from "../shared/identity.js";
import { linkedWorktree } from "../shared/linked-worktree.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  allFeedback,
  feedbackRow,
  filesNow,
  type Feedback,
  type FeedbackRow,
} from "./feedback-read.js";
import { photoPlaces, placesWith } from "./photo-files.js";
import { draftsIn } from "./question-drafts.js";
import { recordsOf } from "./said-about.js";
import { isFeedback } from "./question-talk-files.js";
import type { TalkStands } from "./question-talk.js";
import {
  lastAnswer,
  meaningOf,
  recordsAbout,
  sameWho,
  turnsOf,
  type Who,
} from "./question.js";
import {
  draftRoots,
  findQuestion,
  heldUpBy,
  isYours,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  resting,
  restingOn,
  type Question,
  type Reading,
  type Stands,
  type You,
} from "./questions-read.js";

/** Whom a question can be for, beside a name. */
const kindsOfWho = new Set(["person", "agent", "anyone"]);
const namesShown = 50;

export interface QuestionRow {
  kind: "question";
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
  /** The other worktree it was asked in, whose plan it belongs to. */
  askedIn?: string;
  askedBy?: string;
  /** How it could be, in one line: the choice that whoever offered them
   * would take, or what somebody suggested since. */
  pick?: { title: string; by: string };
  answer?: string;
  answeredBy?: string;
  /** Whose words the answer is in, where somebody only agreed. */
  agreedWith?: string;
  /** What was decided before, where that was something else. */
  before?: { title: string; by: string };
  /** What rests on the answer, counted by how far it is. */
  became?: Record<string, number>;
  /** The same by kind too: what a state is called depends on that. */
  cameOf?: { kind: string; state: string; count: number }[];
  /** Somebody of the other side wrote the last draft of it, only here. */
  draftForYou?: true;
}
/** One that waits, as it is told apart from what it was before. */
export interface Waiting {
  question: string;
  /** Something said of the project, and no question. */
  isFeedback?: true;
  /** The records it is about, by their IDs in the plan. */
  records?: string[];
  /** Another text whenever somebody has said something, and the same when Git
   * brings it here under another ID. */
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
  /** Feedback that a person has resolved. */
  resolved: number;
  /** Who has asked, answered or been asked, by name, where that was asked
   * for. */
  names?: string[];
  /** With them: another whenever there are other threads of feedback, or one
   * of them goes on. */
  saidMark?: string;
  /** All that wait for you, where that was asked for. */
  yours?: Waiting[];
  items: (QuestionRow | FeedbackRow)[];
  offset: number;
  nextOffset: number | null;
  /** Folders of feedback whose beginning cannot be read: one Git left
   * conflicted, say. */
  unreadable?: string[];
  /** Other worktrees that are there and cannot be read. */
  unread?: readonly string[];
  /** Drafts that are only in a linked worktree, and go with it. */
  draftsOnlyIn?: { worktree: string; drafts: number }[];
  /** And photos that are in no other worktree and in no design. */
  photosOnlyIn?: { worktree: string; photos: number }[];
}
/** How many drafts and photos are in linked worktrees alone, which take them
 * along when they are removed: Git says nothing of it then. */
function goingWith(now: Reading, only?: "questions" | "feedback") {
  const going = new Map<string, { drafts: number; photos: number }>();
  const add = (root: string, kind: "drafts" | "photos", count: number) => {
    const own = going.get(root) ?? { drafts: 0, photos: 0 };
    own[kind] += count;
    going.set(root, own);
  };
  let places: ReturnType<typeof photoPlaces> | undefined;
  for (const [folder, { drafts, photos }] of now.checkouts().all) {
    if (only && (only === "feedback") !== isFeedback(folder)) continue;
    for (const { root, count } of drafts) add(root, "drafts", count);
    for (const { root, file } of photos)
      if (
        placesWith((places ??= photoPlaces(now.root)), folder, file).length ===
        1
      )
        add(root, "photos", 1);
  }
  return [...going].flatMap(([root, own]) => {
    const worktree = linkedWorktree(root);
    return worktree === undefined ? [] : [{ worktree, ...own }];
  });
}

function onlyIn(going: ReturnType<typeof goingWith>) {
  const drafts = going.filter((one) => one.drafts),
    photos = going.filter((one) => one.photos);
  return {
    ...(drafts.length
      ? {
          draftsOnlyIn: drafts.map(({ worktree, drafts }) => ({
            worktree,
            drafts,
          })),
        }
      : {}),
    ...(photos.length
      ? {
          photosOnlyIn: photos.map(({ worktree, photos }) => ({
            worktree,
            photos,
          })),
        }
      : {}),
  };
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
  const became: Record<string, number> = {},
    cameOf: NonNullable<QuestionRow["cameOf"]> = [];
  if (answer)
    for (const { kind, state } of resting(now, restingOn(now, question))) {
      became[state] = (became[state] ?? 0) + 1;
      const same = cameOf.find(
        (one) => one.kind === kind && one.state === state,
      );
      if (same) same.count++;
      else cameOf.push({ kind, state, count: 1 });
    }
  return {
    kind: "question",
    question: record.id,
    title: record.title,
    stands,
    ...(waitsFor === null ? {} : { waitsFor }),
    ...(question.resolved ? { resolved: question.resolved } : {}),
    ...(isYours ? { waitsForYou: true as const } : {}),
    holdsUp,
    ...(question.owner ? { askedIn: question.owner.from.name } : {}),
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
          ...(said.before && said.before.title !== answer.title
            ? {
                before: {
                  title: said.before.title,
                  by: turns[said.before.turn]!.by?.name ?? "",
                },
              }
            : {}),
          became,
          cameOf,
        }
      : {}),
  };
}

/** Every question and every feedback as `you` see it: what waits for you, then
 * what waits for others, each by how much work it holds up and then by age;
 * then what is answered, what is resolved, and what was set aside, each the
 * latest first. */
export async function listQuestions(
  input: CodeLinkOptions & {
    you: You;
    /** Only one of them; both by default. */
    only?: "questions" | "feedback";
    offset?: number;
    limit?: number;
    withYours?: boolean;
    withNames?: boolean;
    /** Says too where there are drafts. They are for this machine alone: only
     * for whoever is here. */
    withDrafts?: boolean;
    /** Told of each question that is on the page. */
    onShown?: (question: Question) => void;
  },
): Promise<QuestionList> {
  const { you, offset = 0, limit = 20 } = input;
  const counts = {
    yours: 0,
    others: 0,
    answered: 0,
    resolved: 0,
    "set-aside": 0,
  };
  const names = new Set<string>();
  type Group = keyof typeof counts;
  const order = Object.keys(counts) as Group[],
    isOver = (group: Group) => group !== "yours" && group !== "others";
  const page = await reading(input, (now) => {
    const places: {
      id: string;
      /** Kept for one of another checkout, which no record here has. */
      question?: Question;
      feedback?: Feedback;
      group: Group;
      holdsUp: number;
      at: string;
    }[] = [];
    const yours: Waiting[] = [];
    const wait = (
      question: string,
      said: string,
      by: Who | undefined,
      records: string[],
      isSaid = false,
    ) =>
      yours.push({
        question,
        ...(isSaid ? { isFeedback: true as const } : {}),
        ...(records.length ? { records } : {}),
        said,
        ...(you.name !== undefined &&
        sameWho(by, { is: you.is, name: you.name })
          ? { byYou: true as const }
          : {}),
      });
    // Who waits for whom is read only if a question is open.
    let heldUp: ReturnType<typeof heldUpBy> | undefined;
    const add = (question: Question) => {
      const {
        stands,
        waitsFor,
        asked,
        answers,
        speaker,
        answer,
        isInPlan,
        last,
      } = question;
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
        wait(
          question.record.id,
          `${question.talk.name} ${answers.length} ${last.at ?? ""}`,
          last.by,
          recordsAbout(turnsOf(asked, answers)),
        );
      for (const name of [
        asked.by?.name,
        asked.for,
        ...answers.map((a) => a.by.name),
      ])
        if (name && !kindsOfWho.has(name)) names.add(name);
      places.push({
        id: question.record.id,
        ...(isInPlan ? {} : { question }),
        group,
        holdsUp:
          waitsFor === null || answer
            ? 0
            : !isInPlan
              ? question.owner!.copy.holdsUp
              : (heldUp ??= heldUpBy(now))(question.record.id).length,
        at: (stands === "answered" ? lastAnswer(answers)?.at : asked.at) ?? "",
      });
    };
    if (input.only !== "feedback") {
      for (const record of now.plan.records.ofKinds(questions))
        add(questionFrom(now, record));
      for (const question of questionsElsewhere(now)) add(question);
    }
    const unreadable: string[] = [];
    const threads: string[] = [];
    if (input.only !== "questions")
      for (const one of allFeedback(now.root, (_, folder) =>
        unreadable.push(folder),
      )) {
        const { id, start, said, waitsFor, speaker, last } = one;
        const stands = `${one.folder} ${said.length} ${last.at}`;
        threads.push(stands);
        const group =
          waitsFor === null
            ? "resolved"
            : isYours(waitsFor, speaker, you)
              ? "yours"
              : "others";
        counts[group]++;
        if (group === "yours")
          wait(id, stands, last.by, recordsOf(now, one), true);
        for (const { by } of [start, ...said]) names.add(by.name);
        const { at } = waitsFor === null ? last : start;
        places.push({ id, feedback: one, group, holdsUp: 0, at });
      }
    places.sort((a, b) => {
      const byTime = a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
      return (
        order.indexOf(a.group) - order.indexOf(b.group) ||
        b.holdsUp - a.holdsUp ||
        (isOver(a.group) ? -byTime : byTime)
      );
    });
    const shown = places.slice(offset, offset + limit),
      fileAt = filesNow(
        now,
        shown.flatMap(({ feedback }) => feedback ?? []),
      );
    return {
      revision: now.plan.revision,
      yours,
      items: shown.map(({ id, question, feedback, holdsUp, group }) => {
        if (feedback) return feedbackRow(now, feedback, you, fileAt);
        const one = question ?? findQuestion(now, id);
        input.onShown?.(one);
        const row = rowOf(now, one, holdsUp, group === "yours");
        return input.withDrafts && isDraftFor(now, one, you)
          ? { ...row, draftForYou: true as const }
          : row;
      }),
      unreadable,
      // The checkouts can be read in any order.
      saidMark: hash(threads.sort().join("\n")),
      unread: now.checkouts().unread,
      goingWith: input.withDrafts ? goingWith(now, input.only) : [],
      nextOffset: offset + limit < places.length ? offset + limit : null,
    };
  });
  return {
    revision: page.revision,
    waitsForYou: counts.yours,
    waitsForOthers: counts.others,
    answered: counts.answered,
    resolved: counts.resolved,
    setAside: counts["set-aside"],
    ...(input.withNames
      ? { names: [...names].sort().slice(0, namesShown) }
      : {}),
    ...(input.withYours ? { yours: page.yours, saidMark: page.saidMark } : {}),
    items: page.items,
    offset,
    nextOffset: page.nextOffset,
    ...(page.unreadable.length ? { unreadable: page.unreadable } : {}),
    ...(page.unread.length ? { unread: page.unread } : {}),
    ...onlyIn(page.goingWith),
  };
}

/** Whether the last draft waits for a reply of this side. */
function isDraftFor(now: Reading, { talk }: Question, { is }: You): boolean {
  const last = draftsIn(draftRoots(now, talk.name), talk.name).findLast(
    (one) => !one.wasBeingShared,
  );
  return !!last && last.by.is !== is;
}
