// SPDX-License-Identifier: MIT
/** The photos of a talk, each a file in its folder. Where it stands is where
 * that lies and nothing else: on this machine alone, which Git ignores, or in
 * the design. A message only names it, by its content. */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { isFileError } from "../shared/file-errors.js";
import { otherCheckouts } from "../shared/git-folders.js";
import { photoIn, type Photo } from "./photo.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  feedbackName,
  inDesign,
  onThisMachine,
  talkFolder,
  talkNames,
  writeTalkBytes,
  type TalkPage,
  type TalkPlace,
} from "./question-talk-files.js";
import type { Message, PhotoNote } from "./question-talk.js";

export const mostPhotos = 4;
const megabyte = 1024 * 1024,
  mostBytes = 20 * megabyte,
  mostPixels = 50_000_000;
/** Git keeps it for good, in every clone. */
export const mostInDesign = megabyte;

export const refusePhoto = (why: string) =>
  new PlanVersionError("invalid-input", why);
/** `143 KB`, `4.2 MB`. */
export const weight = (bytes: number) =>
  bytes < megabyte
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${Math.round((bytes / megabyte) * 10) / 10} MB`;

/** A photo to be kept, named by what is in it. */
export interface NewPhoto extends Photo {
  file: string;
}
const nameOf = ({ bytes, kind }: Photo) =>
  `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${kind}`;
export const isPhoto = (file: string) =>
  /^[0-9a-f]{32}\.(png|jpg|webp)$/.test(file);

/** The photo in these bytes, clean; refused under the name it was `called`. */
export function newPhoto(bytes: Buffer, called: string): NewPhoto {
  let photo: Photo | undefined;
  try {
    photo = photoIn(bytes);
  } catch {
    throw refusePhoto(`${called} is damaged.`);
  }
  if (!photo) throw refusePhoto(`${called} is no PNG, JPEG or WebP.`);
  const { width, height } = photo;
  if (width * height > mostPixels)
    throw refusePhoto(
      `${called} has ${width} × ${height} pixels; a photo has at most 50 million.`,
    );
  return { ...photo, file: nameOf(photo) };
}
/** The photo in a file. Its size is known before it is read, and what is no
 * file (a pipe, a device) is never waited for. */
export function photoAt(path: string, called = path): NewPhoto {
  let file: number | undefined;
  try {
    file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const info = fstatSync(file);
    if (!info.isFile()) throw refusePhoto(`${called} is no file.`);
    if (info.size > mostBytes)
      throw refusePhoto(
        `${called} has ${weight(info.size)}; a photo has at most ${weight(mostBytes)}.`,
      );
    return newPhoto(readFileSync(file), called);
  } catch (error) {
    if (isFileError(error))
      throw refusePhoto(
        error.code === "ENOENT"
          ? `There is no file ${called}.`
          : `${called} cannot be read (${error.code}).`,
      );
    throw error;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
/** What a message says of them. */
export const notesOf = (
  photos: readonly NewPhoto[],
): { photos?: PhotoNote[] } => {
  if (photos.length > mostPhotos)
    throw refusePhoto(`A message has at most ${mostPhotos} photos.`);
  const notes = new Map(
    photos.map(({ file, width, height, bytes }) => [
      file,
      { file, width, height, bytes: bytes.length },
    ]),
  );
  return notes.size ? { photos: [...notes.values()] } : {};
};

const pathIn = (place: TalkPlace, folder: string, file: string) => {
  const path = talkFolder(place, folder, false);
  return path === null ? undefined : join(path, file);
};
const has = (place: TalkPlace, folder: string, file: string) => {
  const path = pathIn(place, folder, file);
  // A link that came by Git leads nowhere.
  return (
    path !== undefined && !!lstatSync(path, { throwIfNoEntry: false })?.isFile()
  );
};
const placesOf = (root: string): TalkPlace[] => [
  { root, base: inDesign },
  { root, base: onThisMachine },
];

/** Keeps photos on this machine and then does what names them: both or
 * neither. */
export function withPhotosKept<T>(
  root: string,
  folder: string,
  photos: readonly NewPhoto[],
  then: () => T,
): T {
  const kept: string[] = [];
  try {
    for (const { file, bytes } of photos) {
      if (placesOf(root).some((place) => has(place, folder, file))) continue;
      writeTalkBytes({ root, base: onThisMachine }, folder, file, bytes);
      kept.push(file);
    }
    return then();
  } catch (error) {
    dropPhotos(root, folder, (file) => kept.includes(file));
    throw error;
  }
}
/** Removes photos that are only on this machine, and the folder with the last
 * of what was in it. */
export function dropPhotos(
  root: string,
  folder: string,
  isMeant: (file: string) => boolean = () => true,
) {
  const path = talkFolder({ root, base: onThisMachine }, folder, false);
  if (path === null) return;
  for (const file of readdirSync(path))
    if (isPhoto(file) && isMeant(file)) rmSync(join(path, file));
  if (!readdirSync(path).length) rmdirSync(path);
}
const photosIn = (place: TalkPlace, folder: string) => {
  const path = talkFolder(place, folder, false);
  return path === null ? [] : readdirSync(path).filter(isPhoto);
};
/** Brings photos of messages that were brought home; they stay out of Git. */
export function bringPhotos(
  root: string,
  from: readonly TalkPlace[],
  folder: string,
) {
  for (const place of from)
    if (place.root !== root)
      for (const file of photosIn(place, folder))
        if (!placesOf(root).some((own) => has(own, folder, file)))
          writeTalkBytes(
            { root, base: onThisMachine },
            folder,
            file,
            readFileSync(pathIn(place, folder, file)!),
          );
}
/** Removes photos here that the checkout which took their messages has. */
export const dropTakenPhotos = (
  root: string,
  folder: string,
  taker: string,
) => {
  if (taker !== root)
    dropPhotos(root, folder, (file) =>
      placesOf(taker).some((place) => has(place, folder, file)),
    );
};

/** A photo as it stands now. */
export interface PhotoNow extends PhotoNote {
  /** What it is called in talk: the first letters of its file's name. */
  photo: string;
  where: "this-machine" | "design" | "not-here";
  path?: string;
  /** Not here: who added it, and how it gets here. */
  told?: string;
}
/** Where photos of a talk can lie: the design first, then this machine. */
export function photoPlaces(root: string): TalkPlace[] {
  const roots = [root, ...otherCheckouts(root).others.map((one) => one.root)];
  return [inDesign, onThisMachine].flatMap((base) =>
    roots.map((one) => ({ root: one, base })),
  );
}
const called = ({ file }: PhotoNote) => file.slice(0, 4);
export function photoNow(
  places: readonly TalkPlace[],
  folder: string,
  note: PhotoNote,
  /** Who added it, and the command that takes it into the design. */
  { by, command }: { by: string; command: string },
): PhotoNow {
  const place = isPhoto(note.file)
      ? places.find((one) => has(one, folder, note.file))
      : undefined,
    photo = called(note);
  return {
    ...note,
    photo,
    ...(place
      ? {
          where: place.base === inDesign ? "design" : "this-machine",
          path: pathIn(place, folder, note.file)!,
        }
      : {
          where: "not-here",
          told: `${by} added it on another machine, or it was removed. A person who has it takes it into the design: ${command} ${photo} --with-design`,
        }),
  };
}
/** The command that takes a photo of it into the design, but for its name. */
export const photoCommand = (id: string) =>
  `pymtheg ${feedbackName.test(id) ? "feedback" : "questions"} photo ${id}`;

/** Photos of one message, as they stand now. */
export const photosNow = (
  root: string,
  id: string,
  folder: string,
  { by, photos = [] }: Pick<Message, "by" | "photos">,
  places = photoPlaces(root),
): PhotoNow[] =>
  photos.map((note) =>
    photoNow(places, folder, note, { by: by.name, command: photoCommand(id) }),
  );
export type TalkShown = Omit<TalkPage, "messages"> & {
  messages: (Message & { photos?: PhotoNow[] })[];
};
/** A page of talk with its photos as they stand now. */
export function withPhotos(
  root: string,
  id: string,
  folder: string,
  page: TalkPage,
): TalkShown {
  if (!page.messages.some((one) => one.photos?.length))
    return page as TalkShown;
  const places = photoPlaces(root);
  return {
    ...page,
    messages: page.messages.map((one) =>
      one.photos?.length
        ? { ...one, photos: photosNow(root, id, folder, one, places) }
        : one,
    ) as TalkShown["messages"],
  };
}

/** The one that is meant, by four letters of its name or more. */
export function photoNamed<T extends PhotoNote>(
  all: readonly T[],
  given: string,
  id: string,
): T {
  const letters = given.trim().toLowerCase(),
    named = new Map(all.map((one) => [one.file, one]));
  const fits =
    letters.length < 4
      ? []
      : [...named.values()].filter(({ file }) => file.startsWith(letters));
  if (fits.length === 1) return fits[0]!;
  const some = (fits.length ? fits : [...named.values()]).slice(0, 10);
  throw new PlanVersionError(
    "item-not-found",
    fits.length
      ? `${given} fits ${fits.length} photos of ${id}: ${some.map(({ file }) => file).join(", ")}.`
      : `${id} has no photo ${given}.${some.length ? ` It has ${some.map(called).join(", ")}.` : ""}`,
    [id],
  );
}
/** A photo's bytes, if they are what its name says: it can have come by Git
 * from anybody. */
export function photoBytes(path: string, file: string): NewPhoto {
  const photo = photoAt(path, file);
  if (photo.file !== file)
    throw refusePhoto(`${file} is not the photo that its name says.`);
  return photo;
}
/** How many photos the design has, and what they weigh together. */
export function photosInDesign(root: string) {
  const place = { root, base: inDesign },
    total = { count: 0, bytes: 0 };
  for (const folder of talkNames(place))
    for (const file of photosIn(place, folder)) {
      total.count++;
      total.bytes += fileSize(pathIn(place, folder, file)!);
    }
  return total;
}
function fileSize(path: string) {
  const file = openSync(path, constants.O_RDONLY);
  try {
    return fstatSync(file).size;
  } finally {
    closeSync(file);
  }
}
