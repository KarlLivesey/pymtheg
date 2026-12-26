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
import { folderDigest, heldDigestMark as heldMark } from "./design-folder.js";

const table =
  "CREATE TABLE IF NOT EXISTS design_text_own (path TEXT PRIMARY KEY, digest TEXT NOT NULL)";
/** The meta row naming the folder digest the entries describe. */
const ownMark = "design-text-own";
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

/** The entries, when they describe the folder the store holds. */
export function ownHeld(db: Database): ReadonlyMap<string, string> {
  const held = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(heldMark)?.value;
  return readOwn(db, typeof held === "string" ? held : undefined) ?? new Map();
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

/** The own-text digest of `path`'s file when it is kept in its author's
 * form and the entries describe the folder the store holds. */
export function ownOf(db: Database, path: string): string | undefined {
  const held = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(heldMark)?.value;
  if (typeof held !== "string" || !ownDescribes(db, held)) return undefined;
  const row = db
    .prepare("SELECT digest FROM design_text_own WHERE path = ?")
    .get(path);
  return row ? String(row.digest) : undefined;
}

/** Whether the entries describe the folder the store holds (`held`, its
 * digest), read without the entries. */
export function ownDescribes(db: Database, held: string | undefined) {
  return (
    held !== undefined &&
    db.prepare("SELECT value FROM meta WHERE key = ?").get(ownMark)?.value ===
      held &&
    !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'design_text_own'")
      .get()
  );
}

/** Whether some file of the folder the store holds (`held`) is kept in its
 * author's form: the entries describe it and there is one. */
export function keepsAuthorForm(db: Database, held: string | undefined) {
  return (
    ownDescribes(db, held) &&
    !!db.prepare("SELECT 1 FROM design_text_own LIMIT 1").get()
  );
}

/** The folder as the store would write it (`heldRender`): each file's
 * digest, or its own text's where it is kept in its author's form. */
export function renderWithOwn(
  digests: Iterable<readonly [string, string]>,
  own: ReadonlyMap<string, string>,
): string {
  return folderDigest(
    Array.from(
      digests,
      ([path, digest]) => [path, own.get(path) ?? digest] as const,
    ),
  );
}
