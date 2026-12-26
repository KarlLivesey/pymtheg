// SPDX-License-Identifier: MIT
/** Keeps the committed design text (`design-text.ts`) and the planning store
 * together. The text is the shared copy; the store is this checkout's
 * database of it.
 *
 * The store keeps three marks in its meta table: the digest of the text it
 * last wrote or loaded, a dirty mark set before a design write and cleared
 * once the text is written, and the digest of a text it is loading. Before a
 * command uses the store, `loadDesignText` compares the folder's digest with
 * them:
 *  - same digest, not dirty: nothing to do;
 *  - the folder changed (a clone, pull or branch switch) and the store did
 *    not: the store is rebuilt from the text;
 *  - the store changed and the folder did not (a write stopped before its
 *    text was written): the text is written;
 *  - both changed: put together, except what both changed to something
 *    different, which is refused with nothing changed (design-together.ts).
 * After a write, `saveDesignText` writes the changed files and the digest. */
import type {
  DesignAnswer,
  DesignQuestion,
  DesignWaiting,
} from "../shared/design-questions.js";
import { lstat, realpath } from "node:fs/promises";
import type { MovedRecord } from "./design-twins.js";
import { dirname } from "node:path";
import { fileErrorText, isFileError, rootsOf } from "../shared/file-errors.js";
import { localPaths, withLocalDesign } from "./design-local.js";
import {
  findProjectRoot,
  storagePath,
  openDatabase,
} from "../storage/local.js";
import {
  beginImmediate,
  rolledBack,
  withWriteLock,
} from "../storage/write-lock.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import {
  ChangedOutside,
  designText,
  designTextFiles,
  designTextHash,
  parseDesignText,
  recordFile,
  parseDesignWithPlan,
  planFileProblems,
  splitNativePlan,
  writeDesignText,
  type DesignContent,
  type DesignText,
  type JoinedPlan,
  removeStaged,
} from "./design-text.js";
import {
  blankState,
  fileDigest,
  folderDigest,
  holdsFolder,
  manifestOfHeldDigest,
  manifestOf,
  noManifest,
  readManifest,
  scanDesignFolder,
  heldFolderCheck,
  streamedDigest,
  blankFolder,
  stateDigest,
  writeManifest,
  writeManifestChanges,
  mapDigests,
  type FolderFile,
  type FolderState,
  type Manifest,
  walkedFolders,
} from "./design-folder.js";
import { settledKey } from "../shared/file-stat.js";
import {
  changedNextText,
  digestsOfState,
  empty,
  fullNext,
  forgetDesignChanges,
  headPlanKey,
  storeDesignContent,
  storeHeadDocuments,
  trackDesignChanges,
  trackedChanges,
  tracksDesignChanges,
} from "./design-next.js";
import { hashPartsOf } from "../shared/identity.js";
import { compareText } from "../shared/order.js";
import { ArchitectureConflict, sourceRegistry } from "./import-merge.js";
import { designFolder } from "../storage/layout.js";
import {
  holdsDesignLock,
  untilAborted,
  withDesignLock,
} from "./design-lock.js";
import { asHeld, heldSave } from "./design-held-save.js";
import {
  finishComposed,
  notKeptSoFar,
  type NotKeptOnce,
} from "./design-composed.js";
import {
  AskAPerson,
  questionsDigest,
  refuseUnasked,
} from "./design-question.js";
import { putTogether, type Choice } from "./design-together.js";
import {
  changedName,
  isVersion,
  orderFile,
  type Choose,
} from "./design-belongs.js";
import {
  type FolderRead,
  type Verified,
  type WatchMark,
  unchangedSince,
  watchMark,
  verifying,
  vouchClock,
  noticesSoFar,
  comparesItsFiles,
  heldDigest,
  readVouch,
  renewalEnded,
  vouchLifetimeMs,
} from "./design-vouch.js";
import { renewVouch } from "./design-renew.js";
import { requestScope } from "./request-scope.js";
import {
  dirty,
  heldPlan,
  heldRender,
  heldRule,
  holdFolder,
  loadedFolder,
  loadRule,
  loading,
  meta,
  setMeta,
  writeMetaValues,
  tracked,
  trackedForm,
  writing,
  written,
  writtenRevision,
} from "./design-marks.js";
import { ownHeld, writeOwn } from "./design-own.js";
import { withKnownJson } from "./json.js";
import {
  conflictMarked,
  loadContainedEdit,
  loadLabel,
  loadSource,
} from "./design-contained-edit.js";
import { heldBefore, replaceDesignData } from "./store-design.js";
import { activeRevisionId } from "./store-records.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  keepStoreCheckpoint,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "./store.js";

export { storeDesignContent };
export { clearFailedWriteMark, markDesignWrite } from "./design-marks.js";

/** The texts of a folder state read with its text. */
function texts(state: FolderState): DesignText {
  const text: DesignText = new Map();
  for (const [path, file] of state) text.set(path, file.text!);
  return text;
}

/** Whether a store's head holds a private source's documents, which the
 * folder does not: its plan is then more than the folder's. */
const holdsPrivate = (documents: Parameters<typeof sourceRegistry>[0]) =>
  sourceRegistry(documents).sources.some((source) => source.private);

/** The digest of the store's own text of what a load parsed, from the plan
 * the parse joined: the folder's digest when that text is the folder's,
 * file by file, and only otherwise its own digest. A plan the parse did
 * not join (one kept whole in a document) is found as the render always
 * finds it. Its files are made one at a time (`designTextFiles`), each
 * compared with the folder's (`state`, the scan with its texts) and
 * dropped, so the text is never held whole, and made once: its own digest
 * takes the scan's digest for each file whose text is the folder's. Their
 * paths are distinct (each from its own document or record), so the two
 * are the same files when every one matches and there are as many, and
 * the digests are `designTextHash`'s of `designText`. */
function loadedRender(
  content: DesignContent,
  plan: JoinedPlan | null,
  /** The parse's `recordDigests` of `plan`'s record files, if it made them. */
  records: readonly (string | null)[] | undefined,
  state: FolderState,
  digest: string,
) {
  const split = plan ?? splitNativePlan(content.documents);
  // Each file's digest, as the whole text's digest takes them: the scan's
  // where the text is the folder's, else made here; and where the folder
  // holds a file the store would write otherwise, that file's own digest
  // (design-own.ts).
  const digests: [string, string][] = [];
  const own = new Map<string, string>();
  let same = true,
    layout = true;
  for (const [path, text] of designTextFiles(content, split, !records)) {
    const file = state.get(path);
    const kept = file !== undefined && file.text === text;
    if (!kept) same = false;
    if (!file) layout = false;
    const made = kept ? file.digest : fileDigest(text);
    if (file && !kept) own.set(path, made);
    digests.push([path, made]);
  }
  if (plan && records)
    plan.items.forEach((item, i) => {
      const path = recordFile(item);
      const made = records[i]!;
      if (made !== null) {
        same = false;
        own.set(path, made);
      }
      digests.push([path, made ?? state.get(path)!.digest]);
    });
  // The folder holds the files the store would write, no more and no fewer.
  layout &&= digests.length === state.size;
  return {
    render:
      same && digests.length === state.size ? digest : folderDigest(digests),
    own,
    layout,
  };
}

