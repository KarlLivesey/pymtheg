// SPDX-License-Identifier: MIT
/** The design folder's files, as each file's digest. A file whose size,
 * times and inode match the manifest the store keeps of the folder it last
 * wrote or loaded is taken from that manifest, unread; only the others are
 * read. So a check of a large, unchanged folder costs a directory walk, not
 * a read of every file.
 *
 * A file changed within the same clock tick as its manifest entry was
 * recorded keeps no stat (shared/file-stat.ts): it is read and digested at
 * every check until a later save records it again. */
import { lstatSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import { settledKey, statKey } from "../shared/file-stat.js";
import { hash, hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import {
  designFolder,
  designFolderFiles,
  designStagingName,
} from "../storage/layout.js";
import { ArchitectureConflict } from "./import-merge.js";
import { architectureLimits } from "./limits.js";

/** One file of the folder: its digest, its stat key ("" when it must be
 * read at the next check) and, when asked for, its text. */
export interface FolderFile {
  digest: string;
  stat: string;
  modifiedNs: bigint;
  text?: string;
}
/** Relative path in the design folder → file. */
export type FolderState = Map<string, FolderFile>;
/** Relative path → digest and stat key, as the store keeps it. */
export type Manifest = Map<string, { digest: string; stat: string }>;

/** A manifest knowing no file: every file is read. */
export const noManifest = (): Manifest => new Map();

/** The paths the text form reads and writes. Any other file in the folder
 * is not the design's: it is never read, digested or removed. */
export const designPath = (path: string) =>
  Object.hasOwn(designFolderFiles, path) ||
  /^(documents|versions|links|history)\//.test(path) ||
  /^plan\/(document\.json|order|records\/[^/]+\.json)$/.test(path);

/** A file's digest. */
export const fileDigest = (text: string) => hash(text);

/** One digest of the whole folder, from each file's path and digest. */
export const folderDigest = (digests: Iterable<readonly [string, string]>) =>
  hashPartsOf([...digests].sort(([a], [b]) => compareText(a, b)).flat());

/** The folder's digest from its state. */
export const stateDigest = (state: FolderState) =>
  folderDigest([...state].map(([path, file]) => [path, file.digest] as const));

/** The folder's files, or null when there is none. Symbolic links are
 * refused, and sizes are checked before any file is read, so an oversized
 * file is refused rather than held in memory. With `withText` every file is
 * read and its text kept; otherwise a file the manifest knows unchanged is
 * not read. */
export function scanDesignFolder(
  root: string,
  manifest: Manifest,
  withText: boolean,
): FolderState | null {
  const files = designFiles(root, (path) => manifest.get(path), withText);
  return files && new Map(files);
}

/**
 * The folder's files one at a time, in the order of their paths
 * (`compareText`, as `folderDigest` orders them), or null when there is no
 * folder. `known` gives the manifest's entry for a path. Only one
 * directory's names are held at a time, so a check of a large folder keeps
 * no entry per file (`streamedDigest`).
 */
export function designFiles(
  root: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
  withText: boolean,
): Iterable<[string, FolderFile]> | null {
  const top = join(root, designFolder);
  try {
    lstatSync(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return walkFolder(root, top, known, withText);
}
function* walkFolder(
  root: string,
  top: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
  withText: boolean,
): Generator<[string, FolderFile]> {
  let total = 0;
  // Synchronous calls: a walk of thousands of files costs a few
  // milliseconds instead of a thread-pool round trip per file.
  // Each entry's path and folder-relative name are made from its parent's,
  // not by path arithmetic per file (a large plan is tens of thousands).
  // A directory's entries are taken in the order of the paths they lead
  // to: a directory's name sorts as the name followed by "/".
  function* walk(
    directory: string,
    prefix: string,
  ): Generator<[string, FolderFile]> {
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error(`${relative(root, directory)} must be a real directory`);
    const key = (entry: Dirent) =>
      entry.isDirectory() ? entry.name + "/" : entry.name;
    const entries = readdirSync(directory, { withFileTypes: true }).sort(
      (a, b) => compareText(key(a), key(b)),
    );
    for (const entry of entries) {
      const path = directory + sep + entry.name,
        name = prefix + entry.name;
      if (entry.isDirectory()) yield* walk(path, name + "/");
      // Only the writer's own staging files are skipped, never a document.
      else if (designStagingName.test(entry.name) || !designPath(name))
        continue;
      else {
        const file = lstatSync(path, { bigint: true });
        if (!file.isFile())
          throw Error(`${relative(root, path)} must be a regular file`);
        if (file.size > BigInt(architectureLimits.documentBytes))
          throw new ArchitectureConflict(
            `${relative(root, path)} is larger than the 16 MiB limit for a design file. Nothing was loaded; move it out of ${designFolder} and run the command again.`,
          );
        total += Number(file.size);
        if (total > architectureLimits.retainedBytes)
          throw new ArchitectureConflict(
            `${designFolder} holds more than the 512 MiB a design can retain. Nothing was loaded.`,
          );
        const stat = statKey(file);
        const held = known(name);
        if (!withText && held?.stat && held.stat === stat)
          yield [
            name,
            { digest: held.digest, stat, modifiedNs: file.mtimeNs },
          ];
        else {
          const text = readFileSync(path, "utf8");
          yield [
            name,
            {
              digest: fileDigest(text),
              stat,
              modifiedNs: file.mtimeNs,
              ...(withText ? { text } : {}),
            },
          ];
        }
      }
    }
  }
  yield* walk(top, "");
}

/** The folder's digest, as `stateDigest` of its scan gives it, and whether
 * it is blank (`blankState`), from its files one at a time: nothing is
 * kept per file. Null when there is no folder. */
export function streamedDigest(
  root: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
): { digest: string; blank: boolean } | null {
  const files = designFiles(root, known, false);
  if (!files) return null;
  let blank = true;
  const digest = hashPartsOf(
    (function* () {
      for (const [path, file] of files) {
        blank &&= blankFile(path, file.digest);
        yield path;
        yield file.digest;
      }
    })(),
  );
  return { digest, blank };
}

/** Only files init makes, as init makes them (or some of them, when init
 * stopped part way): a folder with no design in it. */
export const blankState = (state: FolderState) =>
  [...state].every(([path, file]) => blankFile(path, file.digest));
const blankFile = (path: string, digest: string) =>
  Object.hasOwn(designFolderFiles, path) &&
  digest === fileDigest(designFolderFiles[path as keyof typeof designFolderFiles]);

/** The manifest to keep for `state`, recorded now: an entry modified within
 * `racyNs` of now keeps no stat, so it is read again at the next check. */
export function manifestOf(
  state: FolderState,
  /** When the files were read (a scan's start): one modified within the
   * racy window before it keeps no key. */
  now: bigint = BigInt(Date.now()) * 1_000_000n,
): Manifest {
  return new Map(
    [...state].map(([path, file]) => [
      path,
      {
        digest: file.digest,
        stat: settledKey(file.stat, file.modifiedNs, now),
      },
    ]),
  );
}

const table =
  "CREATE TABLE IF NOT EXISTS design_text_files (path TEXT PRIMARY KEY, digest TEXT NOT NULL, stat TEXT NOT NULL)";

/** The store's manifest of the folder; empty when it keeps none. */
export function readManifest(db: Database): Manifest {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='design_text_files'")
      .get()
  )
    return new Map();
  return new Map(
    db
      .prepare("SELECT path, digest, stat FROM design_text_files")
      .all()
      .map((row) => [
        String(row.path),
        { digest: String(row.digest), stat: String(row.stat) },
      ]),
  );
}

/** Replaces the store's manifest with `next`, changing only the rows that
 * differ from `previous` (what the store held). Run inside the caller's
 * transaction. */
export function writeManifest(
  db: Database,
  previous: Manifest,
  next: Manifest,
) {
  db.exec(table);
  const put = db.prepare(
    "INSERT INTO design_text_files VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest, stat=excluded.stat",
  );
  const drop = db.prepare("DELETE FROM design_text_files WHERE path=?");
  for (const [path, entry] of next) {
    const held = previous.get(path);
    if (held?.digest !== entry.digest || held.stat !== entry.stat)
      put.run(path, entry.digest, entry.stat);
  }
  for (const path of previous.keys()) if (!next.has(path)) drop.run(path);
}

/** The folder's texts (every file read), or null when there is none. */
export function readFolderText(root: string): Map<string, string> | null {
  const state = scanDesignFolder(root, noManifest(), true);
  return state && new Map([...state].map(([path, f]) => [path, f.text!]));
}
