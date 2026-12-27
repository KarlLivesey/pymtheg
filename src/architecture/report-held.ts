// SPDX-License-Identifier: MIT
/** What the plan, the code and the talk say of a thing that a report names:
 * each is asked on its own, whatever the line says of it. A record stands as
 * the plan judges it (plan-shown-state.ts); nothing is judged here again. */
import { feedbackNamed } from "./feedback-read.js";
import { lineCount, projectText } from "./line-by-words.js";
import { isBuiltKnown } from "./plan-code.js";
import { settledStatuses, statusSettled } from "./plan-progress.js";
import { bare } from "./plan-records-read.js";
import { shownStates, type ShownState } from "./plan-shown-state.js";
import { PlanVersionError } from "./plan-versions.js";
import { questionFields } from "./question.js";
import { feedbackName, talkName } from "./question-talk-files.js";
import {
  findQuestion,
  questionFrom,
  questions,
  questionsElsewhere,
  type Question,
  type Reading,
} from "./questions-read.js";
import type { PlanItem } from "./schema.js";

export type HeldState =
  | "built"
  /** Built, and its code is another than when it was linked. */
  | "code-changed"
  | "not-built"
  /** Planned again, and its linked code is as it was then. */
  | "same-code"
  /** It was built, and its code is gone. */
  | "code-gone"
  /** Its code is there, or was, and could not be checked. */
  | "not-checked"
  /** The code was never read. */
  | "not-known"
  /** What the plan calls it, where that says it: `accepted`, `dropped`. */
  | "status"
  | "answered"
  | "not-answered"
  | "resolved"
  /** An agent says so, and nobody has agreed. */
  | "claimed"
  | "open"
  /** A file. */
  | "there"
  /** The file is there, and has no such line. */
  | "no-line"
  /** Neither a record of this plan nor a file here. */
  | "absent";
export interface Held {
  state: HeldState;
  /** Of a record. */
  title?: string;
  status?: string;
  /** Who answered, resolved or claims it. */
  by?: string;
  /** Of a question: what its talk is called, the same in every worktree,
   * whatever its ID is there. */
  talk?: string;
  /** What it is called here, where that is not the name that was given. */
  called?: string;
}

/** Whether something can be called done that stands so. What is not known does
 * not speak against it. */
export const isDone = ({ state, status = "" }: Held): boolean =>
  state === "status"
    ? settledStatuses.has(status)
    : [
        "built",
        "code-changed",
        "not-known",
        "answered",
        "resolved",
        "claimed",
        "there",
      ].includes(state);

const orNotThere = <T>(find: () => T): T | undefined => {
  try {
    return find();
  } catch (error) {
    if (error instanceof PlanVersionError) return undefined;
    throw error;
  }
};

/** Another question can have the ID by which one was named: with its talk's
 * name it is found here, or in another worktree, or not at all. */
function questionOf(now: Reading, talk: string, name: string): Held {
  const own = [...now.plan.records.ofKinds(questions)].find(
      (record) => talkName(record.id, questionFields(record).asked) === talk,
    ),
    one = own
      ? questionFrom(now, own)
      : questionsElsewhere(now).find((other) => other.talk.name === talk);
  if (!one) return { state: "absent", talk };
  const { id } = one.record;
  return { ...questionHeld(one), ...(id === bare(name) ? {} : { called: id }) };
}
function questionHeld(one: Question): Held {
  const { stands, answer, record, talk } = one,
    { title } = record,
    of = { title, talk: talk.name };
  if (stands === "answered")
    return {
      state: "answered",
      ...of,
      ...(answer?.by ? { by: answer.by.name } : {}),
    };
  return stands === "waits"
    ? { state: "not-answered", ...of }
    : { state: "status", ...of, status: "set aside" };
}
function feedbackHeld(now: Reading, id: string): Held | undefined {
  const one = orNotThere(() => feedbackNamed(now.root, id));
  if (!one) return undefined;
  const { title, resolved } = one;
  return resolved
    ? {
        state: resolved.isClaim ? "claimed" : "resolved",
        title,
        by: resolved.by.name,
      }
    : { state: "open", title };
}
/** Each record as the plan judges it, read together. */
export function* recordsHeld(
  now: Reading,
  records: Iterable<PlanItem>,
): Generator<[PlanItem, Held]> {
  const { store, plan, code } = now;
  if (!store || !code)
    for (const record of records)
      yield [record, { state: "not-built", title: record.title }];
  else
    for (const [record, shown] of shownStates(
      store.db,
      plan,
      code,
      records,
      undefined,
      true,
    ))
      yield [record, shownHeld(now, record, shown, store, code)];
}
function shownHeld(
  { judge }: Reading,
  { id, title, kind }: PlanItem,
  shown: ShownState,
  store: NonNullable<Reading["store"]>,
  code: NonNullable<Reading["code"]>,
): Held {
  let { state, because } = shown;
  // How a finished version ended is its history. The code is asked as it is.
  if (because === "ended" && state === "built") {
    state = judge.progress(id);
    because = judge.because(id);
  }
  if (["dropped", "carried", "superseded", "disabled"].includes(state))
    return { state: "status", title, status: state };
  if (
    state !== "built" &&
    (settledStatuses.has(state) || statusSettled.has(kind))
  )
    return { state: "status", title, status: state };
  if (!isBuiltKnown(store.db, !!code.graph))
    return { state: "not-known", title };
  const links = code.linksOf(id);
  if (state === "built")
    return {
      state: links.some((link) => link.state === "changed")
        ? "code-changed"
        : "built",
      title,
    };
  if (state === "unverified")
    return {
      state: links.some((link) => link.state === "missing")
        ? "code-gone"
        : "not-checked",
      title,
    };
  return { state: because === "same-code" ? "same-code" : "not-built", title };
}
function fileHeld(now: Reading, given: string): Held {
  const [, path = given, line] = /^(.+?):(\d{1,9})$/.exec(given) ?? [],
    text = /^\/|\\|\0/.test(path)
      ? undefined
      : projectText(now.root, path.replace(/^\.\//, ""));
  if (text === undefined) return { state: "absent" };
  const isThere =
    line === undefined ||
    (Number(line) >= 1 &&
      Number(line) <= lineCount(text.replace(/\r?\n$/, "")));
  return { state: isThere ? "there" : "no-line" };
}

/** What stands behind a name: `R1`, `Q2`, `F-7K3M`, `src/a.ts`, `src/a.ts:40`.
 * With how it stood before (`was`) it is the same thing that is looked for. */
export function heldNow(now: Reading, given: string, was?: Held): Held {
  if (was?.talk !== undefined) return questionOf(now, was.talk, given);
  const id = bare(given),
    record = now.plan.records.record(id);
  if (record && record.kind !== "question") {
    const [[, held]] = [...recordsHeld(now, [record])] as [[PlanItem, Held]];
    return held;
  }
  if (!record && feedbackName.test(id)) {
    const feedback = feedbackHeld(now, id);
    if (feedback) return feedback;
  }
  const question = orNotThere(() => findQuestion(now, id));
  return question ? questionHeld(question) : fileHeld(now, given);
}
