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
 *  - both changed: refused, nothing is changed.
 * After a write, `saveDesignText` writes the changed files and the digest. */
import { lstat } from "node:fs/promises";
import { storagePath, openDatabase } from "../storage/local.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import { beginImmediate, withWriteLock } from "../storage/write-lock.js";
import {
  designText,
  designTextHash,
  parseDesignText,
  planFileProblems,
  readDesignText,
  writeDesignText,
  type DesignContent,
  type DesignText,
} from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import { designFolderFiles } from "../storage/layout.js";
import { withDesignLock } from "./design-lock.js";
import {
  exportDesignData,
  heldBefore,
  replaceDesignData,
} from "./store-design.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
  readStoreDocument,
  saveStoreCheckpoint,
  storeActiveRevisionId,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

const written = "design-text",
  dirty = "design-text-dirty",
  loading = "design-text-loading",
  writing = "design-text-writing";

/** The store's head documents and design data. */
export function storeDesignContent(store: ArchitectureStore): DesignContent {
  const head = storeActiveRevisionId(store);
  return {
    documents: head
      ? storeDocumentPaths(store, head).map((path) =>
          readStoreDocument(store, head, path),
        )
      : [],
    design: exportDesignData(store.db),
  };
}

function meta(store: ArchitectureStore, key: string) {
  const value = store.db
    .prepare("SELECT value FROM meta WHERE key=?")
    .get(key)?.value;
  return typeof value === "string" ? value : undefined;
}
/** Sets (string) or clears (null) meta values, plus `also` in the same transaction. */
async function setMeta(
  store: ArchitectureStore,
  values: Record<string, string | null>,
  also?: () => void,
) {
  await withWriteLock(store.db, () => {
    beginImmediate(store.db);
    try {
      also?.();
      for (const [key, value] of Object.entries(values))
        if (value === null)
          store.db.prepare("DELETE FROM meta WHERE key=?").run(key);
        else
          store.db
            .prepare(
              "INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run(key, value);
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  });
}

const empty = ({ documents, design }: DesignContent) =>
  !documents.length && Object.values(design).every((rows) => !rows.length);

/** Marks a design write as started: until its text is written, the next
 * command compares the store with the folder. */
export async function markDesignWrite(store: ArchitectureStore) {
  if (meta(store, dirty) === undefined) await setMeta(store, { [dirty]: "1" });
}

/** A folder with no design in it: only files init makes (or some of them,
 * when init stopped part way). */
const blank = (text: DesignText) =>
  [...text].every(
    ([path, content]) =>
      designFolderFiles[path as keyof typeof designFolderFiles] === content,
  );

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

async function save(store: ArchitectureStore, force: boolean) {
  const content = storeDesignContent(store);
  const current = await readDesignText(store.projectRoot);
  // A record file the folder holds but does not list is never written over.
  if (current) refuseInconsistentPlan(current);
  if (!current && empty(content)) {
    await setMeta(store, { [dirty]: null });
    return "unchanged" as const;
  }
  const next = designText(content),
    digest = designTextHash(next);
  if (current) {
    const held = designTextHash(current);
    if (held === digest) {
      await setMeta(store, { [written]: digest, [dirty]: null });
      return "unchanged" as const;
    }
    // Text this store never wrote, or changed since it did, is kept; the
    // folder as init leaves it holds no design yet, and a folder write that
    // stopped part way is this store's own.
    if (
      !force &&
      held !== meta(store, written) &&
      !blank(current) &&
      meta(store, writing) === undefined
    )
      return "changed-outside" as const;
  }
  // Marked first: a stop part way through is finished from the store.
  await setMeta(store, { [writing]: digest });
  await writeDesignText(store.projectRoot, next, current);
  await setMeta(store, { [written]: digest, [dirty]: null, [writing]: null });
  return "written" as const;
}

async function storeExists(root: string) {
  try {
    return (await lstat(storagePath(root, "planning"))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** The store's design-text marks (a quick read), or null with no store. */
async function storeMarks(root: string) {
  if (!(await storeExists(root))) return null;
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?,?)")
        .all(written, dirty, loading, writing);
      return new Map(rows.map((r) => [String(r.key), String(r.value)]));
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Whether the store's marks say it already holds `digest`. */
async function storeHolds(root: string, digest: string) {
  const marks = await storeMarks(root);
  return marks?.get(written) === digest && marks.size === 1;
}

/** A folder with nothing to load: none, or blank (as init leaves it) while
 * this store never wrote a design there. A blank folder the store did
 * write is a deletion, loaded like any other change. */
async function nothingToLoad(root: string, text: DesignText | null) {
  if (!text) return true;
  if (!blank(text)) return false;
  return (await storeMarks(root))?.get(written) === undefined;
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
    .filter(
      ([, content]) =>
        /^<{7}( |$)/m.test(content) && /^>{7}( |$)/m.test(content),
    )
    .map(([path]) => path)
    .sort();
}

/** Refuses, changing nothing, a folder with merge conflicts or an
 * inconsistent plan. */
function refuseUnloadable(text: DesignText) {
  const conflicted = conflictedFiles(text);
  if (conflicted.length)
    throw new ArchitectureConflict(
      `Git merge conflicts in .pymtheg/design/: ${conflicted.slice(0, 20).join(", ")}${conflicted.length > 20 ? ` and ${conflicted.length - 20} more` : ""}. Resolve them (keep one side, or both under different IDs), commit, and run the command again. Nothing was changed.`,
    );
  refuseInconsistentPlan(text);
}

/** Checks the design folder as a command's load does, writing nothing.
 * Returns its file count, 0 when there is no design in it; throws what
 * loading would refuse. */
export async function checkDesignText(root: string): Promise<number> {
  const text = await readDesignText(root);
  if (!text || blank(text)) return 0;
  refuseUnloadable(text);
  parseDesignText(text);
  return text.size;
}

/** Brings this checkout's store up to the committed design text before a
 * command uses it. Returns what it did. */
export async function loadDesignText(
  root: string,
  writer?: HistoryWriter,
): Promise<"none" | "current" | "rebuilt" | "written"> {
  // The quick check needs no lock: the store says it holds this folder and
  // no write or load is under way. Otherwise look again under the lock.
  const quick = await readDesignText(root);
  if (await nothingToLoad(root, quick)) return "none";
  if (await storeHolds(root, designTextHash(quick!))) return "current";
  return withDesignLock(root, async () => {
    const text = await readDesignText(root);
    // No folder, or the folder as init leaves it: nothing to load (a store
    // with design data fills the folder at its next write).
    if (await nothingToLoad(root, text)) return "none";
    return loadUnderLock(root, text!, writer);
  });
}

async function loadUnderLock(
  root: string,
  text: DesignText,
  writer: HistoryWriter | undefined,
) {
  const digest = designTextHash(text);
  refuseUnloadable(text);
  if (await storeHolds(root, digest)) return "current";
  const store = await openArchitectureStore(root, writer ? { writer } : {});
  try {
    return await reconcile(store, text, digest);
  } finally {
    closeArchitectureStore(store);
  }
}

async function reconcile(
  store: ArchitectureStore,
  text: DesignText,
  digest: string,
) {
  // A folder write this store started and did not finish: finish it.
  if (meta(store, writing) !== undefined) {
    await saveDesignText(store);
    return "written" as const;
  }
  const last = meta(store, written);
  if (meta(store, loading) !== digest) {
    const held = storeDesignContent(store),
      heldDigest = designTextHash(designText(held));
    if (heldDigest === digest) {
      await setMeta(store, {
        [written]: digest,
        [dirty]: null,
        [loading]: null,
      });
      return "current" as const;
    }
    const storeChanged =
      last === undefined ? !empty(held) : heldDigest !== last;
    if (storeChanged && digest === last) {
      await saveDesignText(store);
      return "written" as const;
    }
    // Both look changed, but the folder holds nothing this store has not
    // held: an older state of its own design (left by an earlier version's
    // concurrent writers). The store's current design is written.
    if (storeChanged && olderOwnState(store, text)) {
      await saveDesignText(store, true);
      return "written" as const;
    }
    if (storeChanged)
      throw new ArchitectureConflict(
        "The design in .pymtheg/design/ was changed outside Pymtheg (a pull, checkout or edit) while this checkout's planning database holds design writes the folder lacks. Nothing was changed. Keep one: restore the folder's last committed state (git stash or git checkout -- .pymtheg/design) to write the database's design into it, or move .pymtheg/shared/architecture.sqlite aside to load the folder.",
      );
  }
  // The folder is newer: load it. Marked first, so a stop part way through
  // loads it again on the next command.
  const content = parseDesignText(text);
  // A design has at least one document per revision, so a folder whose
  // last document went cannot be loaded; writing over it would bring the
  // document back.
  if (!content.documents.length && storeActiveRevisionId(store))
    throw new ArchitectureConflict(
      "The last design document was removed from .pymtheg/design/ (a pull, checkout or edit), and a design keeps at least one document. Nothing was changed. Restore it (git checkout -- .pymtheg/design) or replace it with another document, or move .pymtheg/shared/architecture.sqlite aside to start this checkout's design from the folder.",
    );
  await setMeta(store, { [loading]: digest });
  if (content.documents.length)
    await saveStoreCheckpoint(
      store,
      "Loaded from .pymtheg/design",
      "design text",
      content.documents,
      undefined,
      storeActiveRevisionId(store) ?? null,
      { skipUnchanged: true },
    );
  await setMeta(
    store,
    { [written]: digest, [dirty]: null, [loading]: null },
    () => replaceDesignData(store.db, content.design),
  );
  return "rebuilt" as const;
}
