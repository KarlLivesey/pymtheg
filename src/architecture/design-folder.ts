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
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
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
/** A file's digest and stat key, as the store keeps it. */
export interface ManifestEntry {
  digest: string;
  stat: string;
}
/** Relative path → entry. */
export type Manifest = Map<string, ManifestEntry>;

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

/** One digest of the whole folder: the sum, modulo 2^256, of a hash of
 * each file's path and digest. A sum does not depend on order, so a save
 * changes it by the files it writes or removes (`changedDigest`), without
 * hashing every file again. It detects change between states Pymtheg
 * writes and reads; it is not a security boundary (files can be chosen to
 * give two folders one sum). */
export const folderDigest = (digests: Iterable<readonly [string, string]>) => {
  let sum = 0n;
  for (const [path, digest] of digests) sum += entryValue(path, digest);
  return asDigest(sum);
};
const sumForm = "sum:",
  modulus = 1n << 256n;
/** Whether `digest` is a folder digest in this form. */
export const isFolderDigest = (digest: string) => digest.startsWith(sumForm);
const entryValue = (path: string, digest: string) =>
  BigInt("0x" + hashPartsOf([path, digest]));
const asDigest = (sum: bigint) =>
  sumForm + (((sum % modulus) + modulus) % modulus).toString(16);

/** `digest`, a folder's, after each change: a file's path, its digest
 * before and its digest after (undefined: no file). */
export function changedDigest(
  digest: string,
  changes: Iterable<readonly [string, string | undefined, string | undefined]>,
) {
  let sum = BigInt("0x" + digest.slice(sumForm.length));
  for (const [path, before, after] of changes) {
    if (before !== undefined) sum -= entryValue(path, before);
    if (after !== undefined) sum += entryValue(path, after);
  }
  return asDigest(sum);
}

/** Whether `held`, a folder digest a store keeps, is the digest of
 * `digests`: in this form, or in the one stores kept before it (one hash
 * of the sorted entries). */
export function holdsDigest(
  held: string | undefined,
  digests: Iterable<readonly [string, string]>,
) {
  if (held === undefined) return false;
  if (held.startsWith(sumForm)) return folderDigest(digests) === held;
  return (
    hashPartsOf([...digests].sort(([a], [b]) => compareText(a, b)).flat()) ===
    held
  );
}

const entriesOf = (state: FolderState) =>
  [...state].map(([path, file]) => [path, file.digest] as const);
/** The folder's digest from its state. */
export const stateDigest = (state: FolderState) =>
  folderDigest(entriesOf(state));
/** `holdsDigest` of a folder state. */
export const holdsState = (held: string | undefined, state: FolderState) =>
  holdsDigest(held, entriesOf(state));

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
  const top = join(root, designFolder);
  try {
    lstatSync(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const files: FolderState = new Map();
  let total = 0;
  // Synchronous calls: a walk of thousands of files costs a few
  // milliseconds instead of a thread-pool round trip per file.
  // Each entry's path and folder-relative name are made from its parent's,
  // not by path arithmetic per file (a large plan is tens of thousands).
  const walk = (directory: string, prefix: string) => {
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error(`${relative(root, directory)} must be a real directory`);
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = directory + sep + entry.name,
        name = prefix + entry.name;
      if (entry.isDirectory()) walk(path, name + "/");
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
        const known = manifest.get(name);
        if (!withText && known?.stat && known.stat === stat)
          files.set(name, {
            digest: known.digest,
            stat,
            modifiedNs: file.mtimeNs,
          });
        else {
          const text = readFileSync(path, "utf8");
          files.set(name, {
            digest: fileDigest(text),
            stat,
            modifiedNs: file.mtimeNs,
            ...(withText ? { text } : {}),
          });
        }
      }
    }
  };
  walk(top, "");
  return files;
}

/** Only files init makes, as init makes them (or some of them, when init
 * stopped part way): a folder with no design in it. */
export const blankState = (state: FolderState) =>
  [...state].every(
    ([path, file]) =>
      Object.hasOwn(designFolderFiles, path) &&
      file.digest ===
        fileDigest(designFolderFiles[path as keyof typeof designFolderFiles]),
  );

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

