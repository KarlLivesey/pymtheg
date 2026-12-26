// SPDX-License-Identifier: MIT
/** The design-folder write of a save from the folder state the store holds
 * (its manifest), with no walk of the folder (design-save.ts). */
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settledKey, statKey } from "../shared/file-stat.js";
import { designFolder } from "../storage/layout.js";
import {
  fileDigest,
  FolderOrder,
  manifestDigests,
  manifestOfHeldDigest,
  type FolderDigests,
  type FolderFile,
  manifestWithOwn,
} from "./design-folder.js";
import { createHash } from "node:crypto";
import { hashPairsOf } from "../shared/identity.js";
import { keepsAuthorForm } from "./design-own.js";
import { compareText } from "../shared/order.js";
import {
  heldPlan,
  holdFolderChanges,
  meta,
  setMeta,
  tracked,
  trackedForm,
  writing,
  written,
} from "./design-marks.js";
import type { Look } from "./design-look.js";
import { changedNext, trackedChanges } from "./design-next.js";
import { stateOf } from "./native-rows.js";
import { ChangedOutside, eachFile, writeDesignChanges } from "./design-text.js";
import type { ArchitectureStore } from "./store.js";
import { savingOwnFiles } from "./design-vouch.js";

/**
 * A save from the manifest of the folder this store last held, with no
 * walk of the folder: the store's changes since then are made into files,
 * and only the files the save writes or removes are checked on disk. Null,
 * leaving the save to the full path, when the manifest is not the folder's
 * held state (a write stopped part way, changes not tracked) or when a file
 * it would write or remove differs from the manifest (changed outside).
 * Other files are not looked at: one changed outside meanwhile is found by
 * the next folder check, as one changed just after this save would be.
 */
export async function heldSave(
  store: ArchitectureStore,
  seen: readonly string[],
) {
  const kept = prepared.get(store);
  prepared.delete(store);
  const save =
    kept && kept.state === stateOf(store.db)
      ? kept.save
      : prepareHeldSave(store, seen);
  return save && writePrepared(store, save, seen);
}

/** What a write prepared as it looked at its files, for the folder write
 * that follows, while the store is as it was then (`stateOf`). */
const prepared = new WeakMap<
  ArchitectureStore,
  { state: string; save: HeldSave }
>();

/** Whether each design file the store's open transaction would write or
 * remove is on disk as the store holds it (design-look.ts). Files are looked
 * at in one go, with nothing awaited. */
export function lookAtTouched(store: ArchitectureStore): Look {
  prepared.delete(store);
  const save = prepareHeldSave(store, trackedChanges(store.db));
  if (!save) return "cannot tell";
  const entry = heldEntries(store);
  const absent = new Map<string, boolean>();
  for (const path of save.touched.keys())
    if (!asHeld(store.projectRoot, path, entry(path), absent))
      return { changed: path };
  prepared.set(store, { state: stateOf(store.db), save });
  return "as held";
}

type HeldSave = NonNullable<ReturnType<typeof fromManifest>>;

function prepareHeldSave(store: ArchitectureStore, seen: readonly string[]) {
  const heldDigest = meta(store, written);
  const folder = manifestDigests(store.db);
  let files = false;
  for (const file of folder.under("")) {
    void file;
    files = true;
    break;
  }
  if (
    !files ||
    heldDigest === undefined ||
    meta(store, writing) !== undefined ||
    meta(store, tracked) !== trackedForm
  )
    return null;
  try {
    return fromManifest(store, folder, heldDigest, seen);
  } catch (error) {
    // The manifest walked out of the folder digest's order (paths past
    // U+FFFF): the full path reads the folder whole.
    if (error instanceof FolderOrder) return null;
    throw error;
  }
}

