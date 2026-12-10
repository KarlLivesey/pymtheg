// SPDX-License-Identifier: MIT
/** The vouch's renewal check (design-renew.ts), on a thread of its own:
 * whether the design folder holds exactly the manifest the store keeps of
 * it, by the same file-by-file check a read makes (`heldFolderCheck`), and
 * the folders it read. Read-only: it opens the store read-only, reads the
 * manifest a page at a time (no read lock held while it walks), and never
 * loads, reconciles or writes. Asked a checkout, it answers; it waits for
 * the next until it is ended. */
import "../shared/quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import {
  heldFolderCheck,
  manifestOfHeldDigest,
  walkedFolders,
} from "./design-folder.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { heldDigestOf } from "./design-vouch.js";

export interface RenewAsk {
  id: number;
  root: string;
}
export interface RenewFound {
  matched: boolean;
  folders: string[];
  /** The held digest the folder was compared with, read before the
   * manifest's first page and again after the walk; null when there is
   * none or the two differ. */
  digest: string | null;
}
export type RenewAnswer =
  | ({ id: number } & RenewFound)
  | { id: number; error: string };

/** Whether `root`'s folder holds exactly its store's manifest. */
export function folderHoldsManifest(root: string): RenewFound {
  const folders = new Set<string>();
  const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
  try {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='design_text_files'")
        .get() ||
      !manifestOfHeldDigest(db)
    )
      return { matched: false, folders: [], digest: null };
    const before = heldDigestOf(db);
    const page = db.prepare(
      "SELECT path, stat FROM design_text_files WHERE path > ? ORDER BY path LIMIT 1024",
    );
    page.setReturnArrays(true);
    const rows = function* (): Generator<[string, string]> {
      let after = "";
      for (;;) {
        const read = page.all(after) as unknown as [string, string][];
        if (!read.length) return;
        yield* read;
        after = read[read.length - 1]![0];
      }
    };
    const digest = db.prepare(
      "SELECT digest FROM design_text_files WHERE path = ?",
    );
    const unlisted = db.prepare(
      "SELECT count(*) AS n FROM json_each(?) AS j WHERE NOT EXISTS (SELECT 1 FROM design_text_files WHERE path = j.value)",
    );
    let check;
    try {
      check = walkedFolders.run(folders, () =>
        heldFolderCheck(
          root,
          rows(),
          (path) => {
            const row = digest.get(path);
            return row && String(row.digest);
          },
          (paths) => Number(unlisted.get(JSON.stringify(paths))?.n) === 0,
        ),
      );
    } catch {
      // A folder the check leaves to a walk in order: not a match.
      return { matched: false, folders: [], digest: null };
    }
    const after = heldDigestOf(db);
    return {
      matched:
        !!check && check.files === check.rows && check.known === check.files,
      folders: [...folders],
      digest: before === after ? before : null,
    };
  } finally {
    db.close();
  }
}

parentPort?.on("message", ({ id, root }: RenewAsk) => {
  let answer: RenewAnswer;
  try {
    answer = { id, ...folderHoldsManifest(root) };
  } catch (error) {
    answer = { id, error: String(error) };
  }
  parentPort!.postMessage(answer);
});
