// SPDX-License-Identifier: MIT
/** The talk under a question in the design folder, one file per message:
 * `talk/<question's key>/<time>-<random>.json`. Two people never write the
 * same file, so what they write comes together without a conflict.
 *
 * The files are no part of the design's text (`designPath`): loading or
 * saving a design neither reads nor removes them, so a long talk makes the
 * plan no slower. Their names are in order of time, and a page reads only the
 * files it shows. */
import { randomBytes, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { designFolder } from "../storage/layout.js";
import { readDesignFile, refuseLaterDesign } from "./design-folder.js";
import { keepOutOfGit } from "../storage/local.js";
import { fileName } from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import { messageSchema, type Message } from "./question-talk.js";
import { sameTurn, type Asked } from "./question.js";

/** The folder of a question's talk. A question made by hand has no key, and
 * goes by its record's ID. The key comes from a file anybody can write: it
 * names one folder here and nothing else. */
export const talkName = (record: string, { key }: Asked) =>
  key !== undefined && /^[\w-]{1,60}$/.test(key)
    ? key
    : `of-${fileName(record)}`;

/** Feedback is a folder beside the questions' talk, and its name says so
 * (feedback-read.ts). The letters and digits do not look alike. */
export const alphabet = "23456789abcdefghjkmnpqrstvwxyz";
const feedbackFolder = new RegExp(`^f-[${alphabet}]{16}$`);
export const isFeedback = (folder: string) => feedbackFolder.test(folder);
/** What one is called: at least the first four. */
export const feedbackName = new RegExp(`^f-[${alphabet}]{4,16}$`, "i");

/** One place where talk is kept: in the design, which goes into Git, or for
 * this machine alone. */
export interface TalkPlace {
  root: string;
  base: string;
}
export const inDesign = `${designFolder}/talk`;
export const onThisMachine = ".pymtheg/shared/talk";

/** Asked before anything in a place is made, changed or removed. */
export function toChange({ root, base }: TalkPlace) {
  if (base === inDesign) refuseLaterDesign(root);
}
/** The folder's path, each step of it a real folder; null when there is
 * none, unless it is to be made. */
export function talkFolder(
  place: TalkPlace,
  name: string | undefined,
  make: boolean,
): string | null {
  if (make) toChange(place);
  const { root, base } = place;
  let path = root;
  for (const step of [
    ...base.split("/"),
    ...(name === undefined ? [] : [name]),
  ]) {
    path = join(path, step);
    if (make)
      try {
        mkdirSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    let info;
    try {
      info = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!info.isDirectory())
      throw new ArchitectureConflict(
        `${base}${name === undefined ? "" : `/${name}`} must be a real folder, with no link on the way to it. Nothing was read or written.`,
      );
  }
  return path;
}
/** The questions that have something in a place. */
export function talkNames(place: TalkPlace): string[] {
  const folder = talkFolder(place, undefined, false);
  return folder === null
    ? []
    : readdirSync(folder).filter((name) => /^[\w-]{1,60}$/.test(name));
}
/** A file's value; none where it is not there or cannot be read as JSON. */
export function readTalkFile(folder: string, file: string): unknown {
  try {
    return JSON.parse(readDesignFile(join(folder, file)));
  } catch {
    return undefined;
  }
}
/** Writes a file: whole, or not at all. One for this machine alone is out of
 * Git's sight from the first on. */
export const writeTalkFile = (
  place: TalkPlace,
  name: string,
  file: string,
  value: unknown,
) => writeTalkBytes(place, name, file, JSON.stringify(value, null, 2) + "\n");
export function writeTalkBytes(
  place: TalkPlace,
  name: string,
  file: string,
  bytes: string | Buffer,
) {
  if (place.base === onThisMachine)
    // Here, not above: another ignore file there may be committed, and say less.
    keepOutOfGit(talkFolder(place, undefined, true)!);
  const folder = talkFolder(place, name, true)!,
    staged = join(folder, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(staged, bytes, { flag: "wx" });
    renameSync(staged, join(folder, file));
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

export const stamp = (at: string) => at.replace(/[-:.]/g, "");
const messageName = /^\d{8}T\d{9}Z-[0-9a-f]{12}\.json$/;
export const isMessage = (file: string) => messageName.test(file);
/** Tells which questions have talk in the design of a checkout. Each design is
 * listed once: most questions have none, and there can be very many. */
export function designsWithTalk(): (root: string, name: string) => boolean {
  const listed = new Map<string, ReadonlySet<string>>();
  return (root, name) => {
    let names = listed.get(root);
    if (!names) {
      const folder = talkFolder({ root, base: inDesign }, undefined, false);
      names = new Set(folder === null ? [] : readdirSync(folder));
      listed.set(root, names);
    }
    return names.has(name);
  };
}

export interface TalkPage {
  /** The latest first. */
  messages: Message[];
  total: number;
  nextOffset: number | null;
  /** Files of this page that hold no message: one Git left conflicted, say. */
  unreadable: number;
}
/** A talk's messages, the oldest first, each with a folder it is in: one that
 * came to several places has one name. */
export function talkFiles(
  places: readonly TalkPlace[],
  name: string,
): ReadonlyMap<string, string> {
  const files: [string, string][] = [];
  for (const place of places) {
    const folder = talkFolder(place, name, false);
    if (folder === null) continue;
    for (const file of readdirSync(folder))
      if (isMessage(file)) files.push([file, folder]);
  }
  return new Map(files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
const readMessages = (files: readonly (readonly [string, string])[]) =>
  files.flatMap(
    ([file, folder]) =>
      messageSchema.safeParse(readTalkFile(folder, file)).data ?? [],
  );

export function talkPage(
  places: readonly TalkPlace[],
  name: string,
  offset: number,
  limit: number,
): TalkPage {
  const files = [...talkFiles(places, name)].reverse(),
    page = files.slice(offset, offset + limit),
    messages = readMessages(page);
  return {
    messages,
    total: files.length,
    nextOffset: offset + limit < files.length ? offset + limit : null,
    unreadable: page.length - messages.length,
  };
}

/** What was said since `at`, the oldest first, for whoever judges the talk:
 * whose turn it is, who spoke last, whether anything was said since. */
export const talkSince = (...of: Parameters<typeof allSince>): Message[] =>
  allSince(...of).filter(({ partOf }) => partOf === undefined);
/** All that there is to show since `at`. Only those files are read. */
export function allSince(
  places: readonly TalkPlace[],
  name: string,
  at: string,
): Message[] {
  const since = stamp(at);
  return readMessages(
    [...talkFiles(places, name)].filter(
      ([file]) => !since || file.slice(0, since.length) > since,
    ),
  );
}

/** The time of what is said now: after everything one can see, however the
 * clocks differ. The order of time is the order of the talk. */
export function timeAfter(
  seen: readonly (string | undefined)[],
  now = new Date(),
): string {
  const last = Math.max(
    ...seen.map((at) => (at === undefined ? 0 : Date.parse(at)) || 0),
  );
  return new Date(Math.max(now.getTime(), last + 1)).toISOString();
}
/** Adds a message after `last`; said again, it says nothing, and `false`
 * tells so. */
export function addNext(
  place: TalkPlace,
  name: string,
  message: Message,
  last: Message | undefined,
): boolean {
  if (last && sameTurn(last, message)) return false;
  const file = `${stamp(message.at)}-${randomBytes(6).toString("hex")}.json`;
  writeTalkFile(place, name, file, message);
  return true;
}
/** Brings messages that other places have into the design, under their own
 * names: if Git brings them too, they are the same files. */
export function bringTalk(
  root: string,
  from: readonly TalkPlace[],
  name: string,
  isMeant: (message: Message) => boolean | undefined = () => true,
) {
  const here = talkFiles([{ root, base: inDesign }], name);
  for (const [file, folder] of talkFiles(from, name)) {
    if (here.has(file)) continue;
    const message = messageSchema.safeParse(readTalkFile(folder, file)).data;
    if (message && isMeant(message))
      writeTalkFile({ root, base: inDesign }, name, file, message);
  }
}