/** Lets go of a load's folder texts once they are parsed: the state keeps
 * each file's digest and stat key, which is all the load still reads. Each
 * text is set undefined, not deleted, so a file keeps its object's shape
 * (a deleted property would make each a dictionary, larger than its text). */
function releaseTexts(state: FolderState, text: DesignText) {
  text.clear();
  for (const file of state.values()) file.text = undefined;
}

/** The folder's digest as stores before per-file digests kept it: written
 * by such a store, it is this store's own text. */
const wholeTextDigest = (text: DesignText) =>
  hashPartsOf([...text].sort(([a], [b]) => compareText(a, b)).flat());

/** Writes the store's design to the text form after a write. Returns
 * "written", "unchanged", or "changed-outside" when the folder was changed
 * since this store last wrote it and so is not overwritten. */
export function saveDesignText(
  store: ArchitectureStore,
  /** Write over a folder that is an older state of this store's design. */
  force = false,
) {
  // The store is read under the lock, so a writer that saves late writes
  // what the store holds then, never an older state over a newer one.
  return withDesignLock(store.projectRoot, () => save(store, force));
}

/** `saveDesignText` at the end of a write. A folder changed outside since the
 * write looked at it is not written over: it is checked in full, which loads
 * the change beside this one, or refuses where the two do not go together.
 * What is then not in the folder is never said to be saved. */
export async function saveWrittenDesign(
  store: ArchitectureStore,
  writer?: HistoryWriter,
) {
  try {
    await writeSavedDesign(store, writer);
  } catch (error) {
    if (!isFileError(error)) throw error;
    // A full disk, say. The store has the change already.
    const { code, syscall, path } = error;
    const file = path?.endsWith(".tmp") ? dirname(path) : path;
    throw Object.assign(
      Error(
        `This change is saved in Pymtheg${notWritten(store)}. The design files could not be written: ${fileErrorText({ code, syscall, ...(file ? { path: file } : {}) }, rootsOf(store.projectRoot))} They are written as soon as that is mended; nothing has to be saved again.`,
        { cause: error },
      ),
      { code },
    );
  }
}
/** ", but not in all of the design files (without it: R3, Version v2)": which
 * files of a save are still to be written. */
