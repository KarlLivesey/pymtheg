// SPDX-License-Identifier: MIT
import { lstatSync } from "node:fs";
/**
 * A file taken as unchanged by its stat, unread (the design folder's
 * manifest, #857; a warm graph capture). The key is its size, times and
 * inode: a write, rename or permission change changes one of them.
 *
 * A file changed within the same clock tick as its key was recorded would
 * keep its key, so a key recorded within `racyNs` of the file's
 * modification is not kept ("racy", as Git calls it): the file is read
 * again at the next check, until a later recording keeps its key.
 */
export interface FileTimes {
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  ino: bigint;
}

export const racyNs = 2_000_000_000n;

/** Joined, not concatenated: a key is kept per file (a folder's state, a
 * manifest), and concatenation leaves it a tree of pieces several times the
 * size of the one flat string `join` makes. */
export const statKey = (file: FileTimes): string =>
  [file.size, file.mtimeNs, file.ctimeNs, file.ino].join(":");

/** The key to keep for a file modified at `modifiedNs`, recorded now; "" when racy. */
export const settledKey = (
  key: string,
  modifiedNs: bigint,
  nowNs: bigint = BigInt(Date.now()) * 1_000_000n,
): string => (modifiedNs + racyNs >= nowNs ? "" : key);

/** Whether `key` is `statKey(file)`, found without writing the whole key: a
 * check of a large folder compares one per file. */
export function sameStatKey(key: string, file: FileTimes): boolean {
  let at = keyField(key, 0, file.size, false);
  if (at >= 0) at = keyField(key, at, file.mtimeNs, false);
  if (at >= 0) at = keyField(key, at, file.ctimeNs, false);
  if (at >= 0) at = keyField(key, at, file.ino, true);
  return at >= 0;
}
/** Where `key` goes on after `value`'s digits at `at` and the separator
 * after them (the key's end after the last); -1 when they are not there. */
function keyField(key: string, at: number, value: bigint, last: boolean) {
  const digits = String(value);
  if (!key.startsWith(digits, at)) return -1;
  const end = at + digits.length;
  if (last) return end === key.length ? end : -1;
  return key.charCodeAt(end) === 58 /* ":" */ ? end + 1 : -1;
}

/** A folder's identity (device and inode); null when it is not one. */
export function folderIdentity(path: string): string | null {
  try {
    const info = lstatSync(path, { bigint: true });
    return info.isDirectory() ? `${info.dev}:${info.ino}` : null;
  } catch {
    return null;
  }
}
