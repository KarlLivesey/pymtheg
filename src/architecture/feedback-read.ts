// SPDX-License-Identifier: MIT
/** Feedback: something said of the project, or of a place in it, that is open
 * until somebody resolves it. It decides nothing and changes no plan. It is a
 * folder beside the questions' talk, `talk/f-…/`: `start.json` first, and a
 * file for each message. Whose turn it is follows the questions' own rule
 * (`afterTalk`). Saying something is feedback-change.ts. */
import { z } from "zod";
import { otherCheckouts } from "../shared/git-folders.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { isCut } from "../shared/line-words.js";
import { lookUp } from "./line-by-words.js";
import {
  photosInDesign,
  photosNow,
  withPhotos,
  type PhotoNow,
  type TalkShown,
} from "./photo-files.js";
import { PlanVersionError } from "./plan-versions.js";
import { answerSchema, sameWho, type Who } from "./question.js";
import { here } from "./question-copies.js";
import {
  inDesign,
  isFeedback,
  readTalkFile,
  talkFiles,
  talkFolder,
  talkNames,
  talkPage,
  talkSince,
  type TalkPlace,
} from "./question-talk-files.js";
import {
  afterTalk,
  messageSchema,
  type Message,
  type TalkStands,
} from "./question-talk.js";
import {
  isYours,
  reading,
  resting,
  type Reading,
  type You,
} from "./questions-read.js";

export const startFile = "start.json";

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
  /** The last of it, or its beginning. */
  last: Message;
}

