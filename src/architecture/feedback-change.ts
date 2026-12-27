// SPDX-License-Identifier: MIT
/** Saying something as feedback, and writing under it. It goes into the design
 * folder, and with that into Git, without a change of the plan. Each message
 * is a file that nobody else writes. */
import { randomInt } from "node:crypto";
import { rmSync } from "node:fs";
import type { z } from "zod";
import type { CodeLinkOptions } from "./code-links-types.js";
import { LaterDesign } from "./design-format.js";
import {
  allFeedback,
  feedbackNamed,
  foldersIn,
  whyItStays,
  startFile,
  startsOf,
  type About,
  type Feedback,
  type Start,
} from "./feedback-read.js";
import { lineCount, projectText, wordsAt } from "./line-by-words.js";
import { projectRoot } from "./code-links-store.js";
import {
  bringPhotos,
  inOthers,
  notesOf,
  photosNow,
  withPhotosKept,
  type Left,
  type NewPhoto,
  type PhotoNow,
} from "./photo-files.js";
import { bare } from "./plan-records-read.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  sameTurn,
  wordsSchema,
  type placeSchema,
  type Who,
} from "./question.js";
import { here, isClosed, removeTaken } from "./question-copies.js";
import {
  addNext,
  alphabet,
  bringTalk,
  inDesign,
  isFeedback,
  onThisMachine,
  talkFolder,
  talkNames,
  timeAfter,
  toChange,
  writeTalkFile,
} from "./question-talk-files.js";
import type { Does, Message } from "./question-talk.js";
import { reading } from "./questions-read.js";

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

/** What somebody names. As text, `R1`, `src/a.ts` or `src/a.ts:4`: how it
 * looks does not say what it is, but the plan does. */
export type Place = string | z.infer<typeof placeSchema>;
const mostPlaces = 50;
const nothing = "Nothing was said.";
function placeIn(
  root: string,
  hasRecord: (id: string) => boolean,
  place: Exclude<Place, string>,
  /** As somebody typed it, where that says less than `of`. */
  typed?: string,
): About[number] {
  // Another code for a file: what is told to do about a record does not help.
  const missing = (why: string) =>
    new PlanVersionError(
      place.of === "record" ? "item-not-found" : "invalid-input",
      `${why} ${nothing}`,
      [typed ?? (place.of === "record" ? place.id : place.path)],
    );
  if (place.of === "record") {
    const id = bare(place.id);
    if (!hasRecord(id)) throw missing(`There is no record ${id}.`);
    return { of: "record", id };
  }
  const { path, line } = place,
    text = /^\/|\\|\0|(^|\/)\.\.(\/|$)/.test(path)
      ? undefined
      : projectText(root, path);
  if (text === undefined)
    throw missing(
      typed === undefined
        ? `${path} is not in this project.`
        : `${typed} is no record of the plan and no file of this project.`,
    );
  if (line === undefined) return { of: "file", path };
  if (line < 1 || line > lineCount(text))
    throw missing(`${path} has ${lineCount(text)} lines.`);
  // It is known by its words when it has moved.
  const words = wordsAt(text, line);
  if (!words)
    throw refuse(
      `Line ${line} of ${path} is empty, and could not be found again. Name one with words. ${nothing}`,
    );
  return { of: "file", path, line, text: words };
}
/** What a word names: a record, if the plan has one of that name, or it says
 * so (`plan:R1`); else a file, with a line perhaps. */
