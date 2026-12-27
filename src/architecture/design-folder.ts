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
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readdirSync,
  readFileSync,
  type BigIntStats,
  type Dirent,
} from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { join, relative, sep } from "node:path";
import type { DatabaseSync as Database } from "node:sqlite";
import { sameStatKey, settledKey, statKey } from "../shared/file-stat.js";
import { hash, hashPairsOf, hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { decodeUtf8 } from "../shared/text.js";
import {
  designFolder,
  designFolderFiles,
  designStagingName,
} from "../storage/layout.js";
import { formatFile, refuseLaterFormat } from "./design-format.js";
import { ArchitectureConflict } from "./import-merge.js";
import { architectureLimits } from "./limits.js";

/** One file of the folder: its digest, its stat key ("" when it must be
 * read at the next check) and, when asked for, its text. */
export interface FolderFile {
  digest: string;
  stat: string;
  modifiedNs: bigint;
  text?: string | undefined;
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

/** The folders a check's walks read (by path in the design folder, "" for
 * the folder itself), collected for the check that asks (design-vouch.ts). */
export const walkedFolders = new AsyncLocalStorage<Set<string>>();

/** A manifest knowing no file: every file is read. */
export const noManifest = (): Manifest => new Map();

/** The paths the text form reads and writes. Any other file in the folder
 * is not the design's: it is never read, digested or removed. */
export const designPath = (path: string) =>
  path === formatFile ||
  Object.hasOwn(designFolderFiles, path) ||
  /^(documents|versions|links|history)\//.test(path) ||
  /^plan\/(document\.json|order|records\/[^/]+\.json)$/.test(path);

/** A file's digest. */
export const fileDigest = (text: string) => hash(text);

/** One digest of the whole folder, from each file's path and digest. Every
 * release computes and compares it in this form. */
export const folderDigest = (digests: Iterable<readonly [string, string]>) =>
  hashPairsOf([...digests].sort(([a], [b]) => compareText(a, b)));

/** The folder's digest from its state. A scan's state holds its paths in
 * that order already (`designFiles`): it is then hashed as it stands, with
 * no list of its digests made. */
export function stateDigest(state: FolderState): string {
  let last: string | undefined;
  for (const path of state.keys()) {
    if (last !== undefined && compareText(last, path) >= 0)
      return folderDigest(
        Array.from(state, ([path, file]) => [path, file.digest] as const),
      );
    last = path;
  }
  return hashPairsOf(digestsOf(state));
}
function* digestsOf(state: FolderState): Generator<[string, string]> {
  for (const [path, file] of state) yield [path, file.digest];
}

/** Whether a store holding the folder digest `held` holds the folder
 * `state`. With `manifest`, the store's manifest written with `held`
 * (`manifestOfHeldDigest`), they are compared file by file, which needs
 * no digest of the whole folder; otherwise by digest. */
export function holdsFolder(
  held: string | undefined,
  manifest: Manifest | null,
  state: FolderState,
) {
  if (held === undefined) return false;
  if (!manifest) return stateDigest(state) === held;
  if (manifest.size !== state.size) return false;
  for (const [path, file] of state)
    if (manifest.get(path)?.digest !== file.digest) return false;
  return true;
}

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
 * no entry per file (`streamedDigest`). Use "strict" for a handoff so invalid
 * UTF-8 cannot hide a difference behind replacement characters. A folder of a
 * later release is refused before any other file is read (design-format.ts).
 */
export function designFiles(
  root: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
  withText: boolean | "strict",
): Iterable<[string, FolderFile]> | null {
  const top = join(root, designFolder);
  try {
    lstatSync(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  refuseLaterDesign(root);
  return walkFolder(root, top, known, withText);
}
/** Refuses a design folder that a later release wrote. Whoever changes a file
 * in it asks this first, and changes nothing where it throws: the design lock
 * does for what holds it, `toChange` for talk, and `init`. */
export function refuseLaterDesign(root: string): void {
  const format = join(root, designFolder, formatFile);
  if (lstatSync(format, { throwIfNoEntry: false }))
    refuseLaterFormat(readDesignFile(format));
}
function* walkFolder(
  root: string,
  top: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
  withText: boolean | "strict",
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
    walkedFolders.getStore()?.add(prefix.slice(0, -1));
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
      else if (
        name === formatFile ||
        designStagingName.test(entry.name) ||
        !designPath(name)
      )
        continue;
      else {
        const notRegular = () =>
          Error(`${relative(root, path)} must be a regular file`);
        // Refused before any file is read: not a regular file, too large,
        // or past what a design can retain.
        const checked = (file: BigIntStats) => {
          if (!file.isFile()) throw notRegular();
          if (file.size > BigInt(architectureLimits.documentBytes))
            throw new ArchitectureConflict(
              `${relative(root, path)} is larger than the 16 MiB limit for a design file. Nothing was loaded; move it out of ${designFolder} and run the command again.`,
            );
          total += Number(file.size);
          if (total > architectureLimits.designBytes)
            throw new ArchitectureConflict(
              `${designFolder} holds more than the 512 MiB a design can retain. Nothing was loaded.`,
            );
          return file;
        };
        if (withText) {
          // Every file is read: each is opened once and its stat taken from
          // the open file (for a regular file, what lstat gives), one path
          // lookup instead of two. Its entry's type is checked first, so
          // nothing but a regular file is opened.
          if (!entry.isFile()) throw notRegular();
          const { file, text } = readOpened(
            path,
            checked,
            notRegular,
            withText === "strict",
          );
          yield [
            name,
            {
              digest: fileDigest(text),
              stat: statKey(file),
              modifiedNs: file.mtimeNs,
              text,
            },
          ];
          continue;
        }
        const file = checked(lstatSync(path, { bigint: true }));
        const stat = statKey(file);
        const held = known(name);
        if (held?.stat && held.stat === stat)
          yield [name, { digest: held.digest, stat, modifiedNs: file.mtimeNs }];
        else {
          const text = readFileSync(path, "utf8");
          yield [
            name,
            { digest: fileDigest(text), stat, modifiedNs: file.mtimeNs },
          ];
        }
      }
    }
  }
  yield* walk(top, "");
}

/** Opened without following a link, and without waiting on a pipe, where
 * the platform allows: a file put in place of the listed one is refused as
 * lstat would have refused it. */
const readFlags =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);
/** A design file's text, read as the scan reads it: one no-follow,
 * non-blocking open of a regular file within the size limit; anything else
 * is refused. */
export function readDesignFile(path: string): string {
  const notRegular = () => Error(`${path} must be a regular file`);
  return readOpened(
    path,
    (file) => {
      if (
        !file.isFile() ||
        file.size > BigInt(architectureLimits.documentBytes)
      )
        throw notRegular();
      return file;
    },
    notRegular,
  ).text;
}

/** A file's stat (`checked` before it is read) and text, from one open. */
function readOpened(
  path: string,
  checked: (file: BigIntStats) => BigIntStats,
  notRegular: () => Error,
  strict = false,
): { file: BigIntStats; text: string } {
  let fd: number;
  try {
    fd = openSync(path, readFlags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A link where the file was listed (ELOOP; EMLINK on some systems).
    if (code === "ELOOP" || code === "EMLINK") throw notRegular();
    throw error;
  }
  try {
    const file = checked(fstatSync(fd, { bigint: true }));
    const text = strict
      ? decodeUtf8(readFileSync(fd), path)
      : readFileSync(fd, "utf8");
    return { file, text };
  } finally {
    closeSync(fd);
  }
}

/** The folder's digest, as `stateDigest` of its scan gives it (only when
 * `withDigest`), whether it is blank (`blankState`), how many files it
 * holds and how many of them `known` gives with the same digest (for
 * `holdsFolder`'s file-by-file comparison), from its files one at a time:
 * nothing is kept per file. Null when there is no folder. */
export function streamedDigest(
  root: string,
  known: (path: string) => { digest: string; stat: string } | undefined,
  withDigest = true,
  /** Each file as it is met, with the entry `known` gave for it. */
  seen?: (
    path: string,
    file: FolderFile,
    entry: { digest: string; stat: string } | undefined,
  ) => void,
): {
  digest: string | undefined;
  blank: boolean;
  files: number;
  known: number;
} | null {
  let entry: { digest: string; stat: string } | undefined;
  const files = designFiles(root, (path) => (entry = known(path)), false);
  if (!files) return null;
  let blank = true,
    count = 0,
    same = 0;
  const parts = (function* () {
    for (const [path, file] of files) {
      blank &&= blankFile(path, file.digest);
      count++;
      if (entry?.digest === file.digest) same++;
      seen?.(path, file, entry);
      yield path;
      yield file.digest;
    }
  })();
  let digest: string | undefined;
  if (withDigest) digest = hashPartsOf(parts);
  else for (const part of parts) void part;
  return { digest, blank, files: count, known: same };
}

/** Whether the folder is blank (`blankState`), from its files in order up
 * to the first that is not: only the folder as init leaves it is read
 * whole. Null when there is no folder. */
export function blankFolder(root: string): boolean | null {
  const files = designFiles(root, () => undefined, false);
  if (!files) return null;
  for (const [path, file] of files)
    if (!blankFile(path, file.digest)) return false;
  return true;
}

/**
 * The folder checked against the manifest the store keeps of it, `rows`
 * (each path and stat key) in path order, as `streamedDigest` checks it but
 * with nothing held per file or per directory, nor any directory's names
 * sorted: each row's file is looked at by its path, and read, its digest
 * compared with the row's (`digestOf`), only when its stat key is not the
 * row's;
 * the folder's design files are listed a directory a few entries at a time,
 * each name as the directory spells it a row's path (`listed`, asked of a
 * batch of names at a time). The folder
 * holds the manifest's files when every row's file has the row's digest
 * and there are as many files as rows. Null when there is no folder. Throws
 * at a name no row has (a new file, or a name respelled where the old
 * spelling still opens it), at a symbolic link anywhere in the folder (a
 * path looked at through one is not the walk's), at a file a walk refuses
 * and at any error, so that the caller's walk in order decides.
 */
export function heldFolderCheck(
  root: string,
  rows: Iterable<readonly [string, string]>,
  /** A row's digest, by its path. */
  digestOf: (path: string) => string | undefined,
  /** Whether every one of `paths` is a row's path. */
  listed: (paths: readonly string[]) => boolean,
  /** Each file whose stat key is not its row's, with its row. */
  seen?: (
    path: string,
    file: FolderFile,
    entry: { digest: string; stat: string },
  ) => void,
): { blank: boolean; files: number; rows: number; known: number } | null {
  const top = join(root, designFolder);
  try {
    lstatSync(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  // A folder left to a walk in path order.
  const inOrder = () => Error("Left to a walk in path order");
  let files = 0;
  const batch: string[] = [];
  const asked = () => {
    if (batch.length && !listed(batch)) throw inOrder();
    batch.length = 0;
  };
  for (const name of designFileNames(top, "", inOrder)) {
    batch.push(name);
    if (batch.length >= 1024) asked();
    files++;
  }
  asked();
  let total = 0,
    blank = true,
    manifestRows = 0,
    known = 0;
  const base = top + sep,
    largest = BigInt(architectureLimits.documentBytes);
  for (const [path, stat] of rows) {
    manifestRows++;
    let file;
    try {
      file = lstatSync(base + path, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    total += Number(file.size);
    if (
      !file.isFile() ||
      file.size > largest ||
      total > architectureLimits.designBytes
    )
      throw inOrder();
    // Only a file init makes can leave the folder blank.
    const initFile = Object.hasOwn(designFolderFiles, path);
    // The key is written only for a file whose row it does not match.
    if (stat && sameStatKey(stat, file)) {
      known++;
      if (blank) blank = initFile && blankFile(path, digestOf(path)!);
      continue;
    }
    const digest = digestOf(path)!,
      now = fileDigest(readFileSync(base + path, "utf8"));
    if (now === digest) known++;
    if (blank) blank = initFile && blankFile(path, now);
    seen?.(
      path,
      { digest: now, stat: statKey(file), modifiedNs: file.mtimeNs },
      { digest, stat },
    );
  }
  return { blank: blank && known === files, files, rows: manifestRows, known };
}

/** Each design file under `directory` (`prefix`: its path in the folder,
 * "" or ending in "/"), by its path in the folder, as the directory lists
 * it: one entry at a time, with no directory's names held or sorted.
 * Throws `odd()` at an entry a walk in path order decides on
 * (`designFiles`): a directory that is a link, or anything but a directory
 * or a regular file. */
function* designFileNames(
  directory: string,
  prefix: string,
  odd: () => Error,
): Generator<string> {
  const info = lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw odd();
  walkedFolders.getStore()?.add(prefix.slice(0, -1));
  const entries = opendirSync(directory);
  try {
    for (let entry; (entry = entries.readSync()); ) {
      const name = prefix + entry.name;
      if (entry.isDirectory())
        yield* designFileNames(directory + sep + entry.name, name + "/", odd);
      else if (!entry.isFile()) throw odd();
      else if (!designStagingName.test(entry.name) && designPath(name))
        yield name;
    }
  } finally {
    entries.closeSync();
  }
}

/** A digest of a folder's files' paths and stat keys that is the same
 * however a walk meets them: the files counted, and each file's path and
 * key hashed into two 32-bit lanes (FNV-1a, and a multiply-xorshift),
 * summed per lane. A file added, removed, or with its path or key changed
 * in characters of the same length always changes it (each step of either
 * hash is one-to-one); any other change leaves it equal with a chance near
 * 2^-64. Fast enough to take per file as the folder is read: it is the
 * check a stat key already is, not a defence against a crafted folder. */
interface StatsSum {
  files: number;
  a: number;
  b: number;
}
function addStats(sum: StatsSum, path: string, stat: string) {
  let a = 0x811c9dc5,
    b = 0x9747b28c;
  for (const text of [path, "\u0000", stat])
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b ^ code, 0x5bd1e995);
      b ^= b >>> 15;
    }
  sum.files++;
  sum.a = (sum.a + a) >>> 0;
  sum.b = (sum.b + b) >>> 0;
}
const statsText = (sum: StatsSum) =>
  `${sum.files}:${sum.a.toString(16)}:${sum.b.toString(16)}`;

/** The digest of the paths and stat keys (`StatsSum`) of a folder as read
 * (`designFiles`), the read having begun at `readAt`; null when a file was
 * modified within `racyNs` before it, or after: its key does not prove it
 * unchanged since (`settledKey`). */
export function stateStats(state: FolderState, readAt: bigint): string | null {
  const sum: StatsSum = { files: 0, a: 0, b: 0 };
  for (const [path, file] of state) {
    if (settledKey(file.stat, file.modifiedNs, readAt) === "") return null;
    addStats(sum, path, file.stat);
  }
  return statsText(sum);
}

/** `stateStats` of `root`'s design folder as it is now, from a stat of each
 * file and no read, one directory entry at a time (`designFileNames`).
 * Null with no folder too, and once `stopped` holds. Throws at a folder a
 * walk in path order decides on. It lets this thread's other work run
 * every `filesPerTurn` files: it is a check alongside a load
 * (design-vouch.ts), dated at its start, which any change it meets fails;
 * a foreground check never yields (its folder must be one moment's). */
export async function folderStats(
  root: string,
  stopped: () => boolean = () => false,
): Promise<string | null> {
  const now = BigInt(Date.now()) * 1_000_000n;
  const top = join(root, designFolder);
  try {
    lstatSync(top);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const odd = () => Error("Left to a walk in path order");
  const base = top + sep,
    sum: StatsSum = { files: 0, a: 0, b: 0 };
  let racy = false;
  for (const path of designFileNames(top, "", odd)) {
    const file = lstatSync(base + path, { bigint: true });
    if (!file.isFile()) throw odd();
    const stat = statKey(file);
    racy ||= settledKey(stat, file.mtimeNs, now) === "";
    addStats(sum, path, stat);
    if (sum.files % filesPerTurn === 0) {
      await new Promise((resolve) => setImmediate(resolve));
      if (stopped()) return null;
    }
  }
  return racy ? null : statsText(sum);
}
/** About 2 ms of a stat walk at 100k records. */
const filesPerTurn = 256;

/** Only files init makes, as init makes them (or some of them, when init
 * stopped part way): a folder with no design in it. */
export const blankState = (state: FolderState) =>
  [...state].every(([path, file]) => blankFile(path, file.digest));
const blankFile = (path: string, digest: string) =>
  Object.hasOwn(designFolderFiles, path) &&
  digest ===
    fileDigest(designFolderFiles[path as keyof typeof designFolderFiles]);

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

/** The meta row naming the folder digest the store's manifest was last
 * written with, in the same transaction. */
const manifestMark = "design-text-manifest";
/** The meta row holding the folder digest the store holds (design-marks.ts
 * `written`). */
export const heldDigestMark = "design-text";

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

/** Whether the store's manifest was written with the folder digest it
 * holds, in the same transaction: then the manifest is that folder. A
 * writer of an older release keeps no such row, and changes the digest
 * when it writes or loads another folder. */
export function manifestOfHeldDigest(db: Database) {
  const marks = new Map(
    db
      .prepare("SELECT key, value FROM meta WHERE key IN (?,?)")
      .all(manifestMark, heldDigestMark)
      .map((row) => [String(row.key), String(row.value)]),
  );
  return (
    marks.has(manifestMark) &&
    marks.get(manifestMark) === marks.get(heldDigestMark)
  );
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
  writeManifestChanges(db, changes, digest);
}

/** Changes the store's manifest by `changes`: each path's entry, or null
 * when it has none now; `digest` is the folder digest the store holds with
 * it. Run inside the caller's transaction. */
export function writeManifestChanges(
  db: Database,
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
  db.prepare(
    "INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(manifestMark, digest);
}

/** A folder's files and their digests, looked up and walked by prefix as
 * needed rather than held whole: from the store's manifest
 * (`manifestDigests`) or from a map (`mapDigests`). */
export interface FolderDigests {
  get(path: string): string | undefined;
  has(path: string): boolean;
  /** The paths starting with `prefix` (every path for ""), with their
   * digests, in path order (`compareText`). */
  under(prefix: string): Iterable<[string, string]>;
}

/** `FolderDigests` of a folder held whole. */
export function mapDigests(map: ReadonlyMap<string, string>): FolderDigests {
  return {
    get: (path) => map.get(path),
    has: (path) => map.has(path),
    under: (prefix) =>
      [...map]
        .filter(([path]) => path.startsWith(prefix))
        .sort(([a], [b]) => compareText(a, b)),
  };
}

/** `FolderDigests` of the folder the store's manifest holds, read a row at
 * a time. Rows come in the store's order (by bytes), which differs from
 * `compareText` only for paths with characters past U+FFFF: a walk meeting
 * one out of order throws `FolderOrder`, for its caller to read the folder
 * whole. */
export function manifestDigests(db: Database): FolderDigests {
  const has = !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='design_text_files'")
    .get();
  const one =
    has && db.prepare("SELECT digest FROM design_text_files WHERE path = ?");
  const range =
    has &&
    db.prepare(
      "SELECT path, digest FROM design_text_files WHERE path >= ? AND path < ? ORDER BY path",
    );
  if (range) range.setReturnArrays(true);
  return {
    get: (path) => {
      const row = one ? one.get(path) : undefined;
      return row ? String(row.digest) : undefined;
    },
    has: (path) => !!(one && one.get(path)),
    under: function* (prefix) {
      if (!range) return;
      // Past every path starting with `prefix`: its last character's
      // successor ("plan/" → "plan0"); every path for "".
      const end = prefix
        ? prefix.slice(0, -1) +
          String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
        : "\u{10ffff}\u{10ffff}";
      let last: string | undefined;
      // Each row as SQLite gives it: an array of its two text columns.
      for (const row of range.iterate(prefix, end) as Iterable<
        [string, string]
      >) {
        if (last !== undefined && compareText(last, row[0]) >= 0)
          throw new FolderOrder();
        last = row[0];
        yield row;
      }
    },
  };
}

/** Each file of the manifest in `compareText` order with the digest of the
 * store's own text of it where it is kept in its author's form (the
 * `design_text_own` entries, design-own.ts), else null: one walk of the
 * manifest gives both the folder and the folder as the store would write
 * it. Throws `FolderOrder` as `manifestDigests`' walk does. */
export function* manifestWithOwn(
  db: Database,
): Generator<readonly [string, string, string | null]> {
  const rows = db.prepare(
    "SELECT f.path, f.digest, o.digest FROM design_text_files AS f LEFT JOIN design_text_own AS o ON o.path = f.path ORDER BY f.path",
  );
  rows.setReturnArrays(true);
  let last: string | undefined;
  for (const row of rows.iterate() as Iterable<
    [string, string, string | null]
  >) {
    if (last !== undefined && compareText(last, row[0]) >= 0)
      throw new FolderOrder();
    last = row[0];
    yield row;
  }
}

/** A walk of the manifest met paths out of `compareText` order (characters
 * past U+FFFF). */
export class FolderOrder extends Error {}

/** The folder's texts (every file read), or null when there is none. */
export function readFolderText(root: string): Map<string, string> | null {
  const state = scanDesignFolder(root, noManifest(), true);
  return state && new Map([...state].map(([path, f]) => [path, f.text!]));
}
