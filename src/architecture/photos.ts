// SPDX-License-Identifier: MIT
/** What one does with a photo of a talk, of a question or of feedback: look at
 * it, take it into the design, remove it. The files are photo-files.ts. */
import { decideEntry, loadSourceFilter } from "../graph/source-filter.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { feedbackNamed } from "./feedback-read.js";
import {
  dropPhotos,
  photoBytes,
  photoNamed,
  photoPlaces,
  photosInDesign,
  photosNow,
  placesWith,
  refusePhoto,
  removePhotoFrom,
  weight,
  type Left,
  type NewPhoto,
  type PhotoNow,
} from "./photo-files.js";
import { mostInDesign } from "../shared/photo-limits.js";
import { bare } from "./plan-records-read.js";
import { sameWho, type Who } from "./question.js";
import {
  bringTalk,
  feedbackName,
  inDesign,
  talkSince,
  writeTalkBytes,
  type TalkPlace,
} from "./question-talk-files.js";
import type { Message, PhotoNote } from "./question-talk.js";
import { findQuestion, reading, type Reading } from "./questions-read.js";

type OfPhoto = CodeLinkOptions & {
  question: string;
  /** Its name, or the first four letters of it. */
  photo: string;
};
interface Found {
  id: string;
  folder: string;
  /** Where its messages are. */
  places: readonly TalkPlace[];
  /** Whether the design here has what it is said of. */
  isHere: boolean;
  now: PhotoNow;
  by: Who;
}
function find(now: Reading, input: OfPhoto): Found {
  const given = input.question.trim(),
    { root } = now;
  const isQuestion =
    !feedbackName.test(given) || !!now.plan.records.record(bare(given));
  let id: string,
    folder: string,
    places: readonly TalkPlace[],
    isHere: boolean,
    said: readonly Message[];
  if (isQuestion) {
    const { record, talk, isInPlan } = findQuestion(now, bare(given));
    id = record.id;
    ({ name: folder, places } = talk);
    isHere = isInPlan;
    said = talkSince(places, folder, "");
  } else {
    const one = feedbackNamed(root, given);
    ({ id, folder, places } = one);
    isHere = one.startedIn.includes(root);
    said = [one.start, ...one.said];
  }
  const all = said.flatMap(({ by, photos = [] }) =>
    photos.map((note) => ({ ...note, by })),
  );
  const { by, ...note } = photoNamed<PhotoNote & { by: Who }>(
    all,
    input.photo,
    id,
  );
  const [photo] = photosNow(root, id, folder, { by, photos: [note] });
  return { id, folder, places, isHere, now: photo!, by };
}
const nothing = "Nothing was changed.";

export interface PhotoShown {
  question: string;
  photo: PhotoNow;
}
/** A photo with its bytes, where it is here. */
export const lookAtPhoto = (
  input: OfPhoto,
): Promise<PhotoShown & { shown?: NewPhoto }> =>
  reading(input, (now) => {
    const { id, now: photo } = find(now, input);
    return {
      question: id,
      photo,
      ...(photo.path === undefined
        ? {}
        : { shown: photoBytes(photo.path, photo.file) }),
    };
  });

export interface PhotoGoes extends PhotoShown {
  /** False: this is what it would do, and `means` says what that is. */
  isDone: boolean;
  means?: string;
  /** What the design has with it, all photos together. */
  inDesign: { count: number; bytes: number };
}
const goesForGood =
  "Everybody with the repository gets it, and Git keeps it for good, also after it is removed.";
/** Takes a photo into the design here, and with it into Git, which keeps it for
 * good. Only a person does, and has read that before (`isSure`). */
export const takePhotoIntoDesign = (
  input: OfPhoto & { by: Who; isSure: boolean },
): Promise<PhotoGoes> =>
  reading(input, (now) => {
    const { by, isSure } = input,
      { root } = now;
    if (by.is !== "person" || by.passedOnBy !== undefined)
      throw refusePhoto(
        `Only a person takes a photo into the design. ${nothing}`,
      );
    const { id, folder, places, isHere, now: photo } = find(now, input),
      { file, path } = photo;
    if (path === undefined)
      throw refusePhoto(`Photo ${photo.photo} is not here. ${photo.told}`);
    const total = photosInDesign(root);
    if (photo.where === "design")
      return { question: id, photo, isDone: true, inDesign: total };
    if (!isHere)
      throw refusePhoto(
        `${id} was said in another worktree, and its photos go with the design there. ${nothing}`,
      );
    const { bytes } = photoBytes(path, file);
    if (bytes.length > mostInDesign)
      throw refusePhoto(
        `Photo ${photo.photo} has ${weight(bytes.length)}; at most ${weight(mostInDesign)} goes with the design. Add a smaller one. ${nothing}`,
      );
    const goesTo = `${inDesign}/${folder}/${file}`;
    if (isLeftOut(root, goesTo))
      throw refusePhoto(
        `Git ignores ${goesTo} here, so nobody would get it. ${nothing}`,
      );
    const inIt = {
      count: total.count + 1,
      bytes: total.bytes + bytes.length,
    };
    if (!isSure)
      return {
        question: id,
        photo,
        isDone: false,
        means: goesForGood,
        inDesign: inIt,
      };
    // Said in another worktree, the message that shows it comes along: without
    // that, nobody who gets this design would see it.
    bringTalk(root, places, folder, ({ photos }) =>
      photos?.some((one) => one.file === file),
    );
    writeTalkBytes({ root, base: inDesign }, folder, file, bytes);
    dropPhotos(root, folder, (one) => one === file);
    return {
      question: id,
      photo: find(now, input).now,
      isDone: true,
      inDesign: inIt,
    };
  });
/** Whether the project's own ignore rules leave a new file out. */
function isLeftOut(root: string, path: string) {
  const filter = loadSourceFilter(root),
    parts = path.split("/");
  let ignored = false;
  parts.forEach((_, index) => {
    const isFolder = index < parts.length - 1;
    ({ ignored } = decideEntry(
      filter,
      parts.slice(0, index + 1).join("/"),
      isFolder,
      ignored,
    ));
  });
  return ignored;
}

/** Removes a photo from this machine, in whichever worktrees it lies, and from
 * the design here; its message stays. An agent removes only one that it added,
 * and none that goes with the design. */
export const removePhoto = (
  input: OfPhoto & { by: Who },
): Promise<PhotoShown & { wasInDesign: boolean; left?: Left[] }> =>
  reading(input, (now) => {
    const { root } = now,
      { id, folder, now: photo, by } = find(now, input),
      wasInDesign = photo.where === "design";
    if (photo.path === undefined)
      throw refusePhoto(`Photo ${photo.photo} is not here. ${nothing}`);
    if (input.by.is === "agent" && (wasInDesign || !sameWho(by, input.by)))
      throw refusePhoto(
        `An agent removes only a photo that it added and that is not in the design. ${nothing}`,
      );
    const isOnlyInDesigns = placesWith(
      photoPlaces(root),
      folder,
      photo.file,
    ).every(({ base }) => base === inDesign);
    if (!wasInDesign && isOnlyInDesigns)
      throw refusePhoto(
        `Photo ${photo.photo} is only in the design of worktree ${photo.designOf}. Remove it there. ${nothing}`,
      );
    const left = removePhotoFrom(root, folder, photo.file);
    return {
      question: id,
      photo: find(now, input).now,
      wasInDesign,
      ...(left.length ? { left } : {}),
    };
  });
