// SPDX-License-Identifier: MIT
/** The vouch's renewal check (design-renew.ts), on a thread of its own:
 * whether the design folder holds exactly the manifest the store keeps of
 * it, by the same file-by-file check a read makes (`heldFolderCheck`), and
 * the folders it read. Read-only: it opens the store read-only, reads the
 * manifest a page at a time (no read lock held while it walks), and never
 * loads, reconciles or writes. Asked a checkout, it answers; it waits for
 * the next until it is ended. Asked to check a checkout alongside a load
 * (`folderAsRead`), it compares the folder with what it read last instead,
 * as the load will leave the store holding nothing yet. */
import "../shared/quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import {
  heldFolderCheck,
  type Manifest,
  manifestOfHeldDigest,
  streamedDigest,
  walkedFolders,
} from "./design-folder.js";
import { settledKey } from "../shared/file-stat.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { heldDigestOf } from "./design-vouch.js";

export interface RenewAsk {
  id: number;
  root: string;
  /** "check": the folder's digest as `folderAsRead` finds it; "forget":
   * drop what it read (no answer). Otherwise: `folderHoldsManifest`. */
  alongside?: "check" | "forget" | undefined;
}
export interface RenewFound {
  matched: boolean;
  folders: string[];
  /** The held digest the folder was compared with, read before the
   * manifest's first page and again after the walk; null when there is
   * none or the two differ. */
  digest: string | null;
}
/** The folder's digest (null when there is no folder) and the folders the
 * check read. */
export interface FolderRead {
  digest: string | null;
  folders: string[];
}
export type RenewAnswer =
  | ({ id: number } & (RenewFound | FolderRead))
  | { id: number; error: string };

/** Per checkout, what `folderAsRead` read last: the folder's manifest and
 * digest. */
const read = new Map<string, { manifest: Manifest; digest: string }>();

function* rowsOf(manifest: Manifest): Generator<[string, string]> {
  for (const [path, entry] of manifest) yield [path, entry.stat];
}

/** The digest of `root`'s folder, from each file's text: read in full the
 * first time. After that the folder is compared with what was read last by
 * the file-by-file check a read makes (`heldFolderCheck`), which keeps no
 * state of the folder; only when it differs is it read again, a file whose
 * stat key is still its entry's excepted (an entry modified within the
 * racy window keeps none, as in the store's manifest: `settledKey`). */
export function folderAsRead(root: string): FolderRead {
  const folders = new Set<string>();
  const last = read.get(root);
  if (last) {
    const { manifest } = last;
    let same = false;
    try {
      const check = walkedFolders.run(folders, () =>
        heldFolderCheck(
          root,
          rowsOf(manifest),
          (path) => manifest.get(path)?.digest,
          (paths) => paths.every((path) => manifest.has(path)),
        ),
      );
      same =
        !!check && check.files === check.rows && check.known === check.files;
    } catch {
      // A folder the check leaves to a walk in order: read below.
    }
    if (same) return { digest: last.digest, folders: [...folders] };
    folders.clear();
  }
  // Kept as it is read, one entry per file, with no state of the folder.
  const started = BigInt(Date.now()) * 1_000_000n,
    manifest: Manifest = new Map();
  const found = walkedFolders.run(folders, () =>
    streamedDigest(
      root,
      (path) => last?.manifest.get(path),
      true,
      (path, file) =>
        manifest.set(path, {
          digest: file.digest,
          stat: settledKey(file.stat, file.modifiedNs, started),
        }),
    ),
  );
  if (!found?.digest) {
    read.delete(root);
    return { digest: null, folders: [] };
  }
  read.set(root, { manifest, digest: found.digest });
  return { digest: found.digest, folders: [...folders] };
}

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

parentPort?.on("message", ({ id, root, alongside }: RenewAsk) => {
  if (alongside === "forget") {
    read.delete(root);
    return;
  }
  let answer: RenewAnswer;
  try {
    answer = {
      id,
      ...(alongside ? folderAsRead(root) : folderHoldsManifest(root)),
    };
  } catch (error) {
    answer = { id, error: String(error) };
  }
  parentPort!.postMessage(answer);
});
