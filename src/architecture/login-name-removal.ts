// SPDX-License-Identifier: MIT
// `pymtheg history remove-login-name`: versions before 0.10.0 recorded each
// change of the design with the account's login name, which went into Git with
// it. It is never shown here: people paste what a command says.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLocalTrust } from "../project/local-trust.js";
import { designFolder } from "../storage/layout.js";
import type { RecordedChange } from "../storage/recorded-history.js";
import { originWithLoginName, unknownAuthor } from "../storage/writer.js";
import { planningExists, withWriteStore } from "./code-links-store.js";
import { tracksDesignChanges } from "./design-next.js";
import { withHistoryStore } from "./history-maintenance.js";
import {
  authorHere,
  everyChange,
  nameRows,
  rowsWith,
} from "./recorded-author.js";

/** What `removeLoginName` did, or would do. */
export interface LoginNameRemoval {
  /** How many recorded changes carried the login name. */
  changes: number;
  /** Their files in the design folder. */
  files: string[];
  /** The name they carry instead; left out where Git has the login name too. */
  name?: string;
  /** Why no name of Git's stands there, if none does. */
  noName?: "not trusted" | "no name in Git";
  /** Git has the login name too: nothing would be another. */
  isSameName?: true;
  applied: boolean;
}
/** What would be done, without a write, and without loading the folder. */
export async function previewLoginNameRemoval(
  root: string,
  signal: AbortSignal,
): Promise<LoginNameRemoval> {
  const origin = originWithLoginName(root);
  const name = await authorHere(root);
  const isTrusted = (await readLocalTrust(root))?.trust === "trusted";
  const ids = new Set<string>();
  const files = new Set<string>();
  if (origin) {
    if (await planningExists(root))
      await withHistoryStore(root, false, signal, ({ db }) => {
        for (const { id } of rowsWith(db, origin, everyChange(db))) ids.add(id);
      });
    // Files of a branch or a pull that the store has not loaded yet.
    const was = JSON.stringify(origin);
    const history = join(root, designFolder, "history");
    for (const file of existsSync(history) ? readdirSync(history) : []) {
      if (!file.endsWith(".json")) continue;
      const text = readFileSync(join(history, file), "utf8");
      if (!text.includes(was)) continue;
      files.add(`${designFolder}/history/${file}`);
      ids.add((JSON.parse(text) as RecordedChange).id);
    }
  }
  return {
    changes: ids.size,
    files: [...files].sort(),
    ...(origin?.author === name ? { isSameName: true as const } : { name }),
    ...(name === unknownAuthor && {
      noName: isTrusted
        ? ("no name in Git" as const)
        : ("not trusted" as const),
    }),
    applied: false,
  };
}
/**
 * Gives every change that this machine recorded with the login name the name
 * of whoever works here now, in the store and in its file, as one design save:
 * what is stopped between the two, the next save finishes. The change itself
 * and its ID stay.
 */
export async function removeLoginName(
  root: string,
  signal: AbortSignal,
): Promise<LoginNameRemoval> {
  const before = await previewLoginNameRemoval(root, signal);
  const { name } = before,
    origin = originWithLoginName(root);
  if (name === undefined || !origin) return before;
  // Also with nothing left: a save that was cut off is finished by this one.
  const changes = await withWriteStore(root, { signal }, async (store) => {
    if (!store) return 0;
    const { db } = store;
    const rows = rowsWith(db, origin, everyChange(db));
    if (rows.length)
      await nameRows(store, origin, rows, name, () => {
        if (!tracksDesignChanges(db)) return;
        const track = db.prepare(
          "INSERT OR IGNORE INTO design_text_changes VALUES (?)",
        );
        for (const { id } of rows) track.run(id);
      });
    return rows.length;
  });
  return { ...before, changes: changes || before.changes, applied: true };
}
