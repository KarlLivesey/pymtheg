// SPDX-License-Identifier: MIT
/**
 * The files a live inventory read, by stat key and content hash, kept in
 * rebuildable storage so a warm start takes an unchanged file unread
 * (command-snapshot.ts `KnownFile`). A file whose key differs is read; a
 * missing, unreadable or malformed record means every file is read. Racy
 * keys ("") are not kept.
 */
import { randomUUID } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { KnownFile } from "./command-snapshot.js";

// Records of the first form can be of a file system whose change time tells
// nothing (`changeTimeTells`): they count for nothing.
const schema = "pymtheg.known-files/v2";
type Row = [
  path: string,
  stat: string,
  hash: string,
  utf16: 0 | 1,
  undecodable: 0 | 1,
];

export function loadKnownFiles(path: string): Map<string, KnownFile> {
  const known = new Map<string, KnownFile>();
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as {
      schema?: unknown;
      files?: unknown;
    };
    if (data.schema !== schema || !Array.isArray(data.files)) return known;
    for (const row of data.files as unknown[]) {
      if (
        !Array.isArray(row) ||
        row.length !== 5 ||
        typeof row[0] !== "string" ||
        typeof row[1] !== "string" ||
        !row[1] ||
        typeof row[2] !== "string" ||
        (row[3] !== 0 && row[3] !== 1) ||
        (row[4] !== 0 && row[4] !== 1)
      )
        return new Map();
      known.set(row[0], {
        stat: row[1],
        hash: row[2],
        utf16: row[3] === 1,
        undecodable: row[4] === 1,
      });
    }
  } catch {
    return new Map();
  }
  return known;
}

/**
 * Whether the change time of files beside this one says when they changed. FAT
 * gives the modification time for it, which a copy can set: there a file could
 * change and keep its key. This one's is set to an old time to see.
 */
function changeTimeTells(path: string): boolean {
  const old = new Date("2001-01-01T00:00:00Z");
  utimesSync(path, old, old);
  const { ctimeNs, mtimeNs } = lstatSync(path, { bigint: true });
  return ctimeNs > mtimeNs;
}

/** Replaces the record whole (a reader sees the old one or the new one), and
 * says whether it could. None is kept where a change can go unseen. */
export function saveKnownFiles(
  path: string,
  known: ReadonlyMap<string, KnownFile>,
): boolean {
  const files: Row[] = [];
  for (const [file, entry] of known)
    if (entry.stat)
      files.push([
        file,
        entry.stat,
        entry.hash,
        entry.utf16 ? 1 : 0,
        entry.undecodable ? 1 : 0,
      ]);
  const staged = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(staged, JSON.stringify({ schema, files }), { mode: 0o600 });
    if (changeTimeTells(staged)) {
      renameSync(staged, path);
      return true;
    }
    rmSync(path, { force: true });
    unlinkSync(staged);
    return false;
  } catch {
    // An optimisation only: without it the next start reads every file.
    try {
      unlinkSync(staged);
    } catch {
      // Not written.
    }
    return false;
  }
}
