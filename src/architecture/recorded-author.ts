// SPDX-License-Identifier: MIT
// Whose name a recorded change carries. It goes into Git with the design, so
// it is the one Git has already, never the account's login name.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { nameInGit } from "../project/git-name.js";
import { designFolder } from "../storage/layout.js";
import { originWithLoginName, unknownAuthor } from "../storage/writer.js";
import { unpackText, packedText } from "../storage/packed-text.js";
import { setMeta } from "./design-marks.js";
import { fileName } from "./design-text.js";
import type { Origin, RecordedChange } from "../storage/recorded-history.js";
import type { ArchitectureStore } from "./store.js";

/** The name for a change made now. */
export async function authorHere(root: string): Promise<string> {
  const name = await nameInGit(root, new AbortController().signal).catch(
    () => undefined,
  );
  return name ?? unknownAuthor;
}

/**
 * Before a save writes the folder: a change this machine recorded with the
 * login name, whose file is not there, gets the name of whoever works here
 * now, in the store too, which holds what the folder does. One with a file
 * keeps it. Whichever way it came: recorded by an earlier version, brought by
 * an archive, or its folder was deleted to be rid of the name.
 * Another checkout can hold the change with the old name: a change is told
 * apart by its ID, and a changed file is loaded as any change of the folder.
 */
export async function dropLoginName(
  store: ArchitectureStore,
  /** The changes recorded since the folder was held (`trackedChanges`), or
   * null for all: where that is not known, or it is another folder. */
  seen: readonly string[] | null,
) {
  const { db, projectRoot } = store;
  const origin = originWithLoginName(projectRoot);
  if (!origin) return;
  const history = join(projectRoot, designFolder, "history");
  const ids = seen ?? everyChange(db);
  const old = rowsWith(db, origin, ids).filter(
    ({ id }) => !existsSync(join(history, `${fileName(id)}.json`)),
  );
  if (old.length)
    await nameRows(store, origin, old, await authorHere(projectRoot));
}
export interface NamedRow {
  id: string;
  text: string;
  isPacked: boolean;
}
/** Those of these changes that this machine recorded under `origin`. */
export function rowsWith(
  db: ArchitectureStore["db"],
  origin: Origin,
  ids: Iterable<string>,
): NamedRow[] {
  const was = JSON.stringify(origin);
  const read = db.prepare("SELECT body FROM recorded_changes WHERE id = ?");
  const rows: NamedRow[] = [];
  for (const id of ids) {
    const row = read.get(id);
    if (!row) continue;
    const text = unpackText(row.body, 2 ** 30);
    if (text.includes(was))
      rows.push({ id, text, isPacked: typeof row.body !== "string" });
  }
  return rows;
}
export const everyChange = (db: ArchitectureStore["db"]) =>
  db
    .prepare("SELECT id FROM recorded_changes")
    .all()
    .map((row) => String(row.id));
/** Gives these changes another author, in one transaction. */
export const nameRows = (
  store: ArchitectureStore,
  origin: Origin,
  rows: readonly NamedRow[],
  author: string,
  also?: () => void,
) =>
  setMeta(store, {}, () => {
    const was = JSON.stringify(origin),
      now = JSON.stringify({ ...origin, author });
    const write = store.db.prepare(
      "UPDATE recorded_changes SET body=? WHERE id=?",
    );
    for (const { id, text, isPacked } of rows) {
      const named = text.replace(was, () => now);
      write.run(isPacked ? packedText(named) : named, id);
    }
    also?.();
  });

/** Changes as they are shown, or leave this machine in an archive: those it
 * recorded before 0.10.0 with the name of whoever works here now in place of the login name.
 * Changes are told apart by their IDs alone, so a project that has one with
 * the old name takes the archive as before. */
export async function withoutLoginName<
  T extends Pick<RecordedChange, "origin">,
>(root: string, changes: readonly T[]): Promise<T[]> {
  const old = originWithLoginName(root);
  const isOld = ({ origin }: T) =>
    old?.machine === origin.machine && old.author === origin.author;
  if (!changes.some(isOld)) return [...changes];
  const author = await authorHere(root);
  return changes.map((change) =>
    isOld(change)
      ? { ...change, origin: { ...change.origin, author } }
      : change,
  );
}