/** What the save writes and removes, and the folder it leaves. */
function fromManifest(
  store: ArchitectureStore,
  folder: FolderDigests,
  heldDigest: string,
  seen: readonly string[],
) {
  const root = store.projectRoot;
  // A manifest written with the digest the store holds is that folder's;
  // any other (one an older release wrote) is checked against the digest.
  if (
    !manifestOfHeldDigest(store.db) &&
    hashPairsOf(folder.under("")) !== heldDigest
  )
    return null;
  // A folder removed as a whole is written again by the full path.
  try {
    if (!lstatSync(join(root, designFolder)).isDirectory()) return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const next = changedNext(store, folder, meta(store, heldPlan), seen);
  const made = [...next.made]
    .map(([path, text]): [string, string] => [path, fileDigest(text)])
    .sort(([a], [b]) => compareText(a, b));
  // Files kept in their author's form (design-own.ts): read with the
  // manifest in the same walk, so the next folder as the store would write
  // it is hashed beside the folder itself.
  const withOwn = keepsAuthorForm(store.db, heldDigest);
  const authorForm = {
    render: createHash("sha256"),
    kept: 0,
    drop: [] as string[],
  };
  // The next folder, in path order: the folder's files merged with the
  // files made (a made file in place of the folder's), each kept or not.
  // `touched` collects what the save writes (with its digest) or removes.
  function* nextFolder(
    touched?: Map<string, string | null>,
  ): Generator<[string, string]> {
    let i = 0;
    // Only the walk that collects what the save touches records the folder
    // as the store would write it, and the kept files' entries.
    const rendered = (path: string, digest: string) => {
      if (touched)
        authorForm.render
          .update(path)
          .update("\u0000")
          .update(digest)
          .update("\u0000");
    };
    const held: Iterable<readonly [string, string, string | null]> =
      touched && withOwn
        ? manifestWithOwn(store.db)
        : (function* () {
            for (const [path, digest] of folder.under(""))
              yield [path, digest, null] as const;
          })();
    for (const [path, digest, kept] of held) {
      for (; i < made.length && compareText(made[i]![0], path) < 0; i++) {
        touched?.set(made[i]![0], made[i]![1]);
        rendered(...made[i]!);
        yield made[i]!;
      }
      if (i < made.length && made[i]![0] === path && made[i]![1] === kept) {
        // Made again as the folder already holds it, in its author's form:
        // the same content, so the file stays as it is.
        authorForm.kept++;
        rendered(path, kept);
        i++;
        yield [path, digest];
      } else if (i < made.length && made[i]![0] === path) {
        if (made[i]![1] !== digest) touched?.set(path, made[i]![1]);
        if (kept !== null) authorForm.drop.push(path);
        rendered(...made[i]!);
        yield made[i++]!;
      } else if (next.keep(path)) {
        if (kept !== null) authorForm.kept++;
        rendered(path, kept ?? digest);
        yield [path, digest];
      } else {
        touched?.set(path, null);
        if (kept !== null) authorForm.drop.push(path);
      }
    }
    for (; i < made.length; i++) {
      touched?.set(made[i]![0], made[i]![1]);
      rendered(...made[i]!);
      yield made[i]!;
    }
  }
  const touched = new Map<string, string | null>();
  const digest = hashPairsOf(nextFolder(touched));
  // What the hold keeps of the files in their author's form: none when
  // they are not known for this folder (the hold then clears them).
  const ownHold = withOwn
    ? {
        drop: authorForm.drop,
        render: authorForm.kept ? authorForm.render.digest("hex") : null,
      }
    : undefined;
  return { heldDigest, next, nextFolder, touched, digest, ownHold };
}

/** A path's entry in the store's manifest. */
function heldEntries(store: ArchitectureStore) {
  const entry = store.db.prepare(
    "SELECT digest, stat FROM design_text_files WHERE path = ?",
  );
  return (path: string) => {
    const row = entry.get(path);
    return row
      ? { digest: String(row.digest), stat: String(row.stat) }
      : undefined;
  };
}

async function writePrepared(
  store: ArchitectureStore,
  { heldDigest, next, nextFolder, touched, digest, ownHold }: HeldSave,
  seen: readonly string[],
) {
  const root = store.projectRoot;
  const heldEntry = heldEntries(store);
  const absentDirectories = new Map<string, boolean>();
  if (
    !(await eachFile(touched.keys(), (path) =>
      asHeld(root, path, heldEntry(path), absentDirectories),
    ))
  )
    return null;
  if (!touched.size) {
    await holdFolderChanges(
      store,
      new Map(),
      digest,
      seen,
      { [heldPlan]: next.plan },
      ownHold,
    );
    return "unchanged" as const;
  }
  await setMeta(store, { [writing]: digest });
  // The watch takes this save's notices as its own once it has saved
  // (design-vouch.ts); if it stops, they are counted as any other.
  const own = savingOwnFiles(root, touched);
  let saved: { from: string; to: string } | null = null;
  try {
    return await writeHeld();
  } finally {
    own?.(saved);
  }
  async function writeHeld() {
    const written = [...touched].flatMap(([path, now]) =>
      now === null ? [] : [path],
    );
    const removed = [...touched].flatMap(([path, now]) =>
      now === null ? [path] : [],
    );
    // Each file is looked at again right before it is removed or replaced:
    // one changed meanwhile stops the save there. With nothing written yet its
    // writing mark is cleared; else the mark says whose the others are. Either
    // way the full path finds the change rather than writing over it.
    try {
      await writeDesignChanges(
        root,
        written,
        removed,
        (path) => next.made.get(path)!,
        function* () {
          for (const [path] of nextFolder()) yield path;
        },
        false,
        (path) =>
          asHeld(root, path, heldEntry(path), new Map<string, boolean>()),
      );
    } catch (error) {
      if (!(error instanceof ChangedOutside)) throw error;
      if (!error.partly) await setMeta(store, { [writing]: null });
      return null;
    }
    // Each written file's stat key, so a later check need not read it again;
    // kept only when the file still holds what was written, and (manifestOf)
    // once its modification is older than the racy window, so an edit made in
    // the same clock tick as this write is still read. Files left as they
    // were keep their manifest entry.
    const changes = new Map<string, FolderFile | null>();
    await eachFile(touched.keys(), (path) => {
      const now = touched.get(path)!;
      changes.set(
        path,
        now === null ? null : { digest: now, ...writtenStat(root, path, now) },
      );
    });
    await holdFolderChanges(
      store,
      changes,
      digest,
      seen,
      { [writing]: null, [heldPlan]: next.plan },
      ownHold,
    );
    saved = { from: heldDigest, to: digest };
    return "written" as const;
  }
}

/** Whether the design file at `path` is as the manifest holds it: its
 * entry's stat, or when that is not kept, its digest; absent when it has
 * no entry. A new file in a directory that does not exist is absent
 * (`absentDirectories` remembers each directory checked). */
export function asHeld(
  root: string,
  path: string,
  entry: { digest: string; stat: string } | undefined,
  absentDirectories: Map<string, boolean>,
) {
  const file = join(root, designFolder, path);
  if (!entry) {
    const directory = dirname(file);
    let absent = absentDirectories.get(directory);
    if (absent === undefined) {
      absent = !exists(directory);
      absentDirectories.set(directory, absent);
    }
    if (absent) return true;
  }
  let info;
  try {
    info = lstatSync(file, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return !entry;
    throw error;
  }
  if (!entry || !info.isFile()) return false;
  if (entry.stat && statKey(info) === entry.stat) return true;
  return fileDigest(readFileSync(file, "utf8")) === entry.digest;
}

/**
 * The stat key (and modification time) of a design file this save wrote, taken before the file
 * is read back: "" unless the file holds `digest`. An edit made after the
 * write differs in its text or, made after the read, in its stat, so the
 * next check reads it either way. Without this every check read each file
 * the last save wrote: after a large plan change, the whole design.
 *
 * The racy window is taken from `checkedNs`, a moment just before the stat
 * and read-back: a file modified within it of that moment keeps no key,
 * however long the rest of the save takes before the manifest is recorded.
 * It is not read back either: the next check reads it whatever it holds.
 */
export function writtenStat(
  root: string,
  path: string,
  digest: string,
  checkedNs = BigInt(Date.now()) * 1_000_000n,
) {
  const file = join(root, designFolder, path);
  const none = { stat: "", modifiedNs: 0n };
  try {
    const info = lstatSync(file, { bigint: true });
    const stat = settledKey(statKey(info), info.mtimeNs, checkedNs);
    if (!info.isFile() || !stat) return none;
    return fileDigest(readFileSync(file, "utf8")) === digest
      ? { stat, modifiedNs: info.mtimeNs }
      : none;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return none;
    throw error;
  }
}

function exists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