function notWritten(store: ArchitectureStore): string {
  const isPartly = meta(store, writing) !== undefined;
  const folder = scanDesignFolder(store.projectRoot, noManifest(), false),
    { digests } = fullNext(store),
    own = ownHeld(store.db),
    held = readManifest(store.db);
  const left = [...digests].flatMap(([path, digest]) => {
    const file = folder?.get(path);
    if (file && (file.digest === digest || own.get(path) === digest)) return [];
    // Only what this store changed: another is the outside change itself.
    const isChanged = held.get(path)?.digest !== digest;
    return isChanged && !path.startsWith("history/") ? [fileWords(path)] : [];
  });
  // And those it removed that are still there.
  for (const path of held.keys())
    if (!digests.has(path) && folder?.has(path)) left.push(fileWords(path));
  const names = [...new Set(left)];
  if (!names.length) return "";
  const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
  return `, but not in ${isPartly ? "all of " : ""}the design files (without it: ${names.slice(0, 5).join(", ")}${more})`;
}
const fileWords = (path: string) =>
  isVersion(path)
    ? `Version ${changedName(path)}`
    : path === orderFile
      ? "the order"
      : path.startsWith("links/")
        ? "a code link"
        : changedName(path).replace(/^documents\//, "");

async function writeSavedDesign(
  store: ArchitectureStore,
  writer?: HistoryWriter,
) {
  if ((await saveDesignText(store)) !== "changed-outside") return;
  try {
    await loadDesignTextForWrite(store.projectRoot, writer, undefined, true);
  } catch (error) {
    if (!(error instanceof ArchitectureConflict)) throw error;
    // What it says it left alone is the folder: the change itself is saved.
    const said = new ArchitectureConflict(
      `This change is saved in Pymtheg${notWritten(store)}: the files were changed outside in the same moment, and what was changed there was left as it is. ${error.message.replace(" Nothing was changed.", "")}`,
      { cause: error },
    );
    // What to do about it stays the same: ask the person, say.
    const { code, action } = error as { code?: unknown; action?: unknown };
    throw Object.assign(said, code ? { code } : {}, action ? { action } : {});
  }
  if ((await saveDesignText(store)) === "changed-outside")
    throw new ArchitectureConflict(
      "The design files were changed outside Pymtheg while this was being saved, and this change is not in them. Check the current design, then save again.",
    );
}

async function save(store: ArchitectureStore, force: boolean) {
  const root = store.projectRoot;
  // A write that was killed left its own files beside those it replaced.
  if (meta(store, writing) !== undefined) removeStaged(root);
  // Changes are tracked from before anything is read, and the ones seen
  // now are read first: one another writer records meanwhile stays tracked.
  if (!tracksDesignChanges(store.db))
    await setMeta(store, {}, () => trackDesignChanges(store.db));
  const seen = trackedChanges(store.db);
  const held = await heldSave(store, seen);
  if (held) return held;
  const manifest = readManifest(store.db);
  // Files unchanged since the manifest are not read.
  let folder = scanDesignFolder(root, manifest, false);
  // The folder this store last wrote or loaded: only what changed since is
  // read and made. Any other folder is compared with the whole design.
  const known = !!folder && stateDigest(folder) === meta(store, written);
  const next = known
    ? changedNextText(
        store,
        mapDigests(digestsOfState(folder!)),
        meta(store, heldPlan),
        meta(store, tracked) === trackedForm ? seen : null,
      )
    : fullNext(store);
  if (!folder && next.empty) {
    await setMeta(store, { [dirty]: null });
    return "unchanged" as const;
  }
  const digest = folderDigest(next.digests);
  if (folder && !known) {
    // Not the folder this store last wrote or loaded: read in full and
    // checked. A record file the folder holds but does not list is never
    // written over.
    folder = scanDesignFolder(root, noManifest(), true);
    if (folder) {
      const current = texts(folder);
      // A folder this store's own stopped write left part way is finished,
      // never refused as an inconsistent plan; but only when it differs
      // from what the store last held just as that write changes it.
      if (meta(store, writing) === undefined) refuseInconsistentPlan(current);
      else if (!force && !onlyThisWrite(folder, manifest, next.digests))
        return "changed-outside" as const;
      // Text this store never wrote, or changed since it did, is kept; the
      // folder as init leaves it holds no design yet, and a folder write
      // that stopped part way is this store's own.
      if (
        !force &&
        stateDigest(folder) !== digest &&
        stateDigest(folder) !== meta(store, written) &&
        wholeTextDigest(current) !== meta(store, written) &&
        !blankState(folder) &&
        meta(store, writing) === undefined
      )
        return "changed-outside" as const;
    }
  }
  if (folder && stateDigest(folder) === digest) {
    await holdFolder(store, manifest, folder, seen, {
      [writing]: null,
      [heldPlan]: next.plan,
    });
    return "unchanged" as const;
  }
  // Marked first: a stop part way through is finished from the store.
  await setMeta(store, { [writing]: digest });
  try {
    await writeDesignText(
      root,
      next.digests,
      next.textOf,
      folder && digestsOfState(folder),
      (path) => asHeld(root, path, folder?.get(path), new Map()),
    );
  } catch (error) {
    if (!(error instanceof ChangedOutside)) throw error;
    if (!error.partly) await setMeta(store, { [writing]: null });
    return "changed-outside" as const;
  }
  // The folder now: files left as they were keep their stat; written ones
  // are read at the next check.
  const now: FolderState = new Map();
  for (const [path, fileDigestNow] of next.digests) {
    const kept = folder?.get(path);
    now.set(
      path,
      kept?.digest === fileDigestNow
        ? { digest: kept.digest, stat: kept.stat, modifiedNs: kept.modifiedNs }
        : { digest: fileDigestNow, stat: "", modifiedNs: 0n },
    );
  }
  await holdFolder(store, manifest, now, seen, {
    [writing]: null,
    [heldPlan]: next.plan,
  });
  return "written" as const;
}

/** The store's head revision and the revision whose design the shared
 * design files hold, which a design write keeps equal. They differ while a
 * write that committed to the store has not written the files yet (it
 * stopped part way), or when the files were changed outside Pymtheg (a
 * pull, checkout or edit the next design write loads). */
export interface DesignFilesState {
  inSync: boolean;
  storeRevision: string | null;
  /** Null when the files are not a revision of this store's: changed
   * outside it, or not written yet. */
  filesRevision: string | null;
  message?: string;
}
/** Test seam: how many times the design files' state walked the folder. */
export const designFilesHooks = { scans: 0 };

export function designFilesState(
  store: ArchitectureStore,
  /** The project's root (a read-only store does not know it). */
  root: string,
  /** The folder's watch vouches for it as the folder the store last wrote
   * (`designFilesReport`): it is not read. */
  folderHeld = false,
): DesignFilesState {
  const storeRevision = storeActiveRevisionId(store) ?? null;
  // A folder write that stopped part way: the next write or read check
  // finishes it.
  if (meta(store, writing) !== undefined)
    return {
      inSync: false,
      storeRevision,
      filesRevision: meta(store, writtenRevision) ?? null,
      message: `A design write stopped before all the shared design files under ${designFolder} were written; the store is at revision ${storeRevision}. The next design command finishes writing them.`,
    };
  let folder = true,
    outside = false;
  if (!folderHeld) {
    designFilesHooks.scans++;
    const manifest = readManifest(store.db),
      scanned = scanDesignFolder(root, manifest, false);
    folder = !!scanned;
    outside =
      !!scanned &&
      !holdsFolder(
        meta(store, written),
        manifestOfHeldDigest(store.db) ? manifest : null,
        scanned,
      );
  }
  // A store from before the revision was recorded holds the folder it last
  // wrote unless a write is under way.
  const filesRevision =
    !folder || outside
      ? null
      : (meta(store, writtenRevision) ??
        (meta(store, dirty) === undefined ? storeRevision : null));
  if (filesRevision === storeRevision)
    return { inSync: true, storeRevision, filesRevision };
  return {
    inSync: false,
    storeRevision,
    filesRevision,
    message: outside
      ? `The shared design files under ${designFolder} were changed outside Pymtheg since store revision ${storeRevision} was written; the next design write loads them.`
      : `The design store is at revision ${storeRevision}, but the shared design files under ${designFolder} hold ${filesRevision ?? "no revision of it"}; the next design write publishes the store's revision to them.`,
  };
}

/** `{ designFiles }` for a reply, when the project at `root` has a store
 * whose revision its shared design files do not hold; read as they are,
 * without loading the folder. */
export async function designFilesReport(
  root: string,
): Promise<{ designFiles?: DesignFilesState }> {
  if (!(await storeExists(root))) return {};
  const watched = findProjectRoot(await realpath(root));
  await noticesSoFar(watched);
  const store = await openArchitectureStore(root, { readOnly: true });
  try {
    // While the folder's watch vouches it unchanged since a full check found
    // the store holding it (design-vouch.ts), as a read takes that word, it
    // is the folder the store last wrote: it is not walked. Otherwise it is.
    // The word is taken after the last wait, where it is used: a notice the
    // watch received meanwhile withdraws it.
    const vouch = readVouch(watched);
    if (vouch === "renew") renewVouch(watched);
    const state = designFilesState(
      store,
      root,
      vouch === "fresh" || vouch === "renew",
    );
    return state.inSync ? {} : { designFiles: state };
  } finally {
    closeArchitectureStore(store);
  }
}

/** Whether `folder` differs from the folder the store last held
 * (`held`) only as a write to `next` changes it: each file holds its old or
 * its new bytes, a missing file is one the write removes or creates, and
 * there is no other file. Anything else (a hand edit, a pull) is not the
 * write's to overwrite. */
function onlyThisWrite(
  folder: FolderState,
  held: Manifest,
  next: ReadonlyMap<string, string>,
) {
  for (const [path, file] of folder)
    if (
      file.digest !== held.get(path)?.digest &&
      file.digest !== next.get(path)
    )
      return false;
  for (const path of new Set([...held.keys(), ...next.keys()]))
    if (!folder.has(path) && held.has(path) && next.has(path)) return false;
  return true;
}

async function storeExists(root: string) {
  try {
    return (await lstat(storagePath(root, "planning"))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The store's design-text marks and folder manifest (a quick read), or
 * null with no store. */
/**
 * The quick check: the folder's digest streamed with each file's manifest
 * entry looked up in the store as it is met, so a large folder costs a walk
 * and no entry per file. "none" or "current" as `loadDesignText` decides
 * them from a scan; undefined when the folder must be loaded. A write's
 * check (`keepFrom`, when its scan started) also gives the stat keys to
 * keep: each file whose settled key (`settledKey`, the racy window) is not
 * its manifest row's, with the folder digest the store held.
 */
async function readCheck(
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
/** Read checks taken under the lock from the one made without it, counted
 * (for tests). */
let reused = 0;
export const reusedReadChecks = () => reused;
const storeKey = (
  marks: Map<string, string>,
  rule: string | undefined,
  manifestHeld: boolean,
) => JSON.stringify([[...marks].sort(), rule ?? null, manifestHeld]);
/** `readCheck`'s `store` of the store as it is now; null with none. */
async function storeKeyOf(root: string) {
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

async function storeView(root: string) {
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
async function keepStatKeys(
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
async function keepKeysOf(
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
const holds = (view: StoreView, state: FolderState) =>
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
function nothingToLoad(state: FolderState | null, view: StoreView) {
  if (!state) return true;
  if (!blankState(state)) return false;
  return view?.marks.get(written) === undefined;
}

function olderOwnState(store: ArchitectureStore, text: DesignText) {
  try {
    return heldBefore(store.db, parseDesignText(text));
  } catch {
    return false;
  }
}

/** Refuses, changing nothing, a folder whose plan order and record files
 * disagree: loading it would drop a record, and writing over it delete one. */
function refuseInconsistentPlan(text: DesignText) {
  const problems = planFileProblems(text);
  if (problems.length)
    throw new ArchitectureConflict(
      `The plan in .pymtheg/design/ is inconsistent: ${problems.slice(0, 20).join("; ")}${problems.length > 20 ? `; and ${problems.length - 20} more` : ""}. Nothing was changed; fix the folder and run the command again.`,
    );
}

/** Files holding Git's conflict markers: a line starting `<<<<<<< ` and a
 * line starting `>>>>>>> ` (`=======` alone is also a Markdown underline). */
function conflictedFiles(text: DesignText) {
  return [...text]
    .filter(([, content]) => conflictMarked(content))
    .map(([path]) => path)
    .sort();
}

/** Refuses, changing nothing, a folder with merge conflicts or an
 * inconsistent plan. */
function refuseUnloadable(text: DesignText) {
  refuseConflicted(text);
  refuseInconsistentPlan(text);
}
function refuseConflicted(text: DesignText) {
  const conflicted = conflictedFiles(text);
  if (conflicted.length)
    throw new ArchitectureConflict(
      `Git merge conflicts in .pymtheg/design/: ${conflicted.slice(0, 20).join(", ")}${conflicted.length > 20 ? ` and ${conflicted.length - 20} more` : ""}. Resolve them and take out Git's marks.${conflicted.some((path) => path.startsWith("plan/records/")) ? " If these are two different new records, give one of them another ID: taking one side drops the other." : ""} Nothing was changed.`,
    );
}

/** Checks the design folder as a command's load does, writing nothing.
 * Returns its file count, 0 when there is no design in it; throws what
 * loading would refuse. */
export function checkDesignText(root: string): number {
  const state = scanDesignFolder(root, noManifest(), true);
  if (!state || blankState(state)) return 0;
  const text = texts(state);
  refuseUnloadable(text);
  parseDesignText(text);
  return text.size;
}

/** Told of the folder a full load (`loadDesign`) has read and is about to
 * load, with when its read began (a process loading on another's behalf
 * tells it: studio/design-load-child.ts). */
const readListeners = new Set<(state: FolderState, readAt: bigint) => void>();
export function onDesignFolderRead(
  listener: (state: FolderState, readAt: bigint) => void,
): () => void {
  readListeners.add(listener);
  return () => readListeners.delete(listener);
}

/** Brings this checkout's store up to the committed design text before a
 * command uses it. Returns what it did. */
export function loadDesignText(
  root: string,
  writer?: HistoryWriter,
  /** Keep stat keys the check had to read files for: a write's check only,
   * so a read never writes to the store (a read-only or backup open). */
  keepKeys = true,
  /** Stops a wait for the design lock (another process may hold it). */
  signal?: AbortSignal,
): Promise<"none" | "current" | "rebuilt" | "written"> {
  return loadDesign(root, writer, keepKeys, signal, true) as Promise<
    "none" | "current" | "rebuilt" | "written"
  >;
}

/** `loadDesignTextUnlessFull` calls made, counted (for tests). */
let checksHere = 0;
export const loadsUnlessFull = () => checksHere;

/**
 * A read's `loadDesignText` (keeping no stat keys) that stops where only a
 * reconcile of the whole folder is left (no check found the store holding
 * it, and no contained edit loads it): "full" then, with the lock released
 * and nothing read for it, for the caller to run elsewhere (a process of
 * its own, studio/design-load-process.ts). A long-running process keeps
 * the memory such a load takes; a child gives it back.
 */
export function loadDesignTextUnlessFull(
  root: string,
  signal?: AbortSignal,
): Promise<"none" | "current" | "rebuilt" | "written" | "full"> {
  checksHere++;
  return loadDesign(root, undefined, false, signal, false);
}

/** Test seam: how many checks of the design folder against the store
 * this thread made (`loadDesign`, a read's or a write's). */
export const designCheckHooks = { checks: 0 };

async function loadDesign(
  root: string,
  writer: HistoryWriter | undefined,
  keepKeys: boolean,
  signal: AbortSignal | undefined,
  /** Whether a reconcile of the whole folder runs here. */
  fullHere: boolean,
): Promise<"none" | "current" | "rebuilt" | "written" | "full"> {
  designCheckHooks.checks++;
  // The quick check needs no lock and reads only the files changed since
  // the store's manifest: the store says it holds this folder and no write
  // or load is under way. Otherwise look again under the lock. A read's
  // keeps nothing per file (`readCheck`); a write's keeps the stat keys it
  // had to read files for.
  // The read's check without the lock, and what proves it still holds
  // when the lock is taken (`sameAsFirst`).
  let first:
    | {
        check: Awaited<ReturnType<typeof readCheck>>;
        mark: (WatchMark & { folders: ReadonlySet<string> }) | null;
      }
    | undefined;
  if (!keepKeys) {
    const mark = watchMark(root);
    const folders = new Set<string>();
    const check = await walkedFolders.run(folders, () => readCheck(root));
    // The folders it read count for a check this one is part of.
    const outer = walkedFolders.getStore();
    for (const folder of folders) outer?.add(folder);
    if (check.result) return check.result;
    first = { check, mark: mark && { ...mark, folders } };
  } else {
    const started = BigInt(Date.now()) * 1_000_000n;
    const quick = await readCheck(root, started);
    if (quick.result === "none") return "none";
    if (quick.result === "current") {
      // With the manifest written with the held digest, only the keys that
      // changed are written, row by row; otherwise (an older release wrote
      // last) the manifest is made whole again from a scan.
      if (quick.manifestHeld) await keepKeysOf(root, quick.held!, quick.keys);
      else {
        const view = await storeView(root);
        const state = scanDesignFolder(
          root,
          view?.manifest ?? noManifest(),
          false,
        );
        if (state && holds(view, state))
          await keepStatKeys(root, view!, state, started);
      }
      return "current";
    }
  }
  return withDesignLock(
    root,
    async () => {
      // A read whose quick check met a write under way (its marks set), as
      // a read the write's own folder changes start does: the write has
      // ended now, and the store most often holds the folder it wrote.
      if (!keepKeys) {
        // The check made without the lock holds still when the folder's
        // watch saw no change since it began, less than the vouch's
        // lifetime ago, and no writer changed what it read of the store:
        // it is not made again (design-vouch.ts `unchangedSince`).
        // The store first; the watch last, with nothing awaited between
        // its word and the decision, so a notice that has arrived by then
        // stops the reuse.
        const storeNow = first?.mark ? await storeKeyOf(root) : null;
        const reuse =
          !!first?.mark &&
          first.check.store !== null &&
          first.check.store === storeNow &&
          unchangedSince(root, first.mark);
        if (reuse) reused++;
        const again = reuse ? first!.check : await readCheck(root);
        if (again.result) return again.result;
        // A folder that differs from the store's only in a few record
        // files is loaded from them (design-contained-edit.ts).
        if (again.changes) {
          const edited = await loadContainedEdit(root, again.changes, writer);
          if (edited) return edited;
        }
      }
      if (!fullHere) return "full" as const;
      const readAt = BigInt(Date.now()) * 1_000_000n;
      const state = scanDesignFolder(root, noManifest(), true);
      // No folder, or the folder as init leaves it: nothing to load (a
      // store with design data fills the folder at its next write).
      const view = await storeView(root);
      if (nothingToLoad(state, view)) {
        if (!view?.marks.has(writing)) return "none";
        // The folder went while a save wrote it, or the first save stopped
        // before its first file: what stopped is finished. A folder removed at
        // any other time stays so until the next save.
        const store = await openArchitectureStore(
          root,
          writer ? { writer } : {},
        );
        try {
          await saveDesignText(store);
        } finally {
          closeArchitectureStore(store);
        }
        return "written";
      }
      for (const listener of readListeners) listener(state!, readAt);
      return loadUnderLock(root, state!, writer);
    },
    signal,
  );
}

type LoadResult = Awaited<ReturnType<typeof loadDesignText>>;
/** A full read check under way, and how it was started. */
interface RunningCheck {
  verified: Promise<Verified<LoadResult>>;
  /** When it started, on the vouches' clock. */
  startedAt: number;
  /** Its starter's: an outcome this stopped is that starter's alone. */
  signal: AbortSignal | undefined;
}
/** Per checkout, the read check running for reads arriving together. */
interface ReadChecks {
  writer: HistoryWriter | undefined;
  running: RunningCheck | null;
}
const readChecks = new Map<string, ReadChecks>();

/** A check's outcome, as the read's own. */
const outcomeOf = ({ outcome }: Verified<LoadResult>) =>
  outcome.status === "fulfilled"
    ? outcome.value
    : Promise.reject(outcome.reason as Error);

/** Whether a check's outcome is one another read may take: not ended by
 * its starter stopping. */
const notStopped = (running: RunningCheck, check: Verified<LoadResult>) =>
  check.outcome.status === "fulfilled" || !running.signal?.aborted;

/** A running check's end, or `signal`'s abort, whichever comes first. */
const ended = async (running: RunningCheck, signal?: AbortSignal) =>
  signal ? untilAborted(running.verified, signal) : running.verified;

export interface LastPlan {
  /** Why the design files cannot be loaded; null when they are. */
  refused: string | null;
  /** They could be, and a person has to choose which of two texts goes on. */
  asks: boolean;
  /** Whether there is an earlier plan, which is then shown. */
  shown: boolean;
  /** Counts what is said here: a higher one is newer. 0 while the files were
   * never refused. */
  count: number;
}

/** Checkouts shown on a screen: while the folder cannot be loaded (a merge
 * with conflicts, a file that is no JSON), the plan is shown as the store has
 * it, with why beside it. Anyone else's read is refused: nobody acts on an
 * older plan without knowing. Saving is refused for all. */
interface Screen extends LastPlan {
  /** What waits for a person's choice (design-question.ts). */
  questions: readonly DesignQuestion[];
  users: number;
  /** The folder that was refused, once it was looked at twice: while it is
   * the same, and the store holds the same, it is refused still. */
  folder: { manifest: Manifest; digest: string; held: string | null } | null;
  /** When it was last looked at. */
  at: number;
  notices: number | undefined;
}
const screens = new Map<string, Screen>();
/** How long reads share one look at a folder that is refused, while its watch
 * notices nothing. Without a watch each looks for itself. */
const sharedLookMs = 1000;

/** Has this process's reads of `root` go on with the store's plan while the
 * folder cannot be loaded; returns the function that ends it. */
export function readWhileRefused(root: string): () => void {
  const screen = screens.get(root) ?? {
    refused: null,
    asks: false,
    shown: true,
    count: 0,
    questions: [],
    users: 0,
    folder: null,
    at: 0,
    notices: undefined,
  };
  screen.users++;
  screens.set(root, screen);
  return () => {
    if (!--screen.users) screens.delete(root);
  };
}
/** Whether the plan that is read is an older one, as the last read found it. */
export function lastPlanRead(root: string): LastPlan {
  const { refused, asks, shown, count } = screens.get(root) ?? {
    refused: null,
    asks: false,
    shown: true,
    count: 0,
  };
  return { refused, asks, shown, count };
}
/** What waits for a person's choice, as the last read found it. */
export function designWaits(root: string): Omit<DesignWaiting, "saved"> {
  const questions = screens.get(root)?.questions ?? [];
  return { questions, seen: questionsDigest(questions) };
}
function sayLastPlan(
  screen: Screen,
  refused: string | null,
  shown: boolean,
  asks = false,
) {
  if (screen.refused !== refused || screen.shown !== shown) screen.count++;
  Object.assign(screen, { refused, asks, shown });
}

/** The folder as it is, by its files' stat keys where they are known. */
function folderSeen(root: string, screen: Screen): Screen["folder"] {
  try {
    const known = screen.folder?.manifest ?? noManifest(),
      state = scanDesignFolder(root, known, false);
    return (
      state && {
        manifest: manifestOf(state),
        digest: stateDigest(state),
        held: heldDigest(root),
      }
    );
  } catch {
    return null;
  }
}

/** Whether the store has a plan to go on with. */
async function hasPlan(root: string) {
  if (!(await storeExists(root))) return false;
  const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
  try {
    return activeRevisionId(db) !== null;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/**
 * `loadDesignText` before a read. Reads arriving together share a check:
 * one that arrives while a check runs waits for it, and takes its outcome
 * when the folder's watch vouched for the whole time it ran (no change
 * noticed: design-vouch.ts) and it began less than `vouchLifetimeMs` before
 * the outcome is taken; otherwise, unless the vouch holds for it then, it
 * shares the next check, which starts after that one ends. So every read is preceded by a check that began after it
 * or that the watch vouches for, and a burst of reads costs at most two
 * checks rather than one each. A call chain holding the design lock checks
 * on its own (a shared check could be waiting for that lock), as does
 * another writer's read. `signal` stops this read's wait: for the design
 * lock in a check it starts, or for a check it shares. A read the watch's
 * vouch holds for exactly waits for no check; past the vouch's lifetime it
 * starts the vouch's renewal, off this thread (design-renew.ts).
 */
export async function loadDesignTextForRead(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
): Promise<LoadResult> {
  const screen = holdsDesignLock(root) ? undefined : screens.get(root);
  if (!screen) return loadForRead(root, writer, signal);
  let folder: Screen["folder"] = null;
  if (screen.refused !== null && screen.shown) {
    await noticesSoFar(root);
    const { at, notices } = screen;
    if (
      notices !== undefined &&
      notices === watchMark(root)?.notices &&
      vouchClock() - at < sharedLookMs
    )
      return "current";
    // Looked at before it is loaded: a file mended in between is loaded, or
    // is another folder at the next look.
    folder = folderSeen(root, screen);
    if (
      folder &&
      folder.digest === screen.folder?.digest &&
      folder.held === screen.folder.held
    ) {
      Object.assign(screen, {
        folder,
        at: vouchClock(),
        notices: watchMark(root)?.notices,
      });
      return "current";
    }
  }
  const notices = watchMark(root)?.notices;
  try {
    const result = await loadForRead(root, writer, signal);
    sayLastPlan(screen, null, true);
    Object.assign(screen, { folder: null, questions: [] });
    return result;
  } catch (error) {
    if (!(error instanceof ArchitectureConflict)) throw error;
    const shown = await hasPlan(root);
    sayLastPlan(screen, error.message, shown, error instanceof AskAPerson);
    const questions = error instanceof AskAPerson ? error.questions : [];
    Object.assign(screen, { folder, questions, at: vouchClock(), notices });
    if (!shown) throw error;
    return "current";
  }
}
async function loadForRead(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
): Promise<LoadResult> {
  // The request's own, so that no read of one has to pass it on.
  signal ??= requestScope()?.signal;
  if (holdsDesignLock(root)) return loadDesignText(root, writer, false, signal);
  // The folder's watch vouches it unchanged since a full check found the
  // store holding it (design-vouch.ts): no check to wait for.
  await noticesSoFar(root);
  let vouch = readVouch(root);
  // Past twice the vouch's lifetime it is not taken without its renewal.
  if (vouch === "wait") {
    await (signal
      ? untilAborted(renewalEnded(root), signal)
      : renewalEnded(root));
    vouch = readVouch(root);
  }
  if (vouch === "renew") renewVouch(root);
  if (vouch === "fresh" || vouch === "renew") return "current";
  const checks = readChecks.get(root);
  if (checks && checks.writer !== writer)
    return outcomeOf(await fullReadCheck(root, writer, signal));
  const running = checks?.running;
  if (!running) return startReadCheck(root, writer, signal);
  const check = await ended(running, signal);
  const recent = vouchClock() - running.startedAt < vouchLifetimeMs;
  if (recent && check.watchedThroughout && notStopped(running, check))
    return outcomeOf(check);
  // A read that may not take the check it waited for is one arriving now:
  // the vouch that check left, dated from a check alongside it
  // (design-vouch.ts `verifying`), answers it while it holds.
  vouch = readVouch(root);
  if (vouch === "renew") renewVouch(root);
  if (vouch === "fresh" || vouch === "renew") return "current";
  return nextReadCheck(root, writer, signal);
}

/**
 * `loadDesignText` for a write, under the design lock. While the folder's
 * watch vouches for it as it would for a read (`readVouch`, every notice so
 * far taken first), no other file is looked at: the save itself looks at each
 * file it writes or removes before it commits (design-look.ts) and again
 * before it replaces it (`heldSave`). A change to another file whose notice
 * was lost is found by the next full check, as one made right after this
 * save would be. Otherwise the full check. When the watch vouched for the whole
 * time it ran (`verifying`, as a read's full check), it vouches for later
 * reads as that check would, from its start: the save that follows carries
 * it to the folder it leaves (`savingOwnFiles`), so the read after a write
 * need not check the folder again within `vouchLifetimeMs` of this check.
 */
export async function loadDesignTextForWrite(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
  /** Look at every file whatever the watch says: it missed a change. */
  inFull = false,
): Promise<LoadResult | "vouched"> {
  if (!inFull) {
    await noticesSoFar(root);
    const vouch = readVouch(root);
    // A renewal started here would be ended by this save's own change: the
    // read after it starts one. A save that could not compare its files
    // would come back for the full check, so it has it now.
    if ((vouch === "fresh" || vouch === "renew") && comparesItsFiles(root))
      return "vouched";
  }
  const checked = await verifying(root, () =>
    loadDesignText(root, writer, true, signal),
  );
  if (checked.outcome.status === "rejected") {
    const { reason } = checked.outcome as { reason: unknown };
    if (reason instanceof ArchitectureConflict) reason.ofDesignFiles = true;
    throw reason;
  }
  return checked.outcome.value;
}

const fullReadCheck = (
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
) => verifying(root, () => loadDesignText(root, writer, false, signal));

/**
 * Starts `check`, a full read check of `root` run elsewhere (Studio's
 * start-up load, in a process of its own), as the check reads arriving now
 * share, under the same rules as one this process runs. It reports the
 * folders it read with its outcome, and may tell `read` what the folder it
 * is loading was (`FolderRead`) as soon as it has read it. Only an outcome
 * it finished with is shared: one that failed or stopped leaves the reads
 * waiting for it to check on their own. `check` is not run when a check
 * runs here already.
 */
export function shareReadCheck(
  root: string,
  check: (
    read: (folder: FolderRead) => void,
  ) => Promise<{ result: LoadResult; folders: readonly string[] }>,
  /** Stops the wait for a check this process runs already. */
  signal?: AbortSignal,
): Promise<LoadResult> {
  // With a read check running here already (another Studio's), this is a
  // read like any other: it shares that one, and nothing runs elsewhere.
  if (readChecks.get(root)?.running)
    return loadDesignTextForRead(root, undefined, signal);
  const unfinished = new AbortController();
  let told!: (folder: FolderRead) => void;
  const read = new Promise<FolderRead>((resolve) => (told = resolve));
  const verified = verifying(
    root,
    () =>
      check(told).catch((error: unknown) => {
        unfinished.abort();
        throw error;
      }),
    (done) => done.folders,
    // It runs for many times the vouch's lifetime at 100k records: the
    // folder is checked alongside it against the folder it read, so the
    // vouch it leaves is recent (design-vouch.ts `verifying`).
    read,
  ).then(
    ({ outcome, watchedThroughout }): Verified<LoadResult> => ({
      outcome:
        outcome.status === "fulfilled"
          ? { status: "fulfilled", value: outcome.value.result }
          : outcome,
      watchedThroughout,
    }),
  );
  return startReadCheck(root, undefined, unfinished.signal, verified);
}

async function startReadCheck(
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
  verified = fullReadCheck(root, writer, signal),
): Promise<LoadResult> {
  let state = readChecks.get(root);
  if (!state) readChecks.set(root, (state = { writer, running: null }));
  const running: RunningCheck = {
    verified,
    startedAt: vouchClock(),
    signal,
  };
  state.running = running;
  const checks = state;
  // Settles first of all that wait for it: a read that waited and needs
  // the next check finds this one ended.
  void running.verified.then(() => {
    if (checks.running === running) checks.running = null;
    if (!checks.running && readChecks.get(root) === checks)
      readChecks.delete(root);
  });
  return outcomeOf(await running.verified);
}

/** For a read that waited for a check it may not take: the check running
 * now, which started after that one ended, or a new one, with the read's
 * `signal`. */
async function nextReadCheck(
  root: string,
  writer: HistoryWriter | undefined,
  signal?: AbortSignal,
): Promise<LoadResult> {
  const checks = readChecks.get(root);
  if (checks && checks.writer !== writer)
    return outcomeOf(await fullReadCheck(root, writer, signal));
  const running = checks?.running;
  if (!running) return startReadCheck(root, writer, signal);
  const check = await ended(running, signal);
  return notStopped(running, check)
    ? outcomeOf(check)
    : nextReadCheck(root, writer, signal);
}

/** The page cache a load's own connection keeps while it runs, in KiB;
 * SQLite's default when null. Set only by a process that ends with its
 * load (studio/design-load-child.ts): a process that goes on keeps much of
 * a large cache's memory after the connection closes. */
let loadCacheKiB: number | null = null;
export function useLoadPageCache(kib: number) {
  loadCacheKiB = kib;
}

/** What earlier choices did not keep and no revision has, the last first. */
export async function keptAside(root: string): Promise<NotKeptOnce[]> {
  if (!(await storeExists(root))) return [];
  const store = await openArchitectureStore(root, { readOnly: true });
  try {
    return notKeptSoFar(store);
  } finally {
    closeArchitectureStore(store);
  }
}

/** What `keepDesign` did. */
export interface KeptDesign {
  /** Whether anything waited for a choice. */
  asked: boolean;
  /** What was not kept and is in no revision of the history, in words;
   * `keptAside` has it with its text. */
  lost: readonly string[];
  /** The new records that got another ID, as both had taken the same. */
  moved: readonly Pick<MovedRecord, "name" | "to" | "moves" | "mentions">[];
}

/**
 * Keeps, of what was changed twice (design-together.ts), the side `choose`
 * says, and what either changed beside it. What waits and has no choice is
 * refused, and so is a name in `named` that waits for none: nothing is changed.
 */
export function keepDesign(
  root: string,
  choose: Choose<DesignAnswer>,
  /** The names the choice was given for; the whole design of one side is meant
   * (`Choice`). */
  {
    named = [],
    whole,
    seen,
  }: {
    named?: Iterable<string>;
    whole?: boolean;
    /** The questions that were answered (`DesignWaiting`): with others by now
     * nothing is changed. */
    seen?: string;
  } = {},
  writer?: HistoryWriter,
  signal?: AbortSignal,
): Promise<KeptDesign> {
  return withDesignLock(
    root,
    async () => {
      const state = scanDesignFolder(root, noManifest(), true);
      const kept: KeptDesign = { asked: false, lost: [], moved: [] };
      const report: Choice["report"] = (paths, lost, moved) => {
        refuseUnasked(named, paths);
        kept.asked = paths.length > 0;
        kept.lost = lost.map(({ said }) => said);
        kept.moved = moved.map(({ name, to, moves, mentions }) => ({
          name,
          to,
          moves,
          mentions,
        }));
      };
      const waits = !nothingToLoad(state, await storeView(root));
      if (waits && seen !== undefined)
        try {
          await loadUnderLock(root, state!, writer);
          return kept;
        } catch (error) {
          if (!(error instanceof AskAPerson)) throw error;
          if (questionsDigest(error.questions) !== seen)
            throw new ArchitectureConflict(
              "Something was changed again meanwhile. Nothing was kept yet: look at it once more, then choose.",
            );
        }
      if (waits)
        await loadUnderLock(root, state!, writer, {
          choose,
          whole,
          report,
        });
      if (!kept.asked) refuseUnasked(named, []);
      return kept;
    },
    signal,
  );
}

async function loadUnderLock(
  root: string,
  state: FolderState,
  writer: HistoryWriter | undefined,
  choice: Choice = { choose: () => undefined, report: () => {} },
) {
  const text = texts(state),
    digest = stateDigest(state),
    view = await storeView(root);
  // A folder write this store started and did not finish (it stopped part
  // way) is finished first (`reconcile`): that folder is its own, not an edit
  // to check.
  const isOwn =
    view?.marks.has(writing) === true || view?.marks.get(written) === digest;
  if (!isOwn) refuseUnloadable(text);
  if (holds(view, state)) return "current";
  const store = await openArchitectureStore(root, writer ? { writer } : {});
  try {
    // This load's own connection, closed below: in a process that ends
    // with the load, a page cache large enough for much of a whole design's
    // record indexes, which a commit of every record otherwise reads back
    // from the file page by page.
    if (loadCacheKiB !== null)
      store.db.exec(`PRAGMA cache_size=-${loadCacheKiB}`);
    return await reconcile(store, state, text, digest, choice);
  } finally {
    closeArchitectureStore(store);
  }
}

/** A folder the load refuses (a file that does not parse or is invalid) is
 * a conflict to resolve in the folder, as the other load refusals are. */
function refusedAsConflict<T>(load: () => T): T {
  try {
    return load();
  } catch (error) {
    throw new ArchitectureConflict(
      `${(error as Error).message} Fix it in the folder; the next command loads the folder again.`,
      { cause: error },
    );
  }
}

async function reconcile(
  store: ArchitectureStore,
  state: FolderState,
  text: DesignText,
  digest: string,
  choice: Choice,
) {
  await finishComposed(store, readManifest(store.db), state);
  const manifest = readManifest(store.db),
    seen = trackedChanges(store.db);
  // Both changed: put together in the store, then written as any save is.
  const bothChanged = async () => {
    refuseConflicted(text);
    let isChosen = false;
    const told: Choice = {
      ...choice,
      report: (paths, ...rest) => {
        isChosen = paths.length > 0;
        choice.report(paths, ...rest);
      },
    };
    if (await putTogether(store, manifest, seen, state, text, told)) {
      // Files changed outside again since are the next command's.
      await saveDesignText(store).catch((error: unknown) => {
        if (!isFileError(error)) throw error;
        const { code, syscall, path } = error;
        const file = path?.endsWith(".tmp") ? dirname(path) : path;
        throw Object.assign(
          Error(
            `${isChosen ? "What you chose is kept" : "Both changes are put together"} in Pymtheg. The design files could not be written: ${fileErrorText({ code, syscall, ...(file ? { path: file } : {}) }, rootsOf(store.projectRoot))} The next command writes them once that is mended; nothing has to be chosen again.`,
            { cause: error },
          ),
          { code },
        );
      });
      return "rebuilt" as const;
    }
    // What the two were last the same as is not known, but the folder holds
    // nothing this store has not held: an older state of its own design (left
    // by an earlier version's concurrent writers). The store's current design
    // is written.
    if (olderOwnState(store, text)) {
      await saveDesignText(store, true);
      return "written" as const;
    }
    throw new ArchitectureConflict(
      "The design in .pymtheg/design/ was changed outside Pymtheg (a pull, checkout or edit), Pymtheg saved another change that is not in the folder yet, and what the two were last the same as is not known. Neither was changed. To go on with the folder, stop Pymtheg and move .pymtheg/shared/architecture.sqlite aside: what was saved and is not in the folder is then only in that file.",
    );
  };
  // A folder write this store started and did not finish: finish it.
  if (meta(store, writing) !== undefined) {
    if ((await saveDesignText(store)) !== "changed-outside")
      return "written" as const;
    // Changed outside meanwhile: the folder gets the rest of the write
    // beside that change.
    return bothChanged();
  }
  const last = meta(store, written);
  // Held under an earlier rule (an earlier release's load) with no write of
  // this store's that the folder lacks: the folder is loaded again whole, as
  // a store that holds none loads it, and checked as that load checks it.
  // Nothing is written to the folder.
  const reload =
    last !== undefined &&
    meta(store, heldRule) !== loadRule &&
    meta(store, dirty) === undefined &&
    !seen.length;
  if (!reload && meta(store, loading) !== digest) {
    const held = storeDesignContent(store),
      heldDigest = designTextHash(designText(held));
    if (heldDigest === digest && meta(store, heldRule) === loadRule) {
      await holdFolder(
        store,
        manifest,
        state,
        seen,
        {
          [loading]: null,
          // The folder is the store's own text, with no private sources'
          // documents beside it: the next save makes only what changes
          // from its plan.
          [heldPlan]: holdsPrivate(storeHeadDocuments(store))
            ? null
            : headPlanKey(store),
        },
        false,
      );
      return "current" as const;
    }
    // Changed since it was held: compared with its own text of the folder
    // it loaded when that differs from the folder's bytes (`heldRender`).
    const heldAs = meta(store, heldRender) ?? last;
    // The folder held may keep files in their author's form (left by a
    // save of this release, or of an earlier one since, which knows nothing
    // of them): its digest then differs from the store's own text with
    // nothing changed in the store. A store whose head is the revision the
    // folder was held at, with its design changes tracked and none since and
    // no write under way, has not changed, whatever the folder's form.
    const unchangedSinceHeld =
      meta(store, tracked) === trackedForm &&
      meta(store, writtenRevision) ===
        (storeActiveRevisionId(store) ?? undefined) &&
      !seen.length &&
      meta(store, dirty) === undefined;
    const storeChanged =
      last === undefined
        ? !empty(held)
        : !unchangedSinceHeld &&
          heldDigest !== heldAs &&
          wholeTextDigest(designText(held)) !== last;
    if (storeChanged && (digest === last || wholeTextDigest(text) === last)) {
      await saveDesignText(store);
      return "written" as const;
    }
    if (storeChanged) return bothChanged();
  }
  return loadFolder(store, manifest, state, text, digest);
}

/** Loads a folder newer than the store. Marked first, so a stop part way
 * through loads it again on the next command. */
async function loadFolder(
  store: ArchitectureStore,
  manifest: Manifest,
  state: FolderState,
  text: DesignText,
  digest: string,
) {
  // Private sources' documents are this store's own and stay
  // (design-local.ts); a plan loaded in pages leaves their paths to them.
  const local = storeHeadDocuments(store);
  // With the store's own text's digest of what it parsed (`loadedRender`),
  // made here so the record files' digests the parse made go with it.
  const { content, plan, render, own, layout } = refusedAsConflict(() => {
    const parsed = parseDesignWithPlan(
      text,
      localPaths(
        sourceRegistry(local),
        local.map((d) => d.path),
      ),
      true,
    );
    return {
      content: parsed.content,
      plan: parsed.plan,
      ...loadedRender(
        parsed.content,
        parsed.plan,
        parsed.recordDigests,
        state,
        digest,
      ),
    };
  });
  // A design has at least one document per revision, so a folder whose
  // last document went cannot be loaded; writing over it would bring the
  // document back.
  if (!content.documents.length && storeActiveRevisionId(store))
    throw new ArchitectureConflict(
      "The last design document was removed from .pymtheg/design/ (a pull, checkout or edit), and a design keeps at least one document. Nothing was changed. Restore it (git checkout -- .pymtheg/design) or replace it with another document, or move .pymtheg/shared/architecture.sqlite aside to start this checkout's design from the folder.",
    );
  await setMeta(store, { [loading]: digest });
  // The save reads what the parse made: the folder's texts are not held
  // beside it.
  releaseTexts(state, text);
  // The folder holds the files the store would write of the plan just
  // loaded from it, and nothing else: the next save makes only what
  // changes, and leaves the files it does not change as they are, whatever
  // their form (each kept file's own digest recorded, design-own.ts). Any
  // other (another layout, or private sources' documents loaded beside it)
  // is made whole once, so a save leaves the folder as the store's text.
  const ownForm = layout && !holdsPrivate(local);
  // The load's end: the folder held, its design rows and manifest, the
  // mark cleared. Written in the checkpoint's own transaction, so no stop
  // between the two leaves a head the folder's digest does not stand for
  // (the next load would take it for a write of this store's).
  const finish = () => {
    replaceDesignData(store.db, content.design);
    writeManifest(store.db, manifest, manifestOf(state), digest);
    writeOwn(store.db, digest, {
      all: true,
      put: ownForm ? own : new Map(),
    });
    // Loaded in this transaction: the folder holds every change.
    forgetDesignChanges(store.db, "all");
  };
  const finished = () => ({
    [written]: digest,
    [writtenRevision]: storeActiveRevisionId(store) ?? null,
    [dirty]: null,
    [loading]: null,
    [heldPlan]: ownForm ? headPlanKey(store) : null,
    [tracked]: tracksDesignChanges(store.db) ? trackedForm : null,
    [heldRule]: loadRule,
    [heldRender]: render === digest ? null : render,
    [loadedFolder]: digest,
  });
  let ended = false;
  // The plan's documents are read by the save as the values the parse
  // made them from, not parsed again.
  if (content.documents.length)
    await withKnownJson(plan?.values ?? [], () =>
      keepStoreCheckpoint(
        store,
        loadLabel,
        loadSource,
        // The folder holds the shared design; private sources' documents
        // are this store's own and stay (design-local.ts).
        withLocalDesign(content.documents, local),
        undefined,
        storeActiveRevisionId(store) ?? null,
        {
          skipUnchanged: true,
          atCommit: () => {
            finish();
            writeMetaValues(store, finished());
            ended = true;
          },
        },
      ),
    );
  // No checkpoint made (the documents unchanged, or none): the head did
  // not move, and the end is written on its own.
  if (!ended) await setMeta(store, finished(), finish);
  return "rebuilt" as const;
}
