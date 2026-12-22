// SPDX-License-Identifier: MIT
// Rows are found by number. A file gets a number, and its symbols and links
// are numbered inside it, so a row's key is its file's number and its
// position there. A file's rows are one range of keys, inserted in order: no
// index finds them by file, and a link names its ends in a few bytes.

/** Positions in one file. Keys stay exact in a double up to 2^29 files. */
const POSITIONS = 2 ** 24;
/**
 * Where the links an analysis adds to a file start. Its parsed links are
 * numbered from 0, so either can grow without moving the other.
 */
const ADDED = POSITIONS / 2;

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

/** The 32 bytes of a public id (`symbol:<hex>`, `link:<hex>`, `library:<hex>`). */
export const idBytes = (id: string): Buffer =>
  Buffer.from(id.slice(id.indexOf(":") + 1), "hex");
