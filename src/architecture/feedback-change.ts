// SPDX-License-Identifier: MIT
/** Saying something as feedback, and writing under it. It goes into the design
 * folder, and with that into Git, without a change of the plan. Each message
 * is a file that nobody else writes. */
import { randomInt } from "node:crypto";
import { rmSync } from "node:fs";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  allFeedback,
  alphabet,
  findFeedback,
  foldersIn,
  isWhole,
  startFile,
  startsOf,
  type About,
  type Feedback,
  type Start,
} from "./feedback-read.js";
import { lineCount, projectText, wordsAt } from "./line-by-words.js";
import { bare } from "./plan-records-read.js";
import { PlanVersionError } from "./plan-versions.js";
import { sameTurn, sameWho, wordsSchema, type Who } from "./question.js";
import { isClosed, removeTaken } from "./question-copies.js";
import {
  addNext,
  bringTalk,
  inDesign,
  onThisMachine,
  talkFolder,
  timeAfter,
  writeTalkFile,
} from "./question-talk-files.js";
import type { Does } from "./question-talk.js";
import { reading, type Reading } from "./questions-read.js";

type Input = CodeLinkOptions & { by: Who; now?: Date };
const refuse = (why: string, items: string[] = []) =>
  new PlanVersionError("invalid-input", why, items);
function wordsIn(words: string | undefined, nothing: string) {
  const { data } = wordsSchema.safeParse(words);
  if (data !== undefined) return data;
  throw refuse(
    words?.trim()
      ? `That is too long: at most 4,000 characters. ${nothing}`
      : `Say something: words. ${nothing}`,
  );
}

/** What somebody names, with a line's words, which it is known by later. */
export type Place =
  | { of: "record"; id: string }
  | { of: "file"; path: string; line?: number | undefined };
function placesIn(now: Reading, places: readonly Place[]): About {
  const nothing = "Nothing was said.";
  const missing = (why: string, item: string) =>
    new PlanVersionError("item-not-found", `${why} ${nothing}`, [item]);
  return places.map((place) => {
    if (place.of === "record") {
      const id = bare(place.id);
      if (!now.plan.records.record(id))
        throw missing(`There is no record ${id}.`, id);
      return { of: "record", id };
    }
    const { path, line } = place,
      text = /^\/|\\|\0|(^|\/)\.\.(\/|$)/.test(path)
        ? undefined
        : projectText(now.root, path);
    if (text === undefined)
      throw missing(`${path} is not in this project.`, path);
    if (line === undefined) return { of: "file", path };
    if (line < 1 || line > lineCount(text))
      throw missing(`${path} has ${lineCount(text)} lines.`, path);
    const words = wordsAt(text, line);
    if (!words)
      throw refuse(
        `Line ${line} of ${path} is empty, and could not be found again. Name one with words. ${nothing}`,
      );
    return { of: "file", path, line, text: words };
  });
}

/** What is told after a change. */
export interface FeedbackChanged {
  question: string;
  kind: "feedback";
  title: string;
  waitsFor?: string;
  resolved?: Feedback["resolved"];
  /** It was said before: nothing was written. */
  already: boolean;
}
const changed = (one: Feedback, already: boolean): FeedbackChanged => ({
  question: one.id,
  kind: "feedback",
  title: one.title,
  ...(one.waitsFor === null ? {} : { waitsFor: one.waitsFor }),
  ...(one.resolved ? { resolved: one.resolved } : {}),
  already,
});
const again = (root: string, folder: string) =>
  allFeedback(root).find((one) => one.folder === folder)!;

/** Begins a feedback. The same from the same one, while it is open, is said
 * once. */
export const sayFeedback = (
  input: Input & { words: string; about?: readonly Place[] },
): Promise<FeedbackChanged> =>
  reading(input, (now) => {
    const { by } = input,
      words = wordsIn(input.words, "Nothing was said."),
      about = placesIn(now, input.about ?? []);
    const start: Start = {
      by,
      at: (input.now ?? new Date()).toISOString(),
      words,
      ...(about.length ? { about } : {}),
    };
    const before = allFeedback(now.root).find(
      (one) => one.waitsFor !== null && sameTurn(one.start, start),
    );
    if (before) return changed(before, true);
    const letters = Array.from(
      { length: 16 },
      () => alphabet[randomInt(alphabet.length)]!,
    );
    const folder = `f-${letters.join("")}`;
    writeTalkFile({ root: now.root, base: inDesign }, folder, startFile, start);
    return changed(again(now.root, folder), false);
  });

/** Writes under it: a remark, asking back, that it is resolved, or that it is
 * not. What an agent says is resolved waits for a person to agree. */
export const writeToFeedback = (
  input: Input & {
    feedback: string;
    words?: string | undefined;
    does?: Does | undefined;
  },
): Promise<FeedbackChanged> =>
  reading(input, (now) => {
    const { by, does } = input,
      nothing = "Nothing was written.",
      one = findFeedback(allFeedback(now.root), input.feedback);
    const words =
      input.words === undefined && (does === "resolves" || does === "opens")
        ? undefined
        : wordsIn(input.words, nothing);
    if (does === "opens" && !one.resolved)
      throw refuse(`${one.id} is not resolved. ${nothing}`, [one.id]);
    const last = one.said.at(-1);
    const already = !addNext(
      {
        root: now.root,
        // Else it is for a worktree that has its beginning to take.
        base: one.startedIn.includes(now.root) ? inDesign : onThisMachine,
      },
      one.folder,
      {
        by,
        at: timeAfter([one.start.at, last?.at], input.now),
        ...(words === undefined ? {} : { words }),
        ...(does ? { does } : {}),
      },
      last,
    );
    return changed(again(now.root, one.folder), already);
  });

/** Takes one's own feedback back, while nobody else has written under it: its
 * folder is removed. */
export const takeBackFeedback = (
  input: Input & { feedback: string },
): Promise<Pick<FeedbackChanged, "question" | "kind" | "title">> =>
  reading(input, (now) => {
    const one = findFeedback(allFeedback(now.root), input.feedback),
      { id, title, start, folder } = one;
    const no = (why: string) => refuse(`${why} Nothing was changed.`, [id]);
    if (!sameWho(start.by, input.by))
      throw no(`${start.by.name} said ${id}: only they can take it back.`);
    const other = one.said.find(({ by }) => !sameWho(by, input.by));
    if (other || !isWhole(one))
      throw no(
        `${other ? other.by.name : "Somebody"} has written under ${id} since. Resolve it instead.`,
      );
    if (!one.startedIn.includes(now.root))
      throw no(`${id} was said in another worktree. Take it back there.`);
    const path = talkFolder({ root: now.root, base: inDesign }, folder, false);
    if (path !== null) rmSync(path, { recursive: true });
    return { question: id, kind: "feedback", title };
  });

/** Brings into this design what other worktrees wrote under feedback that
 * began in it, and removes here what those that have its beginning took. Where
 * nothing can be written it is read all the same. */
export const takeFeedback = (input: CodeLinkOptions): Promise<void> =>
  reading(input, ({ root }) => {
    for (const [folder, places] of foldersIn(root)) {
      const waiting = places.filter(({ base }) => base === onThisMachine);
      if (!waiting.length) continue;
      const startedIn = startsOf(folder, places).map((one) => one.root);
      try {
        if (startedIn.includes(root)) bringTalk(root, waiting, folder);
        if (waiting.some((place) => place.root === root))
          for (const taker of startedIn)
            removeTaken(root, folder, { root: taker, answers: [] });
      } catch (error) {
        if (!isClosed(error)) throw error;
      }
    }
  });
