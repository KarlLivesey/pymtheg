// SPDX-License-Identifier: MIT
/** Which feedback is open and which a person has resolved, and when: what is
 * counted over time (happened.ts). */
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
export interface FeedbackStanding {
  all: FeedbackStands[];
  /** How many have a beginning that cannot be read. */
  unreadable: number;
  /** What one is called, by its folder. */
  names: ReadonlyMap<string, string>;
}
/** How every feedback of the project stands. Every message is read, so others
 * have their turn in between. */
export async function feedbackStanding(
  root: string,
  signal?: AbortSignal,
): Promise<FeedbackStanding> {
  const folders = foldersIn(root),
    all: FeedbackStands[] = [];
  let unreadable = 0;
  for (const chunk of chunks(folders, undefined, 50)) {
    for (const [folder, places] of chunk) {
      const stands = standsOf(folder, places);
      if (stands) all.push(stands);
      else if (places.some(isDesign)) unreadable++;
    }
    await setImmediate();
    signal?.throwIfAborted();
  }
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
