// SPDX-License-Identifier: MIT
/** Feedback: something said of the project, or of a place in it, that is open
 * until somebody resolves it. It decides nothing and changes no plan. It is a
 * folder beside the questions' talk, `talk/f-…/`: `start.json` first, and a
 * file for each message. Whose turn it is follows the questions' own rule
 * (`afterTalk`). Saying something is feedback-change.ts. */
import { z } from "zod";
import { otherCheckouts } from "../shared/git-folders.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { isCut, linesAround, linesWith, projectText } from "./line-by-words.js";
import { bare } from "./plan-records-read.js";
import { PlanVersionError } from "./plan-versions.js";
import { answerSchema, type Who } from "./question.js";
import { here } from "./question-copies.js";
import {
  inDesign,
  readTalkFile,
  talkFiles,
  talkFolder,
  talkNames,
  talkPage,
  talkSince,
  type TalkPage,
  type TalkPlace,
} from "./question-talk-files.js";
import {
  afterTalk,
  messageSchema,
  type Message,
  type TalkStands,
} from "./question-talk.js";
import { isYours, reading, type Reading, type You } from "./questions-read.js";

export const startFile = "start.json";
/** Without letters and digits that look alike. */
export const alphabet = "23456789abcdefghjkmnpqrstvwxyz";
const folderName = new RegExp(`^f-[${alphabet}]{16}$`);
export const isFeedback = (folder: string) => folderName.test(folder);

const startSchema = messageSchema.extend({
  words: z.string().min(1).max(4000),
  about: answerSchema.shape.about,
});
export type Start = z.infer<typeof startSchema>;
export type About = NonNullable<Start["about"]>;

export interface Feedback {
  /** What it is called: `F-` and the beginning of its folder's name. */
  id: string;
  folder: string;
  /** Where something of it is, in this checkout or in others. */
  places: TalkPlace[];
  /** The checkouts whose design has its beginning. */
  startedIn: string[];
  start: Start;
  title: string;
  /** For whom it waits; null once a person has resolved it. */
  waitsFor: string | null;
  speaker?: Who;
  resolved?: TalkStands["resolved"];
  /** What was said under it, the oldest first. */
  said: Message[];
}

/** For each, its first four letters, or as many more as tell it apart. */
function shortNames(folders: Iterable<string>): Map<string, string> {
  const sorted = [...folders].sort();
  const shared = (a: string, b = "") => {
    let count = 0;
    while (count < a.length && a[count] === b[count]) count++;
    return count;
  };
  return new Map(
    sorted.map((one, index) => {
      const least = "f-".length + 4,
        apart =
          Math.max(
            shared(one, sorted[index - 1]),
            shared(one, sorted[index + 1]),
          ) + 1;
      return [one, one.slice(0, Math.max(least, apart)).toUpperCase()];
    }),
  );
}

/** Where every feedback is, by its folder's name. A checkout that cannot be
 * read has none. */
export function foldersIn(root: string): Map<string, TalkPlace[]> {
  const found = new Map<string, TalkPlace[]>();
  const roots = [root, ...otherCheckouts(root).others.map((one) => one.root)];
  for (const one of roots)
    for (const place of [{ root: one, base: inDesign }, here(one)])
      try {
        for (const name of talkNames(place))
          if (isFeedback(name))
            found.set(name, [...(found.get(name) ?? []), place]);
      } catch (error) {
        if (one === root) throw error;
      }
  return found;
}
const startIn = (place: TalkPlace, folder: string): Start | undefined => {
  const path = talkFolder(place, folder, false);
  return path === null
    ? undefined
    : startSchema.safeParse(readTalkFile(path, startFile)).data;
};

/** The checkouts whose design has its beginning, each with that. */
export const startsOf = (folder: string, places: readonly TalkPlace[]) =>
  places.flatMap((place) => {
    const start = place.base === inDesign && startIn(place, folder);
    return start ? [{ root: place.root, start }] : [];
  });

