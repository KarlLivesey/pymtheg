// SPDX-License-Identifier: MIT
// The rules that every query over links shares, as SQL: which links count,
// what a file's rows are, and which symbol is the file itself.
import { STRUCTURE } from "../store-rollup.js";
import { firstKey } from "./keys.js";
import { fileNumber, type NumberedStore } from "./store.js";

/** Links of any other kind. A project need not have a link of this one: then its
 * word is not stored, and every link is of another. */
export const notOfKind = (kind: string, column = "l.kind") =>
  `${column} IS NOT (SELECT id FROM word WHERE text='${kind}')`;
/** Every link `l` counts but `contains`, which records nesting. */
export const counted = notOfKind(STRUCTURE);
export const membersOf = "link l CROSS JOIN candidate c ON c.link=l.id";
/** Whether a key is of the file whose `bounds` are given. */
export const within = (key: string) => `${key}>=:first AND ${key}<:end`;
/** Bounds of a file's rows, by name: SQLite takes named or placed values. */
export function bounds(store: NumberedStore, path: string) {
  const file = fileNumber(store, path) ?? -1;
  return { first: firstKey(file), end: firstKey(file + 1) };
}
/** Whether a symbol row stands for the file itself. */
export const standsForFile = (s: string) =>
  `(${s}.key IN ('file','module') AND ${s}.kind IN (SELECT id FROM word WHERE text IN ('file','module')))`;
