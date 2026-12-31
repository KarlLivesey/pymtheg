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
  const old = rowsWith(db, (found) => isSameOrigin(found, origin), ids).filter(
    ({ id }) => !existsSync(join(history, `${fileName(id)}.json`)),
  );
  if (old.length) await nameRows(store, old, await authorHere(projectRoot));
}
export interface NamedRow {
  id: string;
  text: string;
  isPacked: boolean;
}
/** The origin a recorded change's text has, and where: by what it says, as a
 * file laid out anew, or with its keys in another order, keeps its layout. A
 * long change's first piece is no whole JSON. */
const written = /("origin"\s*:\s*)(\{(?:[^{}"]|"(?:[^"\\]|\\.)*")*\})/s;
export const originIn = (text: string): Origin | undefined => {
  const found = written.exec(text)?.[2];
  return found === undefined ? undefined : (JSON.parse(found) as Origin);
};
const withAuthor = (text: string, author: string) =>
  text.replace(
    written,
    (_, key: string, origin: string) =>
      key + JSON.stringify({ ...(JSON.parse(origin) as Origin), author }),
  );
/** Whether two origins say the same of who and where. */
export const isSameOrigin = (a: Origin, b: Origin | undefined) =>
  a.machine === b?.machine && a.actor === b.actor && a.author === b.author;

/** Those of these changes whose origin `is` so. */
export function rowsWith(
  db: ArchitectureStore["db"],
  is: (origin: Origin) => boolean,
  ids: Iterable<string>,
): NamedRow[] {
  const read = db.prepare("SELECT body FROM recorded_changes WHERE id = ?");
  const rows: NamedRow[] = [];
  for (const id of ids) {
    const row = read.get(id);
    if (!row) continue;
    const text = unpackText(row.body, 2 ** 30);
    const origin = originIn(text);
    if (origin && is(origin))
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
  rows: readonly NamedRow[],
  author: string,
  also?: () => void,
) =>
  setMeta(store, {}, () => {
    const write = store.db.prepare(
      "UPDATE recorded_changes SET body=? WHERE id=?",
    );
    for (const { id, text, isPacked } of rows) {
      const named = withAuthor(text, author);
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
  const isOld = ({ origin }: T) => !!old && isSameOrigin(origin, old);
  if (!changes.some(isOld)) return [...changes];
  const author = await authorHere(root);
  return changes.map((change) =>
    isOld(change)
      ? { ...change, origin: { ...change.origin, author } }
      : change,
  );
}
