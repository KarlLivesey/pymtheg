// SPDX-License-Identifier: MIT
/** Which feedback is open and which a person has resolved, and when: what is
 * counted over time (happened.ts). There can be very many, and few change: of
 * each only that is kept, until something in its folders changes. */
import { lstatSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import {
  feedbackIn,
  foldersIn,
  recordOf,
  shortNames,
} from "./feedback-read.js";
import { inDesign, type TalkPlace } from "./question-talk-files.js";
import { chunks } from "./view.js";

export interface FeedbackStands {
  folder: string;
  title: string;
  /** When it was begun. */
  begun: string;
  /** By a person, and still: an agent's word is a claim, and it is open. */
  resolved?: { by: string; at: string };
  /** The record that came of it. */
  became?: string;
}
type Kept = { mark: string; stands: FeedbackStands | undefined };
/** Of the project that was read last. */
let known: { root: string; all: ReadonlyMap<string, Kept> } | undefined;

/** Another whenever a file is written or removed there; Git too writes files
 * anew. None while the last change is so recent that the next could have the
 * same time. */
function markOf(folder: string, places: readonly TalkPlace[]) {
  const marks: string[] = [];
  for (const { root, base } of places) {
    const path = `${root}/${base}/${folder}`,
      info = lstatSync(path, { throwIfNoEntry: false });
    // What is no real folder is refused when it is read.
    if (!info?.isDirectory() || Date.now() - info.mtimeMs < 1000)
      return undefined;
    marks.push(`${path} ${info.mtimeMs}`);
  }
  return marks.join("\n");
}

export interface FeedbackStanding {
  all: FeedbackStands[];
  /** How many have a beginning that cannot be read. */
  unreadable: number;
  /** What one is called, by its folder. */
  names: ReadonlyMap<string, string>;
}
/** How every feedback of the project stands. Lets others have their turn in
 * between: the first time every message is read. */
export async function feedbackStanding(
  root: string,
  signal?: AbortSignal,
): Promise<FeedbackStanding> {
  const folders = foldersIn(root),
    before = known?.root === root ? known.all : undefined,
    kept = new Map<string, Kept>(),
    all: FeedbackStands[] = [];
  let unreadable = 0;
  for (const chunk of chunks(folders, undefined, 50)) {
    for (const [folder, places] of chunk) {
      const mark = markOf(folder, places),
        old = before?.get(folder);
      const stands =
        old && old.mark === mark ? old.stands : standsOf(folder, places);
      if (mark !== undefined) kept.set(folder, { mark, stands });
      if (stands) all.push(stands);
      else if (places.some(isDesign)) unreadable++;
    }
    await setImmediate();
    if (signal?.aborted) {
      // Whoever asks again goes on from here.
      known = { root, all: new Map([...(before ?? []), ...kept]) };
      signal.throwIfAborted();
    }
  }
  known = { root, all: kept };
  return { all, unreadable, names: shortNames(folders.keys()) };
}
const isDesign = ({ base }: TalkPlace) => base === inDesign;
function standsOf(
  folder: string,
  places: TalkPlace[],
): FeedbackStands | undefined {
  const one = feedbackIn(folder, places, folder);
  if (!one) return undefined;
  const { title, start, waitsFor, resolved } = one,
    became = recordOf(one);
  return {
    folder,
    title,
    begun: start.at,
    ...(waitsFor === null && resolved
      ? { resolved: { by: resolved.by.name, at: resolved.at } }
      : {}),
    ...(became === undefined ? {} : { became }),
  };
}