/** The meta row naming the store's manifest: every manifest write sets a
 * new token in its transaction. */
const manifestToken = "design-text-manifest";
/** The meta row holding the folder digest the store holds (design-marks.ts
 * `written`). */
export const heldDigestMark = "design-text";
/** The manifest each database last read or wrote here, with the token and
 * folder digest the store held with it: the store still holds it while its
 * meta rows hold both. A write by another connection or process of this
 * release sets another token; one of an older release, which keeps no
 * token, sets another digest when it writes or loads another folder (it
 * may change only stat keys, which are checked against the files anyway);
 * a write rolled back leaves the rows before, which this one does not
 * hold. */
const heldManifests = new WeakMap<
  Database,
  { token: string; digest: string; manifest: Manifest; wrote: boolean }
>();
const marksOf = (db: Database) => {
  const marks = new Map(
    db
      .prepare("SELECT key, value FROM meta WHERE key IN (?,?)")
      .all(manifestToken, heldDigestMark)
      .map((row) => [String(row.key), String(row.value)]),
  );
  return { token: marks.get(manifestToken), digest: marks.get(heldDigestMark) };
};
const heldNow = (db: Database) => {
  const held = heldManifests.get(db),
    now = marksOf(db);
  return held && held.token === now.token && held.digest === now.digest
    ? held
    : undefined;
};

/** The store's manifest of the folder; empty when it keeps none. Read from
 * the store unless this database last read or wrote the one it holds. The
 * map is shared: callers do not change it. */
export function readManifest(db: Database): Manifest {
  const held = heldNow(db);
  if (held) return held.manifest;
  const { token, digest } = marksOf(db);
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='design_text_files'")
      .get()
  )
    return new Map();
  const manifest: Manifest = new Map(
    db
      .prepare("SELECT path, digest, stat FROM design_text_files")
      .all()
      .map((row) => [
        String(row.path),
        { digest: String(row.digest), stat: String(row.stat) },
      ]),
  );
  if (token !== undefined && digest !== undefined)
    heldManifests.set(db, { token, digest, manifest, wrote: false });
  return manifest;
}

/** Whether `manifest` is the one the store holds and this database wrote
 * it: then it is the folder the store's digest was written with, in the
 * same transaction (every manifest write sets the digest with it). */
export function wroteManifest(db: Database, manifest: Manifest) {
  const held = heldNow(db);
  return held?.wrote === true && held.manifest === manifest;
}

/** Replaces the store's manifest with `next`, changing only the rows that
 * differ from `previous` (what the store held). Run inside the caller's
 * transaction. */
export function writeManifest(
  db: Database,
  previous: Manifest,
  next: Manifest,
  /** The folder digest the store holds with it. */
  digest: string,
) {
  const changes = new Map<string, ManifestEntry | null>();
  for (const [path, entry] of next) {
    const held = previous.get(path);
    if (held?.digest !== entry.digest || held.stat !== entry.stat)
      changes.set(path, entry);
  }
  for (const path of previous.keys())
    if (!next.has(path)) changes.set(path, null);
  writeManifestChanges(db, next, changes, digest);
}

/** Changes the store's manifest to `next` by `changes`: each path's entry,
 * or null when it has none now. Run inside the caller's transaction. */
export function writeManifestChanges(
  db: Database,
  next: Manifest,
  changes: ReadonlyMap<string, ManifestEntry | null>,
  /** The folder digest the store holds with it. */
  digest: string,
) {
  db.exec(table);
  const put = db.prepare(
    "INSERT INTO design_text_files VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET digest=excluded.digest, stat=excluded.stat",
  );
  const drop = db.prepare("DELETE FROM design_text_files WHERE path=?");
  for (const [path, entry] of changes)
    if (entry) put.run(path, entry.digest, entry.stat);
    else drop.run(path);
  const token = randomUUID();
  db.prepare(
    "INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(manifestToken, token);
  heldManifests.set(db, { token, digest, manifest: next, wrote: true });
}

/** The folder's texts (every file read), or null when there is none. */
export function readFolderText(root: string): Map<string, string> | null {
  const state = scanDesignFolder(root, noManifest(), true);
  return state && new Map([...state].map(([path, f]) => [path, f.text!]));
}
