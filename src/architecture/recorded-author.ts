// SPDX-License-Identifier: MIT
// Whose name a recorded change carries. It goes into Git with the design, so
// it is the one Git has already, never the account's login name.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { nameInGit } from "../project/git-name.js";
import { designFolder } from "../storage/layout.js";
import { originWithLoginName, unknownAuthor } from "../storage/writer.js";
import { readManifest } from "./design-folder.js";
import { meta, setMeta } from "./design-marks.js";
import { fileName } from "./design-text.js";
import type { RecordedChange } from "../storage/recorded-history.js";
import type { ArchitectureStore } from "./store.js";

/** The name for a change made now. */
export async function authorHere(root: string): Promise<string> {
  const name = await nameInGit(root, new AbortController().signal).catch(
    () => undefined,
  );
  return name ?? unknownAuthor;
}

const settled = "recorded-author";
/** Changes recorded before 0.10.0 that are not in the design folder yet would
 * still take the login name there: they get `author` instead, once. One with
 * a file keeps it as it is: a recorded change is never edited in Git. */
export async function dropLoginName(store: ArchitectureStore, author: string) {
  const { db, projectRoot } = store;
  if (meta(store, settled) !== undefined) return;
  const origin = originWithLoginName(projectRoot);
  if (!origin) return;
  await setMeta(store, { [settled]: "1" }, () => {
    const written = readManifest(db);
    const was = JSON.stringify(origin);
    const change = db.prepare(
      "UPDATE recorded_changes SET body = replace(body, ?, ?) WHERE id = ?",
    );
    for (const row of db
      .prepare("SELECT id FROM recorded_changes WHERE instr(body, ?) > 0")
      .all(was)) {
      const id = String(row.id),
        file = `history/${fileName(id)}.json`;
      if (
        written.has(file) ||
        existsSync(join(projectRoot, designFolder, file))
      )
        continue;
      change.run(was, JSON.stringify({ ...origin, author }), id);
    }
  });
}

/** Changes as they leave this machine in an archive: those it recorded before
 * 0.10.0 with the name of whoever works here now in place of the login name.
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
