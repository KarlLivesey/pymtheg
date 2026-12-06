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
  readDesignText,
  writeDesignText,
  type DesignContent,
  type DesignText,
} from "./design-text.js";
import { ArchitectureConflict } from "./import-merge.js";
import { exportDesignData, replaceDesignData } from "./store-design.js";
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
  loading = "design-text-loading";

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

/** Digest of the design folder with no design in it, as init makes it. */
const blankDesignText = () =>
  designTextHash(
    designText({
      documents: [],
      design: {
        planVersions: [],
        planVersionEntries: [],
        codeLinks: [],
        records: [],
        changes: [],
      },
    }),
  );

/** Writes the store's design to the text form after a write. Returns
 * "written", "unchanged", or "changed-outside" when the folder was changed
 * since this store last wrote it and so is not overwritten. */
export async function saveDesignText(store: ArchitectureStore) {
  const content = storeDesignContent(store);
  const current = await readDesignText(store.projectRoot);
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
    // folder as init leaves it holds no design yet.
    if (held !== meta(store, written) && held !== blankDesignText())
      return "changed-outside" as const;
  }
  await writeDesignText(store.projectRoot, next, current);
  await setMeta(store, { [written]: digest, [dirty]: null });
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

/** Whether the store's marks say it already holds `digest` (a quick read). */
async function storeHolds(root: string, digest: string) {
  if (!(await storeExists(root))) return false;
  try {
    const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT key,value FROM meta WHERE key IN (?,?,?)")
        .all(written, dirty, loading);
      const marks = new Map(rows.map((r) => [String(r.key), String(r.value)]));
      return marks.get(written) === digest && marks.size === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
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

/** Brings this checkout's store up to the committed design text before a
 * command uses it. Returns what it did. */
export async function loadDesignText(
  root: string,
  writer?: HistoryWriter,
): Promise<"none" | "current" | "rebuilt" | "written"> {
  const text = await readDesignText(root);
  // No folder, or the folder as init leaves it: nothing to load (a store
  // with design data fills the folder at its next write).
  const digest = text && designTextHash(text);
  if (!text || !digest || digest === blankDesignText()) return "none";
  const conflicted = conflictedFiles(text);
  if (conflicted.length)
    throw new ArchitectureConflict(
      `Git merge conflicts in .pymtheg/design/: ${conflicted.slice(0, 20).join(", ")}${conflicted.length > 20 ? ` and ${conflicted.length - 20} more` : ""}. Resolve them (keep one side, or both under different IDs), commit, and run the command again. Nothing was changed.`,
    );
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
    if (storeChanged)
      throw new ArchitectureConflict(
        "The design in .pymtheg/design/ and this checkout's planning database were both changed since they last matched. Nothing was changed. Keep one: commit or stash the folder's changes and run the command again to write the database's design, or move .pymtheg/shared/architecture.sqlite aside to load the folder.",
      );
  }
  // The folder is newer: load it. Marked first, so a stop part way through
  // loads it again on the next command.
  const content = parseDesignText(text);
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