/** Every feedback of the project, also from other worktrees. */
export function allFeedback(
  root: string,
  /** Told of a folder in a design whose beginning cannot be read. */
  onUnreadable: (id: string, folder: string) => void = () => {},
): Feedback[] {
  const folders = foldersIn(root),
    names = shortNames(folders.keys());
  return [...folders].flatMap(([folder, places]) => {
    const starts = startsOf(folder, places),
      start = starts[0]?.start;
    if (!start) {
      if (places.some(({ base }) => base === inDesign))
        onUnreadable(names.get(folder)!, folder);
      return [];
    }
    const said = talkSince(places, folder, "");
    // An agent's beginning is for a person, as when it asks back.
    const first: Message =
      start.by.is === "agent" ? { ...start, does: "asks-back" } : start;
    const { waitsFor, speaker, resolved } = afterTalk(
      { for: "person" },
      [],
      undefined,
      "agent",
      [first, ...said],
    );
    return [
      {
        id: names.get(folder)!,
        folder,
        places,
        startedIn: starts.map((one) => one.root),
        start,
        title: start.words.trim().split("\n")[0]!.slice(0, 240),
        waitsFor: resolved && !resolved.isClaim ? null : waitsFor,
        ...(speaker ? { speaker } : {}),
        ...(resolved ? { resolved } : {}),
        said,
      },
    ];
  });
}

/** The one that is meant: by four letters or more, however they are written.
 * One that cannot be read is named as well: it can be the one. */
export function feedbackNamed(root: string, given: string): Feedback {
  const damaged: { id: string; folder: string; title: string }[] = [];
  const all = allFeedback(root, (id, folder) =>
    damaged.push({ id, folder, title: "(its start.json cannot be read)" }),
  );
  const letters = given.trim().toLowerCase().replace(/^f-/, ""),
    called = `F-${letters.toUpperCase()}`;
  const isMeant = ({ folder }: { folder: string }) =>
    letters.length >= 4 && folder.startsWith(`f-${letters}`);
  const fits = all.filter(isMeant),
    both = [...fits, ...damaged.filter(isMeant)];
  if (fits.length === 1 && both.length === 1) return fits[0]!;
  const named = (some: readonly { id: string; title: string }[]) =>
    some.map(({ id, title }) => `${id} ${title}`).join("; ");
  const refuse = (why: string) =>
    new PlanVersionError("item-not-found", why, [called]);
  if (both.length)
    throw refuse(
      both.length === 1
        ? `${called} cannot be read: ${inDesign}/${both[0]!.folder}/${startFile}.`
        : `${called} fits ${both.length}: ${named(both)}.`,
    );
  const close = all.filter(
    ({ folder }) =>
      [...letters].filter((letter, index) => folder[index + 2] !== letter)
        .length === 1,
  );
  throw refuse(
    `There is no feedback ${called}.${close.length ? ` Close to it: ${named(close.slice(0, 5))}.` : ""}`,
  );
}

/** What it is about, as that is now. */
export type AboutNow =
  | { of: "record"; id: string; title?: string }
  | {
      of: "file";
      path: string;
      isGone?: true;
      wasLine?: number;
      text?: string;
      /** Where the line is, if one line alone has its words. */
      line?: number;
      /** The words are the beginning of a long line: what begins so now need
       * not be that line. */
      isCut?: true;
      /** The lines that have them, if they are several or none, or begin so. */
      nowAt?: number[];
      lines?: { line: number; text: string }[];
    }
  /** A later release knows what that is. */
  | { of: string; isUnknown: true };
function aboutNow(now: Reading, about: About = []): AboutNow[] {
  return about.map((one): AboutNow => {
    if (one.of === "record" && typeof one.id === "string") {
      const record = now.plan.records.record(bare(one.id));
      return {
        of: "record",
        id: one.id,
        ...(record ? { title: record.title } : {}),
      };
    }
    if (one.of !== "file" || typeof one.path !== "string")
      return { of: one.of, isUnknown: true };
    const { path } = one,
      text = projectText(now.root, path),
      file = {
        of: "file" as const,
        path,
        ...(text === undefined ? { isGone: true as const } : {}),
      };
    if (typeof one.line !== "number" || typeof one.text !== "string")
      return file;
    const nowAt = text === undefined ? [] : linesWith(text, one.text),
      [line] = nowAt;
    return {
      ...file,
      wasLine: one.line,
      text: one.text,
      ...(isCut(one.text) ? { isCut: true as const } : {}),
      ...(nowAt.length === 1 && !isCut(one.text)
        ? { line: line!, lines: linesAround(text!, line!) }
        : { nowAt }),
    };
  });
}