/** For each, its first four letters, or as many more as tell it apart. */
export function shortNames(folders: Iterable<string>): Map<string, string> {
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

/** One feedback, called `id`; none where its beginning cannot be read. */
export function feedbackIn(
  folder: string,
  places: TalkPlace[],
  id: string,
): Feedback | undefined {
  const starts = startsOf(folder, places),
    start = starts[0]?.start;
  if (!start) return undefined;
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
  return {
    id,
    folder,
    places,
    startedIn: starts.map((one) => one.root),
    start,
    title: start.words.trim().split("\n")[0]!.slice(0, 240),
    waitsFor: resolved && !resolved.isClaim ? null : waitsFor,
    ...(speaker ? { speaker } : {}),
    ...(resolved ? { resolved } : {}),
    said,
    last: said.at(-1) ?? start,
  };
}

/** Every feedback of the project, also from other worktrees. */
export function allFeedback(
  root: string,
  /** Told of a folder in a design whose beginning cannot be read. */
  onUnreadable: (id: string, folder: string) => void = () => {},
): Feedback[] {
  const folders = foldersIn(root),
    names = shortNames(folders.keys());
  return [...folders].flatMap(([folder, places]) => {
    const id = names.get(folder)!,
      one = feedbackIn(folder, places, id);
    if (one) return [one];
    if (places.some(({ base }) => base === inDesign)) onUnreadable(id, folder);
    return [];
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
/** What is known of the files that some feedback is about: looked up for all
 * that is shown together. */
export type FilesNow = ReturnType<typeof lookUp>;
export const filesNow = (
  { root }: Reading,
  shown: readonly Pick<Feedback, "start">[],
): FilesNow =>
  lookUp(
    root,
    shown.flatMap(({ start: { about = [] } }) =>
      about.flatMap(({ of, path, line, text }) =>
        of === "file" && typeof path === "string"
          ? [
              {
                path,
                words:
                  typeof line === "number" && typeof text === "string"
                    ? text
                    : undefined,
              },
            ]
          : [],
      ),
    ),
  );
function aboutNow(
  now: Reading,
  about: About = [],
  fileAt: FilesNow,
): AboutNow[] {
  return about.flatMap((one): AboutNow[] => {
    if (one.of === "record" && typeof one.id === "string") {
      const ids = now.idsNow(one.id);
      return (ids.length ? ids : [one.id]).map((id) => {
        const record = now.plan.records.record(id);
        return {
          of: "record",
          id,
          ...(record ? { title: record.title } : {}),
        };
      });
    }
    if (one.of !== "file" || typeof one.path !== "string")
      return [{ of: one.of, isUnknown: true }];
    const { path } = one,
      found = fileAt(path),
      file = {
        of: "file" as const,
        path,
        ...(found ? {} : { isGone: true as const }),
      };
    if (typeof one.line !== "number" || typeof one.text !== "string")
      return [file];
    const { lines: nowAt, around } = found?.get(one.text) ?? {
      lines: [],
      around: [],
    };
    return [
      {
        ...file,
        wasLine: one.line,
        text: one.text,
        ...(isCut(one.text) ? { isCut: true as const } : {}),
        ...(nowAt.length === 1 && !isCut(one.text)
          ? { line: nowAt[0]!, lines: around }
          : { nowAt }),
      },
    ];
  });
}

/** The record that came of it, as the plan shows that now. */
export interface Became {
  record: string;
  kind?: string;
  title?: string;
  state?: string;
}
export const recordOf = ({ said }: Feedback) =>
  said.findLast((one) => one.became !== undefined)?.became;
export function becameNow(
  now: Reading,
  written: string | undefined,
): Became | undefined {
  if (written === undefined) return undefined;
  const [record = written] = now.idsNow(written);
  return resting(now, [record])[0] ?? { record };
}
/** What a feedback is called, where it stands and whose turn it is, for
 * whoever looks. */
function standing(
  now: Reading,
  one: Feedback,
  you?: You,
  fileAt = filesNow(now, [one]),
) {
  const { waitsFor, speaker, resolved, start } = one,
    became = becameNow(now, recordOf(one));
  return {
    kind: "feedback" as const,
    question: one.id,
    title: one.title,
    stands: waitsFor === null ? ("resolved" as const) : ("waits" as const),
    ...(waitsFor === null ? {} : { waitsFor }),
    ...(you && waitsFor !== null && isYours(waitsFor, speaker, you)
      ? { waitsForYou: true as const }
      : {}),
    ...(resolved ? { resolved } : {}),
    ...(became ? { became } : {}),
    by: start.by,
    at: start.at,
    about: aboutNow(now, start.about, fileAt),
  };
}
type Standing = ReturnType<typeof standing>;
export interface FeedbackRow extends Standing {
  /** What was said last, unless that is its beginning. */
  last?: Message;
  /** How many it has, wherever they are. */
  photos?: number;
}
export function feedbackRow(
  now: Reading,
  one: Feedback,
  you: You,
  fileAt: FilesNow,
): FeedbackRow {
  const last = one.said.at(-1);
  const photos = [one.start, ...one.said].reduce(
    (count, message) => count + (message.photos?.length ?? 0),
    0,
  );
  return {
    ...standing(now, one, you, fileAt),
    ...(last ? { last } : {}),
    ...(photos ? { photos } : {}),
  };
}

/** Why `by` cannot take it back: it is for a slip, so nobody else may have
 * written under it. */
export function whyItStays(
  { root }: Reading,
  { id, start, said, startedIn, places, folder }: Feedback,
  by: Who,
): string | undefined {
  if (!sameWho(start.by, by))
    return `${start.by.name} said ${id}: only they can take it back.`;
  const other = said.find((one) => !sameWho(one.by, by));
  // One that cannot be read is somebody's as well.
  if (other || talkFiles(places, folder).size !== said.length)
    return `${other ? other.by.name : "Somebody"} has written under ${id} since. Resolve it instead.`;
  return startedIn.includes(root)
    ? undefined
    : `${id} was said in another worktree. Take it back there.`;
}

export interface FeedbackDetail extends Standing {
  words: string;
  canTakeBack?: true;
  /** Those it began with. */
  photos?: PhotoNow[];
  /** What goes with the design already, for the words before one more does. */
  photosInDesign: { count: number; bytes: number };
  talk: TalkShown;
}
export const readFeedback = (
  input: CodeLinkOptions & {
    question: string;
    you?: You;
    talkOffset?: number;
    limit?: number;
  },
): Promise<FeedbackDetail> =>
  reading(input, (now) => {
    const { you, talkOffset = 0, limit = 10 } = input;
    const one = feedbackNamed(now.root, input.question);
    const canTakeBack =
      you?.name !== undefined &&
      whyItStays(now, one, { is: you.is, name: you.name }) === undefined;
    return {
      ...standing(now, one, you),
      words: one.start.words,
      ...(canTakeBack ? { canTakeBack } : {}),
      ...(one.start.photos?.length
        ? { photos: photosNow(now.root, one.id, one.folder, one.start) }
        : {}),
      photosInDesign: photosInDesign(now.root),
      talk: withPhotos(
        now.root,
        one.id,
        one.folder,
        talkPage(one.places, one.folder, talkOffset, limit),
      ),
    };
  });
