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
 * After a write, `saveDesignText` writes the changed files and the digest.
 *
 * A load is made whole or not at all, under the design lock. Needs what the
 * store holds (design-check.ts), what is refused (design-refuse.ts) and the
 * save (design-save.ts). Holds who is told of a folder it read, the page cache
 * of its connection, and two counts for tests. */
import { dirname } from "node:path";
import type { DesignAnswer } from "../shared/design-questions.js";
import { fileErrorText, isFileError, rootsOf } from "../shared/file-errors.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import type { Choose } from "./design-belongs.js";
import {
  holds,
  keepKeysOf,
  keepStatKeys,
  nothingToLoad,
  readCheck,
  storeExists,
  storeKeyOf,
  storeView,
} from "./design-check.js";
import {
  type NotKeptOnce,
  finishComposed,
  notKeptSoFar,
} from "./design-composed.js";
import {
  loadContainedEdit,
  loadLabel,
  loadSource,
} from "./design-contained-edit.js";
import {
  type FolderState,
  type Manifest,
  fileDigest,
  folderDigest,
  manifestOf,
  noManifest,
  readManifest,
  scanDesignFolder,
  stateDigest,
  walkedFolders,
  writeManifest,
} from "./design-folder.js";
import { localPaths, withLocalDesign } from "./design-local.js";
import { withDesignLock } from "./design-lock.js";
import {
  dirty,
  heldPlan,
  heldRender,
  heldRule,
  holdFolder,
  loadRule,
  loadedFolder,
  loading,
  meta,
  setMeta,
  tracked,
  trackedForm,
  writeMetaValues,
  writing,
  written,
  writtenRevision,
} from "./design-marks.js";
import {
  empty,
  forgetDesignChanges,
  headPlanKey,
  storeDesignContent,
  storeHeadDocuments,
  trackedChanges,
  tracksDesignChanges,
} from "./design-next.js";
import { writeOwn } from "./design-own.js";
import {
  AskAPerson,
  questionsDigest,
  refuseUnasked,
} from "./design-question.js";
import { refuseConflicted, refuseUnloadable, texts } from "./design-refuse.js";
import { saveDesignText, wholeTextDigest } from "./design-save.js";
import {
  type DesignContent,
  type DesignText,
  type JoinedPlan,
  designText,
  designTextFiles,
  designTextHash,
  parseDesignText,
  parseDesignWithPlan,
  recordFile,
  splitNativePlan,
} from "./design-text.js";
import { type Choice, putTogether } from "./design-together.js";
import type { MovedRecord } from "./design-twins.js";
import { type WatchMark, unchangedSince, watchMark } from "./design-vouch.js";
import { ArchitectureConflict, sourceRegistry } from "./import-merge.js";
import { withKnownJson } from "./json.js";
import { heldBefore, replaceDesignData } from "./store-design.js";
import {
  type ArchitectureStore,
  closeArchitectureStore,
  keepStoreCheckpoint,
  openArchitectureStore,
  storeActiveRevisionId,
} from "./store.js";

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

function olderOwnState(store: ArchitectureStore, text: DesignText) {
  try {
    return heldBefore(store.db, parseDesignText(text));
  } catch {
    return false;
  }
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

export type LoadResult = Awaited<ReturnType<typeof loadDesignText>>;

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
