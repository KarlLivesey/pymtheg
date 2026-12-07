// SPDX-License-Identifier: MIT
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

export const statKey = (file: FileTimes): string =>
  `${file.size}:${file.mtimeNs}:${file.ctimeNs}:${file.ino}`;

/** The key to keep for a file modified at `modifiedNs`, recorded now; "" when racy. */
export const settledKey = (
  key: string,
  modifiedNs: bigint,
  nowNs: bigint = BigInt(Date.now()) * 1_000_000n,
): string => (modifiedNs + racyNs >= nowNs ? "" : key);
