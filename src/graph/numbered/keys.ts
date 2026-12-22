// SPDX-License-Identifier: MIT
// Rows are found by number. A file gets a number, and its symbols and links
// are numbered inside it, so a row's key is its file's number and its
// position there. A file's rows are one range of keys, inserted in order: no
// index finds them by file, and a link names its ends in a few bytes.

/** Positions in one file. */
const POSITIONS = 2 ** 24;
/**
 * Where the links an analysis adds to a file start. Its parsed links are
 * numbered from 0, so either can grow without moving the other.
 */
const ADDED = POSITIONS / 2;

/**
 * The last file number whose keys a double holds exactly. A number is never
 * given twice, also after its file is removed, so a row that still names a
 * removed file names no other: a graph can take in this many files in its life.
 */
const LAST_FILE = 2 ** 29 - 1;
/** A file's new number, refused once its keys would collide. */
export function newFileNumber(file: number): number {
  if (file > LAST_FILE)
    throw Error(
      `The graph has numbered ${LAST_FILE} files and has no number left for another; rebuild the index`,
    );
  return file;
}

/** SQL for the number of the file a key belongs to. */
export const fileOfKey = (key: string): string => `${key}>>24`;

/** The key of the first row of a file; the next file's ends its range. */
export const firstKey = (file: number): number => file * POSITIONS;

function keyAt(file: number, position: number, first: number, end: number) {
  if (position >= end - first)
    throw Error(`A file has more than ${end - first} symbols or links`);
  return firstKey(file) + first + position;
}
export const symbolKey = (file: number, position: number): number =>
  keyAt(file, position, 0, POSITIONS);
/** The key of a file's parsed link, by its place in the parse result. */
export const parsedLinkKey = (file: number, position: number): number =>
  keyAt(file, position, 0, ADDED);
export const addedLinkKey = (file: number, position: number): number =>
  keyAt(file, position, ADDED, POSITIONS);
/** The file a row belongs to. */
export const fileOfRow = (key: number): number => Math.floor(key / POSITIONS);
/** Whether a link was added by an analysis: only those store a public id. */
export const isAddedLink = (key: number): boolean => key % POSITIONS >= ADDED;

/** The 32 bytes of a public id (`symbol:<hex>`, `link:<hex>`, `library:<hex>`). */
export const idBytes = (id: string): Buffer =>
  Buffer.from(id.slice(id.indexOf(":") + 1), "hex");
