// SPDX-License-Identifier: MIT
/** Photos on the command line, of questions and of feedback alike. */
import {
  notesOf,
  photoAt,
  weight,
  type NewPhoto,
  type PhotoNow,
} from "../architecture/photo-files.js";
import {
  lookAtPhoto,
  removePhoto,
  takePhotoIntoDesign,
} from "../architecture/photos.js";
import type { PhotoNote } from "../architecture/question-talk.js";
import type { Who } from "../architecture/question.js";
import { usage } from "./speaking.js";

/** The photos of the files that `--photo` names: whoever types can read them. */
export function photosAt(paths: readonly string[] = []): NewPhoto[] {
  const photos = paths.map((path) => photoAt(path));
  // Too many are refused before anything is set up.
  notesOf(photos);
  return photos;
}

const size = ({ width, height, bytes }: PhotoNote) =>
  `${width} × ${height}, ${weight(bytes)}`;
/** Under what was said: where they are now. */
export const addedLines = ({ photos = [] }: { photos?: PhotoNow[] }) =>
  photos.length
    ? [
        ...photos.map(
          (one) =>
            `Photo ${one.photo} (${size(one)}) ${one.where === "design" ? "goes with the design already." : "is only on this machine; others read that there is one."}`,
        ),
        "Where, when and with what it was taken is left out, if its file said so.",
      ]
    : [];
export const photoLines = (photos: readonly PhotoNow[] = [], by = "  ") =>
  photos.flatMap((one) =>
    one.where === "not-here"
      ? [
          `${by}Photo ${one.photo} (${size(one)}) is not here.`,
          `${by}  ${one.told}`,
        ]
      : [
          `${by}Photo ${one.photo} (${size(one)}) ${one.where === "design" ? "goes with the design" : "is only on this machine"}:`,
          `${by}  ${one.path}`,
        ],
  );

const count = (photos: number) => `${photos} photo${photos === 1 ? "" : "s"}`;
/** `photo ID NAME [--with-design [--yes] | --remove]`. */
export async function photoCommand(
  input: { root: string; signal: AbortSignal; question: string },
  name: string | undefined,
  does: { withDesign: boolean; yes: boolean; remove: boolean },
  who: () => Who,
  /** This command again, with --yes. */
  again: () => string,
): Promise<{ data: object; lines: string[] }> {
  if (name === undefined) throw usage("Which photo? read shows their names.");
  if (does.withDesign && does.remove)
    throw usage("Give --with-design or --remove, not both.");
  const of = { ...input, photo: name };
  if (does.remove) {
    const done = await removePhoto({ ...of, by: who() });
    return {
      data: done,
      lines: [
        `Photo ${done.photo.photo} is removed here.${done.wasInDesign ? " If it was committed, Git still has it in its history." : ""}`,
      ],
    };
  }
  if (!does.withDesign) {
    const { question, photo } = await lookAtPhoto(of);
    return { data: { question, photo }, lines: photoLines([photo], "") };
  }
  const done = await takePhotoIntoDesign({
    ...of,
    by: who(),
    isSure: does.yes,
  });
  const { photo, inDesign, isDone } = done;
  return {
    data: done,
    lines: isDone
      ? [
          `Photo ${photo.photo} goes with the design now. That has ${count(inDesign.count)}, ${weight(inDesign.bytes)}.`,
        ]
      : [
          `Photo ${photo.photo}, ${weight(photo.bytes)}, would go with the design: everybody with the repository gets it, and`,
          `Git keeps it for good, also after it is removed. The design would have ${count(inDesign.count)}, ${weight(inDesign.bytes)}.`,
          "Nothing was changed. Do it:",
          `  ${again()} --yes`,
        ],
  };
}
