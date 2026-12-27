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
import { readDesignFile } from "./design-folder.js";
import { fileName } from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import { messageSchema, type Message } from "./question-talk.js";
import type { Asked } from "./question.js";

/** The folder of a question's talk. A question made by hand has no key, and
 * goes by its record's ID. The key comes from a file anybody can write: it
 * names one folder here and nothing else. */
export const talkName = (record: string, { key }: Asked) =>
  key !== undefined && /^[\w-]{1,60}$/.test(key)
    ? key
    : `of-${fileName(record)}`;

/** The folder's path, each step of it a real folder; null when there is
 * none, unless it is to be made. */
function talkFolder(root: string, name: string, make: boolean): string | null {
  let path = root;
  for (const step of [...designFolder.split("/"), "talk", name]) {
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
        `${designFolder}/talk/${name} must be a real folder, with no link on the way to it. Nothing was read or written.`,
      );
  }
  return path;
}

const stamp = (at: string) => at.replace(/[-:.]/g, "");
const messageName = /^\d{8}T\d{9}Z-[0-9a-f]{12}\.json$/;

export interface TalkPage {
  /** The latest first. */
  messages: Message[];
  total: number;
  nextOffset: number | null;
  /** Files of this page that hold no message: one Git left conflicted, say. */
  unreadable: number;
}
/** The names of a talk's messages, the oldest first. */
function messageNames(folder: string | null): string[] {
  return folder === null
    ? []
    : readdirSync(folder)
        .filter((name) => messageName.test(name))
        .sort();
}
function readMessages(folder: string, names: readonly string[]) {
  return names.flatMap((name) => {
    try {
      return [
        messageSchema.parse(JSON.parse(readDesignFile(join(folder, name)))),
      ];
    } catch {
      return [];
    }
  });
}

export function talkPage(
  root: string,
  name: string,
  offset: number,
  limit: number,
): TalkPage {
  const folder = talkFolder(root, name, false),
    names = messageNames(folder).reverse(),
    page = names.slice(offset, offset + limit),
    messages = folder === null ? [] : readMessages(folder, page);
  return {
    messages,
    total: names.length,
    nextOffset: offset + limit < names.length ? offset + limit : null,
    unreadable: page.length - messages.length,
  };
}

/** What was said since `at`, the oldest first. Only those files are read. */
export function talkSince(root: string, name: string, at: string): Message[] {
  const folder = talkFolder(root, name, false),
    since = stamp(at);
  return folder === null
    ? []
    : readMessages(
        folder,
        messageNames(folder).filter(
          (one) => !since || one.slice(0, since.length) > since,
        ),
      );
}

/** Adds a message: whole, or not at all. */
export function addMessage(root: string, name: string, message: Message) {
  const folder = talkFolder(root, name, true)!,
    staged = join(folder, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(staged, JSON.stringify(message, null, 2) + "\n", {
      flag: "wx",
    });
    renameSync(
      staged,
      join(
        folder,
        `${stamp(message.at)}-${randomBytes(6).toString("hex")}.json`,
      ),
    );
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}
