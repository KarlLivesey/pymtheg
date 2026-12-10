// SPDX-License-Identifier: MIT
/**
 * Design files kept in their author's form: a file whose bytes are not the
 * store's own text of it (another key order, say) but that holds the same
 * content is left as it is by a save that does not change it, so an edit
 * writes only what it changes. For each such file the store keeps the
 * digest of its own text of it, so the folder as the store would write it
 * (`heldRender`) is known without making that text again.
 *
 * The entries describe one folder: the one whose digest the store holds
 * (`written`) when the mark names it. A release that knows nothing of them
 * moves `written` when it holds another folder, and clears `heldRender`;
 * from then on the entries are read as absent, and a folder not in the
 * store's own form is made whole once, as it was before them.
 */
import type { DatabaseSync as Database } from "node:sqlite";
import { folderDigest, readManifest } from "./design-folder.js";

const table =
  "CREATE TABLE IF NOT EXISTS design_text_own (path TEXT PRIMARY KEY, digest TEXT NOT NULL)";
/** The meta row naming the folder digest the entries describe. */
const ownMark = "design-text-own";
/** `heldRender`'s value while the entries give it: the digest is made from
 * the manifest and the entries when a reader asks (`ownRender`). */
export const ownRenderMark = "own";

/** The kept files' own-text digests, by path, when they describe the
 * folder the store holds (`held`, its digest); null when they do not. */
export function readOwn(
  db: Database,
  held: string | undefined,
): Map<string, string> | null {
  if (held === undefined) return null;
  const mark = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(ownMark)?.value;
  if (mark !== held) return null;
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'design_text_own'")
      .get()
  )
    return new Map();
  return new Map(
    db
      .prepare("SELECT path, digest FROM design_text_own")
      .all()
      .map((row) => [String(row.path), String(row.digest)]),
  );
}

/** Changes the entries in the caller's transaction: with `all`, they are
 * replaced by `put`; otherwise `drop` goes and `put` is added. Marked as
 * describing the folder of digest `digest`. */
export function writeOwn(
  db: Database,
  digest: string,
  change: {
    all?: boolean;
    drop?: Iterable<string>;
    put?: ReadonlyMap<string, string>;
  },
) {
  db.exec(table);
  if (change.all) db.exec("DELETE FROM design_text_own");
  const remove = db.prepare("DELETE FROM design_text_own WHERE path = ?");
  for (const path of change.drop ?? []) remove.run(path);
  const add = db.prepare(
    "INSERT INTO design_text_own VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET digest = excluded.digest",
  );
  for (const [path, own] of change.put ?? []) add.run(path, own);
  db.prepare(
    "INSERT INTO meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(ownMark, digest);
}

/** Whether any kept file is in its author's form (entries that describe
 * the held folder `held`). */
export function holdsOwn(db: Database, held: string | undefined): boolean {
  const own = readOwn(db, held);
  return !!own && own.size > 0;
}

/** The folder the store holds as the store would write it: each file's
 * digest from the manifest, or its own text's where it is kept in its
 * author's form. Undefined when the entries do not describe that folder. */
export function ownRender(
  db: Database,
  held: string | undefined,
): string | undefined {
  const own = readOwn(db, held);
  if (!own) return undefined;
  return folderDigest(
    Array.from(
      readManifest(db),
      ([path, entry]) => [path, own.get(path) ?? entry.digest] as const,
    ),
  );
}
