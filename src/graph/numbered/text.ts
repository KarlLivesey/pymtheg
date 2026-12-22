// SPDX-License-Identifier: MIT
// Text that comes back exactly as it went in. SQLite keeps text as UTF-8,
// which has no form for half of a surrogate pair, and source may name one
// (an import of "\ud800"). Such text, and only that, is stored as its UTF-16
// bytes. JSON columns need none of this: JSON.stringify escapes it.

const HALF_PAIR = /\p{Surrogate}/u;
/** The value to store for `text`, and to look it up by. */
export const textColumn = (text: string): string | Uint8Array =>
  HALF_PAIR.test(text) ? Buffer.from(text, "utf16le") : text;
/** The text of a column written with `textColumn`. */
export const textOf = (column: unknown): string =>
  typeof column === "string"
    ? column
    : Buffer.from(column as Uint8Array).toString("utf16le");
