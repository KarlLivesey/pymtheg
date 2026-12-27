// SPDX-License-Identifier: MIT
/** The photos of a talk, each a file in its folder. Where it stands is where
 * that lies and nothing else: on this machine alone, which Git ignores, or in
 * the design. A message only names it, by its content.
 *
 * There can be several worktrees. "This machine" is one thing, however many of
 * them have a copy: what is removed from it is removed from all. "The design"
 * is that of the worktree one stands in: a photo that another's has can be
 * looked at from here, and is not in this design until somebody takes it in. */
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
import { ArchitectureConflict } from "./import-merge.js";
import { photoIn, type Photo } from "./photo.js";
import { PlanVersionError } from "./plan-versions.js";
import {
  feedbackName,
  inDesign,
  onThisMachine,
  talkFolder,
  toChange,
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

function refuseIfLarge(bytes: number, called: string) {
  if (bytes > mostBytes)
    throw refusePhoto(
      `${called} has ${weight(bytes)}; a photo has at most ${weight(mostBytes)}.`,
    );
}
/** The photo in these bytes, clean; refused under the name it was `called`. */
export function newPhoto(bytes: Buffer, called: string): NewPhoto {
  refuseIfLarge(bytes.length, called);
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
    refuseIfLarge(info.size, called);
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
/** Removes photos outside the design in one worktree, and the folder with the
 * last of what was in it. */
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
/** Something of a talk that is still in another worktree. */
export interface Left {
  worktree: string;
  /** It is in the design there; else that it could not be removed, and why. */
  why: string;
}
/** Does something in every worktree of this machine but this one; says where
 * it could not. */
export function inOthers(
  root: string,
  /** Returns why something is left there. */
  does: (other: string) => string | undefined | void,
): Left[] {
  const { others, unread } = otherCheckouts(root);
  return [
    ...others.flatMap(({ name, root: other }) => {
      let why;
      try {
        why = does(other);
      } catch (error) {
        if (!isFileError(error) && !(error instanceof ArchitectureConflict))
          throw error;
        why = `it cannot be removed there (${isFileError(error) ? error.code : error.message})`;
      }
      return why ? [{ worktree: name, why }] : [];
    }),
    ...unread.map((folder) => ({
      worktree: folder,
      why: "that cannot be read from here, and may have it",
    })),
  ];
}
/** Removes a photo from this machine and from the design here. */
export function removePhotoFrom(root: string, folder: string, file: string) {
  const isIt = (one: string) => one === file,
    design = { root, base: inDesign };
  if (has(design, folder, file)) {
    toChange(design);
    rmSync(pathIn(design, folder, file)!);
  }
  dropPhotos(root, folder, isIt);
  return inOthers(root, (other) => {
    dropPhotos(other, folder, isIt);
    return has({ root: other, base: inDesign }, folder, file)
      ? "it goes with the design there"
      : undefined;
  });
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
  /** On this machine, not in the design here, but in that of this worktree. */
  designOf?: string;
  path?: string;
  /** Not here: who added it, and how it gets here. */
  told?: string;
}
/** Where photos of a talk can lie, this worktree first. */
export function photoPlaces(root: string): (TalkPlace & { name?: string })[] {
  return [
    ...placesOf(root),
    ...otherCheckouts(root).others.flatMap(({ name, root: other }) =>
      placesOf(other).map((place) => ({ ...place, name })),
    ),
  ];
}
const called = ({ file }: PhotoNote) => file.slice(0, 4);
/** Those of them that have it. Another worktree that cannot be read has none. */
export const placesWith = (
  places: ReturnType<typeof photoPlaces>,
  folder: string,
  file: string,
) =>
  places.filter((one) => {
    try {
      return isPhoto(file) && has(one, folder, file);
    } catch (error) {
      if (one.name === undefined) throw error;
      return false;
    }
  });
export function photoNow(
  places: ReturnType<typeof photoPlaces>,
  folder: string,
  note: PhotoNote,
  /** Who added it, and the command that takes it into the design. */
  { by, command }: { by: string; command: string },
): PhotoNow {
  const lies = placesWith(places, folder, note.file),
    [place] = lies,
    designOf = lies.find((one) => one.base === inDesign)?.name,
    photo = called(note);
  return {
    ...note,
    photo,
    ...(place
      ? {
          where:
            place.name === undefined && place.base === inDesign
              ? "design"
              : "this-machine",
          ...(designOf === undefined ? {} : { designOf }),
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
