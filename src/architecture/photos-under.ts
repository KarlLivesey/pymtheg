// SPDX-License-Identifier: MIT
/** Photos with an answer or with the asking itself, which have no place for
 * any: they are shown right under it, as a message of the same person. Those
 * are two steps, and the first one counts. What can be known of the photos is
 * judged before it, so that after it only the disk can fail them. */
import { statfsSync } from "node:fs";
import { isFileError, publicError } from "../shared/file-errors.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  notesOf,
  refusePhoto,
  weight,
  type NewPhoto,
  type PhotoNow,
} from "./photo-files.js";
import type { Who } from "./question.js";
import { writeToQuestion } from "./questions-change.js";

export interface PhotosUnder {
  /** Those that went along, and where they are. */
  photos?: PhotoNow[];
  /** Why they did not go along. What was done stands: they can be sent as a
   * message of their own. */
  photosLeft?: string;
}
/** Beside the photos there is a plan to be written. */
const spare = 16 * 1024 * 1024;

/** Does something to a question, and shows the photos under it. */
export async function withPhotosUnder<T extends { question: string }>(
  input: CodeLinkOptions & {
    by: Who;
    photos: readonly NewPhoto[];
    /** What they come with, where it is not the last answer. */
    words?: string;
    now?: Date;
  },
  does: () => Promise<T>,
): Promise<T & PhotosUnder> {
  const { root = process.cwd(), by, photos, words, now } = input;
  if (!photos.length) return does();
  notesOf(photos);
  const { bavail, bsize } = statfsSync(root),
    needed = photos.reduce((sum, { bytes }) => sum + bytes.length, 0);
  if (bavail * bsize < needed + spare)
    throw refusePhoto(
      `There is no room on this disk for ${weight(needed)} of photos. Nothing was saved.`,
    );
  const done = await does();
  try {
    // Whoever sent it may be gone by now: what was begun is ended.
    const { photos: kept = [] } = await writeToQuestion({
      root,
      question: done.question,
      by,
      photos,
      ...(words ? { words } : {}),
      ...(now ? { now } : {}),
    });
    return { ...done, photos: kept };
  } catch (error) {
    // Whatever it is: to say that it failed would have it done twice.
    return {
      ...done,
      photosLeft: isFileError(error)
        ? `this machine could not write them (${error.code})`
        : error instanceof Error
          ? (publicError(error, root) as Error).message
          : String(error),
    };
  }
}
