// SPDX-License-Identifier: MIT
/** Whether the store holds the design folder as it is, and which files differ.
 * Reads the folder and the store's marks (design-marks.ts), without a lock;
 * writes nothing but the stat keys a write's check keeps, so that the next one
 * need not read those files again. Holds no state. */
import { lstat } from "node:fs/promises";
import { settledKey } from "../shared/file-stat.js";
import { compareText } from "../shared/order.js";
import { openDatabase, storagePath } from "../storage/local.js";
import {
  beginImmediate,
  rolledBack,
  withWriteLock,
} from "../storage/write-lock.js";
import {
  type FolderFile,
  type FolderState,
  blankFolder,
  blankState,
  heldFolderCheck,
  holdsFolder,
  manifestOf,
  manifestOfHeldDigest,
  readManifest,
  stateDigest,
  streamedDigest,
  writeManifest,
  writeManifestChanges,
} from "./design-folder.js";
import { withDesignLock } from "./design-lock.js";
import {
  dirty,
  heldRule,
  loadRule,
  loading,
  writing,
  written,
} from "./design-marks.js";

export async function storeExists(root: string) {
  try {
    return (await lstat(storagePath(root, "planning"))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * The quick check: the folder's digest streamed with each file's manifest
 * entry looked up in the store as it is met, so a large folder costs a walk
 * and no entry per file. "none" or "current" as `loadDesignText` decides
 * them from a scan; undefined when the folder must be loaded. A write's
 * check (`keepFrom`, when its scan started) also gives the stat keys to
 * keep: each file whose settled key (`settledKey`, the racy window) is not
 * its manifest row's, with the folder digest the store held.
 */
export async function readCheck(
  root: string,
  keepFrom?: bigint,
): Promise<{
  result: "none" | "current" | undefined;
  /** When the manifest decided the folder, file by file, and it holds the
   * manifest's files and no others: the files whose digest is not their
   * row's, as the stat pass found them. Null otherwise. */
  changes: Map<string, FolderFile> | null;
  /** The manifest was written with the held digest (`manifestOfHeldDigest`). */
  manifestHeld: boolean;
  held: string | undefined;
  keys: Map<string, { digest: string; stat: string }>;
  /** What of the store the check read (its marks, rule and manifest's
   * form), to tell whether a writer changed it since (`storeKeyOf`). */
  store: string | null;
}> {
  const keys = new Map<string, { digest: string; stat: string }>();
  let db: ReturnType<typeof openDatabase> | undefined;
  let marks: Map<string, string> | undefined;
  let rows: ReturnType<ReturnType<typeof openDatabase>["prepare"]> | undefined;
  let manifestHeld = false;
  let rule: string | undefined;
  try {
    if (await storeExists(root)) {
      db = openDatabase(storagePath(root, "planning"), { readOnly: true });
      marks = storeMarks(db);
      rule = ruleOf(db);
      manifestHeld = manifestOfHeldDigest(db);
      if (
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE name='design_text_files'")
          .get()
      ) {
        // A folder's own files (not its subfolders'), by one range read,
        // each row as an array.
        rows = db.prepare(
          "SELECT path, digest, stat FROM design_text_files WHERE path >= ? AND path < ? AND instr(substr(path, length(?) + 1), '/') = 0 ORDER BY path",
        );
        rows.setReturnArrays(true);
      }
    }
  } catch {
    // Read as no store, as `storeView` does.
    marks = rows = undefined;
    manifestHeld = false;
  }
  const changes = new Map<string, FolderFile>();
  let changesKnown = false,
    tooMany = false;
  const store =
    marks === undefined ? null : storeKey(marks, rule, manifestHeld);
  const answer = (result: "none" | "current" | undefined) => ({
    result,
    store,
    changes: changesKnown ? changes : null,
    manifestHeld,
    held: marks?.size === 1 ? marks.get(written) : undefined,
    keys,
  });
  try {
    // Without a folder digest the store holds (no store yet, say), or with
    // one held under an earlier load rule (loaded again: `reconcile`), the
    // folder is loaded unless it is blank: that is all a walk could decide,
    // and it stops at the first file that is not blank.
    const held = marks?.size === 1 ? marks.get(written) : undefined;
    if (held === undefined || rule !== loadRule) {
      const blank = blankFolder(root);
      return answer(
        !marks?.has(writing) &&
          (blank === null || (blank && marks?.get(written) === undefined))
          ? "none"
          : undefined,
      );
    }
    // With the manifest written with the held digest, the check compares
    // file by file and needs no order: each row's file is looked at by its
    // path and each file the folder lists looked up as a row
    // (`heldFolderCheck`), nothing held per file or per directory. A folder it leaves to a walk in order is
    // walked in order, so what is refused is what that walk refuses.
    const seen = (
      path: string,
      file: FolderFile,
      entry: { digest: string; stat: string } | undefined,
    ) => {
      // A few changed files are kept, for a contained edit; past that the
      // folder is loaded whole, as always, and none are held.
      if (entry && entry.digest !== file.digest)
        if (changes.size < containedChanges) changes.set(path, file);
        else tooMany = true;
      if (keepFrom === undefined) return;
      const stat = settledKey(file.stat, file.modifiedNs, keepFrom);
      if (stat && entry?.stat !== stat)
        keys.set(path, { digest: file.digest, stat });
    };
    let folder: ReturnType<typeof streamedDigest> | undefined;
    if (manifestHeld && rows)
      try {
        const all = db!.prepare(
          "SELECT path, stat FROM design_text_files ORDER BY path",
        );
        all.setReturnArrays(true);
        const digest = db!.prepare(
          "SELECT digest FROM design_text_files WHERE path = ?",
        );
        const unlisted = db!.prepare(
          "SELECT count(*) AS n FROM json_each(?) AS j WHERE NOT EXISTS (SELECT 1 FROM design_text_files WHERE path = j.value)",
        );
        const check = heldFolderCheck(
          root,
          all.iterate() as Iterable<[string, string]>,
          (path) => {
            const row = digest.get(path);
            return row && String(row.digest);
          },
          (paths) => Number(unlisted.get(JSON.stringify(paths))?.n) === 0,
          seen,
        );
        folder = check && {
          digest: undefined,
          blank: check.blank,
          files: check.files,
          known: check.known,
        };
        changesKnown =
          !!check &&
          !tooMany &&
          check.files === check.rows &&
          check.known + changes.size === check.files;
      } catch {
        // Any fault is the walk in order's to report, as it reports it.
        keys.clear();
      }
    if (!changesKnown) changes.clear();
    // Otherwise the manifest of the folder the walk is in, read in path
    // order beside the walk's own (it meets a folder's files together, in
    // path order): nothing is held per file. A row the two orders disagree
    // on (byte and code-unit order differ only past U+FFFF) is passed over,
    // and its file read and digested, as a file the manifest does not know
    // is. The folder's digest is made only when the manifest does not
    // decide.
    type Row = [string, string, string];
    let folderOf: string | undefined;
    let one: ReturnType<ReturnType<typeof openDatabase>["prepare"]> | undefined;
    let cursor: Iterator<Row> | undefined;
    let row: Row | undefined;
    const advance = () => {
      const next = cursor!.next();
      return next.done ? undefined : next.value;
    };
    if (folder === undefined)
      folder = streamedDigest(
        root,
        (path) => {
          if (!rows) return undefined;
          // A path with a character past U+FFFF sorts apart in the store's
          // order (by bytes) and the walk's (by code units): looked up by
          // itself, the cursor left where it is.
          if (/[\uD800-\uDFFF]/.test(path)) {
            const exact = (one ??= db!.prepare(
              "SELECT digest, stat FROM design_text_files WHERE path = ?",
            )).get(path);
            return exact
              ? { digest: String(exact.digest), stat: String(exact.stat) }
              : undefined;
          }
          const at = path.slice(0, path.lastIndexOf("/") + 1);
          if (at !== folderOf) {
            cursor?.return?.();
            folderOf = at;
            // "/" + 1 is "0": every path under the folder sorts before it.
            const end = at ? at.slice(0, -1) + "0" : "\u{10ffff}";
            cursor = rows
              .iterate(at, end, at)
              [Symbol.iterator]() as Iterator<Row>;
            row = advance();
          }
          while (row && compareText(row[0], path) < 0) row = advance();
          return row && row[0] === path
            ? { digest: row[1], stat: row[2] }
            : undefined;
        },
        !manifestHeld,
        seen,
      );
    cursor?.return?.();
    if (!folder || (folder.blank && marks?.get(written) === undefined))
      return answer("none");
    // As `holdsFolder` decides: with the manifest written with the held
    // digest, file by file (every file as the manifest has it, and as many);
    // otherwise by the folder's digest.
    const holds = manifestHeld
      ? folder.known === folder.files &&
        folder.files ===
          (rows ? Number(db!.prepare(manifestCount).get()?.files) : 0)
      : folder.digest === held;
    return answer(holds ? "current" : undefined);
  } finally {
    db?.close();
  }
}

const manifestCount = "SELECT count(*) AS files FROM design_text_files";

const storeKey = (
  marks: Map<string, string>,
  rule: string | undefined,
  manifestHeld: boolean,
) => JSON.stringify([[...marks].sort(), rule ?? null, manifestHeld]);

/** `readCheck`'s `store` of the store as it is now; null with none. */
export async function storeKeyOf(root: string) {
  if (!(await storeExists(root))) return null;
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      return storeKey(storeMarks(db), ruleOf(db), manifestOfHeldDigest(db));
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** The most changed files a check keeps for a contained edit. */
export const containedChanges = 1000;

/** The rule the store holds its folder under (`heldRule`). */
const ruleOf = (db: ReturnType<typeof openDatabase>) => {
  const value = db
    .prepare("SELECT value FROM meta WHERE key=?")
    .get(heldRule)?.value;
  return typeof value === "string" ? value : undefined;
};

/** The store's design-text marks. */
const storeMarks = (db: ReturnType<typeof openDatabase>) =>
  new Map(
    db
      .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?,?)")
      .all(written, dirty, loading, writing)
      .map((r) => [String(r.key), String(r.value)]),
  );

/** The store's design-text marks and folder manifest (a quick read), or
 * null with no store. */
export async function storeView(root: string) {
  if (!(await storeExists(root))) return null;
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      return {
        marks: storeMarks(db),
        rule: ruleOf(db),
        manifest: readManifest(db),
        manifestHeld: manifestOfHeldDigest(db),
      };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

type StoreView = Awaited<ReturnType<typeof storeView>>;

/**
 * Keeps the stat keys a check had to read files to confirm. A clone,
 * checkout, copy or restore gives every file a new inode and times but not
 * new text, so without this every later check and write reads every design
 * file again. Written only while the store still holds exactly this folder,
 * under the design lock; best effort (a read-only store keeps reading).
 */
export async function keepStatKeys(
  root: string,
  view: NonNullable<StoreView>,
  state: FolderState,
  /** When the scan started: a file modified within the racy window before
   * it (an edit in the tick it was read) keeps no key. */
  started: bigint,
) {
  const next = manifestOf(state, started);
  if (
    ![...next].some(
      ([path, entry]) =>
        entry.stat && view.manifest.get(path)?.stat !== entry.stat,
    )
  )
    return;
  const digest = stateDigest(state);
  try {
    await withDesignLock(root, async () => {
      const db = openDatabase(storagePath(root, "planning"));
      try {
        await withWriteLock(db, () => {
          beginImmediate(db);
          try {
            const marks = db
              .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?,?)")
              .all(written, dirty, loading, writing);
            if (
              marks.length === 1 &&
              marks[0]!.key === written &&
              marks[0]!.value === digest
            )
              writeManifest(db, readManifest(db), next, digest);
            db.exec("COMMIT");
          } catch (error) {
            throw rolledBack(db, error);
          }
        });
      } finally {
        db.close();
      }
    });
  } catch {
    // Kept for the next check to try again.
  }
}

/** `keepStatKeys` for a check that found the folder the store holds (the
 * digest `held`) with its manifest: writes the rows of `keys` alone, while
 * the store still holds that folder. */
export async function keepKeysOf(
  root: string,
  held: string,
  keys: ReadonlyMap<string, { digest: string; stat: string }>,
) {
  if (!keys.size) return;
  try {
    await withDesignLock(root, async () => {
      const db = openDatabase(storagePath(root, "planning"));
      try {
        await withWriteLock(db, () => {
          beginImmediate(db);
          try {
            const marks = storeMarks(db);
            if (
              marks.size === 1 &&
              marks.get(written) === held &&
              manifestOfHeldDigest(db)
            )
              writeManifestChanges(db, keys, held);
            db.exec("COMMIT");
          } catch (error) {
            throw rolledBack(db, error);
          }
        });
      } finally {
        db.close();
      }
    });
  } catch {
    // Kept for the next check to try again.
  }
}

/** Whether the store's marks say it already holds the folder `state`. */
export const holds = (view: StoreView, state: FolderState) =>
  view?.marks.size === 1 &&
  view.rule === loadRule &&
  holdsFolder(
    view.marks.get(written),
    view.manifestHeld ? view.manifest : null,
    state,
  );

/** A folder with nothing to load: none, or blank (as init leaves it) while
 * this store never wrote a design there. A blank folder the store did
 * write is a deletion, loaded like any other change. */
export function nothingToLoad(state: FolderState | null, view: StoreView) {
  if (!state) return true;
  if (!blankState(state)) return false;
  return view?.marks.get(written) === undefined;
}
