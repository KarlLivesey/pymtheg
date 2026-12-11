// SPDX-License-Identifier: MIT
/** The vouch's renewal check (design-renew.ts), on a thread of its own:
 * whether the design folder holds exactly the manifest the store keeps of
 * it, by the same file-by-file check a read makes (`heldFolderCheck`), and
 * the folders it read. Read-only: it opens the store read-only, reads the
 * manifest a page at a time (no read lock held while it walks), and never
 * loads, reconciles or writes. Asked a checkout, it answers; it waits for
 * the next until it is ended. Asked to check a checkout alongside a load
 * (`folderAsRead`), it compares the folder with what it read last instead,
 * as the store holds nothing of the load's yet. */
import "../shared/quiet-warnings.js";
import { parentPort } from "node:worker_threads";
import { createHash } from "node:crypto";
import {
  designFiles,
  type FolderFile,
  heldFolderCheck,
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

/** Per checkout, what `folderAsRead` found last: the folder's digest, and
 * the digest of every file's path and stat key (null when a file was
 * modified within the racy window then: its key does not prove it
 * unchanged since). Nothing is kept per file. */
const read = new Map<string, { digest: string; stats: string | null }>();

/** Digests files' paths and stat keys as they are met, in path order;
 * `end` gives null when one was modified within the racy window before
 * `started` (`settledKey`). */
function statsDigest(started: bigint) {
  const stats = createHash("sha256");
  let racy = false;
  return {
    add: (path: string, file: FolderFile) => {
      stats.update(path).update("\u0000").update(file.stat).update("\u0000");
      racy ||= settledKey(file.stat, file.modifiedNs, started) === "";
    },
    end: (): string | null => (racy ? null : stats.digest("hex")),
  };
}

/** The digest of `root`'s folder, from each file's text. When every file's
 * path and stat key is as when it was last read, it is that read's digest,
 * and no file is read (the trust a manifest's stat keys give); otherwise
 * every file is read again. Both walks hold one directory's names at a
 * time (`designFiles`), and nothing per file is kept between them. */
export function folderAsRead(root: string): FolderRead {
  const folders = new Set<string>();
  const last = read.get(root);
  if (last?.stats) {
    const stats = statsDigest(BigInt(Date.now()) * 1_000_000n);
    const files = walkedFolders.run(folders, () => {
      const files = designFiles(root, () => undefined, false, true);
      if (files) for (const [path, file] of files) stats.add(path, file);
      return files;
    });
    if (files && stats.end() === last.stats)
      return { digest: last.digest, folders: [...folders] };
    folders.clear();
  }
  read.delete(root);
  const stats = statsDigest(BigInt(Date.now()) * 1_000_000n);
  const found = walkedFolders.run(folders, () =>
    streamedDigest(root, () => undefined, true, stats.add),
  );
  if (!found?.digest) return { digest: null, folders: [] };
  read.set(root, { digest: found.digest, stats: stats.end() });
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