function placeNamed(
  hasRecord: (id: string) => boolean,
  text: string,
): Exclude<Place, string> {
  if (text.startsWith("plan:") || hasRecord(text))
    return { of: "record", id: text };
  const [, path = text, line] = /^(.+?):(\d{1,9})$/.exec(text) ?? [];
  return {
    of: "file",
    path: path.replace(/^\.\//, ""),
    ...(line === undefined ? {} : { line: Number(line) }),
  };
}
/** What is said and what it is about, checked against the plan and the files;
 * refused, nothing is written. Where there is no plan yet, it is to be called
 * before one is set up. */
export function wordsAndPlaces(
  root: string,
  hasRecord: (id: string) => boolean,
  input: { words: string; about?: readonly Place[] },
): Pick<Start, "words" | "about"> {
  const words = wordsIn(input.words, nothing),
    { about: places = [] } = input;
  if (places.length > mostPlaces)
    throw refuse(`It can be about ${mostPlaces} places at most. ${nothing}`);
  const about = places.map((place) =>
    typeof place === "string"
      ? placeIn(root, hasRecord, placeNamed(hasRecord, place), place)
      : placeIn(root, hasRecord, place),
  );
  return { words, ...(about.length ? { about } : {}) };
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
  /** Those that came with it, and where they are. */
  photos?: PhotoNow[];
}
const changed = (one: Feedback, already: boolean): FeedbackChanged => ({
  question: one.id,
  kind: "feedback",
  title: one.title,
  ...(one.waitsFor === null ? {} : { waitsFor: one.waitsFor }),
  ...(one.resolved ? { resolved: one.resolved } : {}),
  already,
});
const changedWith = (
  root: string,
  one: Feedback,
  already: boolean,
  said: Pick<Message, "by" | "photos">,
): FeedbackChanged => ({
  ...changed(one, already),
  ...(said.photos ? { photos: photosNow(root, one.id, one.folder, said) } : {}),
});
const again = (root: string, folder: string) =>
  allFeedback(root).find((one) => one.folder === folder)!;

/** Begins a feedback. The same from the same one, while it is open, is said
 * once. */
export const sayFeedback = (
  input: Input & {
    words: string;
    about?: readonly Place[];
    photos?: readonly NewPhoto[];
  },
): Promise<FeedbackChanged> =>
  reading(input, (now) => {
    const { photos = [] } = input;
    const start: Start = {
      by: input.by,
      at: (input.now ?? new Date()).toISOString(),
      ...wordsAndPlaces(now.root, (id) => !!now.plan.records.record(id), input),
      ...notesOf(photos),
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
    withPhotosKept(now.root, folder, photos, () =>
      writeTalkFile(
        { root: now.root, base: inDesign },
        folder,
        startFile,
        start,
      ),
    );
    return changedWith(now.root, again(now.root, folder), false, start);
  });

/** Writes under it: a remark, asking back, that it is resolved, or that it is
 * not. What an agent says is resolved waits for a person to agree. */
export const writeToFeedback = (
  input: Input & {
    question: string;
    words?: string | undefined;
    does?: Does | undefined;
    /** The record that came of it. */
    became?: string | undefined;
    photos?: readonly NewPhoto[];
  },
): Promise<FeedbackChanged> =>
  reading(input, (now) => {
    const { by, does, photos = [] } = input,
      nothing = "Nothing was written.",
      one = feedbackNamed(now.root, input.question);
    const became = input.became === undefined ? undefined : bare(input.became);
    if (became !== undefined && !now.plan.records.record(became))
      throw new PlanVersionError(
        "item-not-found",
        `There is no record ${became}. ${nothing}`,
        [became],
      );
    const words =
      input.words === undefined &&
      (does === "resolves" ||
        does === "opens" ||
        became !== undefined ||
        photos.length > 0)
        ? undefined
        : wordsIn(input.words, nothing);
    if (does === "opens" && !one.resolved)
      throw refuse(`${one.id} is not resolved. ${nothing}`, [one.id]);
    const last = one.said.at(-1);
    const already = !withPhotosKept(now.root, one.folder, photos, () =>
      addNext(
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
          ...(became === undefined ? {} : { became }),
          ...notesOf(photos),
        },
        last,
      ),
    );
    return changedWith(now.root, again(now.root, one.folder), already, {
      by,
      ...notesOf(photos),
    });
  });

/** Takes one's own feedback back, while nobody else has written under it: it is
 * removed from the design here, and what lies outside of a design from all
 * worktrees. */
export const takeBackFeedback = (
  input: Input & { question: string },
): Promise<
  Pick<FeedbackChanged, "question" | "kind" | "title"> & { left?: Left[] }
> =>
  reading(input, (now) => {
    const one = feedbackNamed(now.root, input.question),
      why = whyItStays(now, one, input.by);
    if (why !== undefined)
      throw refuse(`${why} Nothing was changed.`, [one.id]);
    const remove = (root: string, base: string) => {
      const place = { root, base },
        path = talkFolder(place, one.folder, false);
      if (path === null) return;
      toChange(place);
      rmSync(path, { recursive: true });
    };
    remove(now.root, inDesign);
    remove(now.root, onThisMachine);
    const left = inOthers(now.root, (other) => {
      remove(other, onThisMachine);
      return one.startedIn.includes(other)
        ? "it is in the design there"
        : undefined;
    });
    return {
      question: one.id,
      kind: "feedback",
      title: one.title,
      ...(left.length ? { left } : {}),
    };
  });

/** Brings into this design what other worktrees wrote under feedback that
 * began in it, and removes here what those that have its beginning took. Where
 * nothing can be written it is read all the same. A project without feedback
 * looks at no other worktree. */
export async function takeFeedback(input: { root?: string | undefined }) {
  const root = await projectRoot(input.root),
    own = [{ root, base: inDesign }, here(root)];
  if (!own.some((place) => talkNames(place).some(isFeedback))) return;
  for (const [folder, places] of foldersIn(root)) {
    const waiting = places.filter(({ base }) => base === onThisMachine);
    if (!waiting.length) continue;
    const startedIn = startsOf(folder, places).map((one) => one.root),
      isHere = startedIn.includes(root);
    // One that has its beginning keeps what it has: photos would go to and fro
    // between two of them, and be gone with the one that is removed.
    const visitors = waiting.filter((place) => !startedIn.includes(place.root));
    try {
      if (isHere) {
        bringTalk(root, waiting, folder);
        bringPhotos(root, visitors, folder);
      }
      if (waiting.some((place) => place.root === root))
        for (const taker of isHere ? [root] : startedIn)
          removeTaken(root, folder, { root: taker, answers: [] });
    } catch (error) {
      if (!isClosed(error) && !(error instanceof LaterDesign)) throw error;
    }
  }
}