/** Whom it waits for, and whether that is whoever looks. */
const turnOf = ({ waitsFor, speaker, resolved }: Feedback, you?: You) => ({
  ...(waitsFor === null ? {} : { waitsFor }),
  ...(you && waitsFor !== null && isYours(waitsFor, speaker, you)
    ? { waitsForYou: true as const }
    : {}),
  ...(resolved ? { resolved } : {}),
});
/** What a feedback is called where questions are named beside it. */
interface Named {
  question: string;
  kind: "feedback";
  title: string;
}
type Turn = ReturnType<typeof turnOf>;
export interface FeedbackRow extends Named, Turn {
  by: Who;
  at: string;
  /** What was said last, unless that is its beginning. */
  last?: Message;
  about: AboutNow[];
}
export interface FeedbackList {
  waitsForYou: number;
  waitsForOthers: number;
  resolved: number;
  /** Folders whose beginning cannot be read: one Git left conflicted, say. */
  unreadable: string[];
  items: FeedbackRow[];
  nextOffset: number | null;
}
/** The open ones, first what waits for whoever looks, each the latest first;
 * or those that are resolved. */
export const listFeedback = (
  input: CodeLinkOptions & {
    you: You;
    isResolved?: boolean;
    offset?: number;
    limit?: number;
  },
): Promise<FeedbackList> =>
  reading(input, (now) => {
    const { you, isResolved = false, offset = 0, limit = 20 } = input;
    const unreadable: string[] = [];
    const all = allFeedback(
      now.root,
      (_, folder) => void unreadable.push(folder),
    );
    const rows = all.map((one) => {
      const last = one.said.at(-1);
      return { one, last, at: (last ?? one.start).at, turn: turnOf(one, you) };
    });
    rows.sort((a, b) => (a.at > b.at ? -1 : 1));
    const open = rows.filter(({ one }) => one.waitsFor !== null),
      yours = open.filter(({ turn }) => turn.waitsForYou),
      others = open.filter(({ turn }) => !turn.waitsForYou),
      resolved = rows.filter(({ one }) => one.waitsFor === null);
    const shown = isResolved ? resolved : [...yours, ...others],
      end = offset + limit;
    return {
      waitsForYou: yours.length,
      waitsForOthers: others.length,
      resolved: resolved.length,
      unreadable,
      items: shown.slice(offset, end).map(({ one, last, turn }) => ({
        question: one.id,
        kind: "feedback",
        title: one.title,
        ...turn,
        by: one.start.by,
        at: one.start.at,
        ...(last ? { last } : {}),
        about: aboutNow(now, one.start.about),
      })),
      nextOffset: end < shown.length ? end : null,
    };
  });

export interface FeedbackDetail extends Named, Turn {
  by: Who;
  at: string;
  words: string;
  about: AboutNow[];
  talk: TalkPage;
}
export const readFeedback = (
  input: CodeLinkOptions & {
    feedback: string;
    you?: You;
    offset?: number;
    limit?: number;
  },
): Promise<FeedbackDetail> =>
  reading(input, (now) => {
    const { you, offset = 0, limit = 10 } = input;
    const one = feedbackNamed(now.root, input.feedback),
      { by, at, words, about } = one.start;
    return {
      question: one.id,
      kind: "feedback",
      title: one.title,
      ...turnOf(one, you),
      by,
      at,
      words,
      about: aboutNow(now, about),
      talk: talkPage(one.places, one.folder, offset, limit),
    };
  });
/** Whether each message under it can be read. */
export const isWhole = ({ places, folder, said }: Feedback) =>
  talkFiles(places, folder).size === said.length;
