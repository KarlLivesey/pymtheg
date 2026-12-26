// SPDX-License-Identifier: MIT
/** The design before and after a write to the store: what was changed outside
 * is loaded first, and what was saved is in the files afterwards, or the error
 * says what is not. Needs the load (design-load.ts) and the save
 * (design-save.ts). Holds no state. */
import { dirname } from "node:path";
import { fileErrorText, isFileError, rootsOf } from "../shared/file-errors.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import { changedName, isVersion, orderFile } from "./design-belongs.js";
import { noManifest, readManifest, scanDesignFolder } from "./design-folder.js";
import { type LoadResult, loadDesignText } from "./design-load.js";
import { meta, writing } from "./design-marks.js";
import { fullNext } from "./design-next.js";
import { ownHeld } from "./design-own.js";
import { saveDesignText } from "./design-save.js";
import {
  comparesItsFiles,
  noticesSoFar,
  readVouch,
  verifying,
} from "./design-vouch.js";
import { ArchitectureConflict } from "./import-merge.js";
import type { ArchitectureStore } from "./store.js";

/** `saveDesignText` at the end of a write. A folder changed outside since the
 * write looked at it is not written over: it is checked in full, which loads
 * the change beside this one, or refuses where the two do not go together.
 * What is then not in the folder is never said to be saved. */
export async function saveWrittenDesign(
  store: ArchitectureStore,
  writer?: HistoryWriter,
) {
  try {
    await writeSavedDesign(store, writer);
  } catch (error) {
    if (!isFileError(error)) throw error;
    // A full disk, say. The store has the change already.
    const { code, syscall, path } = error;
    const file = path?.endsWith(".tmp") ? dirname(path) : path;
    throw Object.assign(
      Error(
        `This change is saved in Pymtheg${notWritten(store)}. The design files could not be written: ${fileErrorText({ code, syscall, ...(file ? { path: file } : {}) }, rootsOf(store.projectRoot))} They are written as soon as that is mended; nothing has to be saved again.`,
        { cause: error },
      ),
      { code },
    );
  }
}

/** ", but not in all of the design files (without it: R3, Version v2)": which
 * files of a save are still to be written. */
function notWritten(store: ArchitectureStore): string {
  const isPartly = meta(store, writing) !== undefined;
  const folder = scanDesignFolder(store.projectRoot, noManifest(), false),
    { digests } = fullNext(store),
    own = ownHeld(store.db),
    held = readManifest(store.db);
  const left = [...digests].flatMap(([path, digest]) => {
    const file = folder?.get(path);
    if (file && (file.digest === digest || own.get(path) === digest)) return [];
    // Only what this store changed: another is the outside change itself.
    const isChanged = held.get(path)?.digest !== digest;
    return isChanged && !path.startsWith("history/") ? [fileWords(path)] : [];
  });
  // And those it removed that are still there.
  for (const path of held.keys())
    if (!digests.has(path) && folder?.has(path)) left.push(fileWords(path));
  const names = [...new Set(left)];
  if (!names.length) return "";
  const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
  return `, but not in ${isPartly ? "all of " : ""}the design files (without it: ${names.slice(0, 5).join(", ")}${more})`;
}

const fileWords = (path: string) =>
  isVersion(path)
    ? `Version ${changedName(path)}`
    : path === orderFile
      ? "the order"
      : path.startsWith("links/")
        ? "a code link"
        : changedName(path).replace(/^documents\//, "");

async function writeSavedDesign(
  store: ArchitectureStore,
  writer?: HistoryWriter,
) {
  if ((await saveDesignText(store)) !== "changed-outside") return;
  try {
    await loadDesignTextForWrite(store.projectRoot, writer, undefined, true);
  } catch (error) {
    if (!(error instanceof ArchitectureConflict)) throw error;
    // What it says it left alone is the folder: the change itself is saved.
    const said = new ArchitectureConflict(
      `This change is saved in Pymtheg${notWritten(store)}: the files were changed outside in the same moment, and what was changed there was left as it is. ${error.message.replace(" Nothing was changed.", "")}`,
      { cause: error },
    );
    // What to do about it stays the same: ask the person, say.
    const { code, action } = error as { code?: unknown; action?: unknown };
    throw Object.assign(said, code ? { code } : {}, action ? { action } : {});
  }
  if ((await saveDesignText(store)) === "changed-outside")
    throw new ArchitectureConflict(
      "The design files were changed outside Pymtheg while this was being saved, and this change is not in them. Check the current design, then save again.",
    );
}

/**
 * `loadDesignText` for a write, under the design lock. While the folder's
 * watch vouches for it as it would for a read (`readVouch`, every notice so
 * far taken first), no other file is looked at: the save itself looks at each
 * file it writes or removes before it commits (design-look.ts) and again
 * before it replaces it (`heldSave`). A change to another file whose notice
 * was lost is found by the next full check, as one made right after this
 * save would be. Otherwise the full check. When the watch vouched for the whole
 * time it ran (`verifying`, as a read's full check), it vouches for later
 * reads as that check would, from its start: the save that follows carries
 * it to the folder it leaves (`savingOwnFiles`), so the read after a write
 * need not check the folder again within `vouchLifetimeMs` of this check.
 */
export async function loadDesignTextForWrite(
  root: string,
  writer?: HistoryWriter,
  signal?: AbortSignal,
  /** Look at every file whatever the watch says: it missed a change. */
  inFull = false,
): Promise<LoadResult | "vouched"> {
  if (!inFull) {
    await noticesSoFar(root);
    const vouch = readVouch(root);
    // A renewal started here would be ended by this save's own change: the
    // read after it starts one. A save that could not compare its files
    // would come back for the full check, so it has it now.
    if ((vouch === "fresh" || vouch === "renew") && comparesItsFiles(root))
      return "vouched";
  }
  const checked = await verifying(root, () =>
    loadDesignText(root, writer, true, signal),
  );
  if (checked.outcome.status === "rejected") {
    const { reason } = checked.outcome as { reason: unknown };
    if (reason instanceof ArchitectureConflict) reason.ofDesignFiles = true;
    throw reason;
  }
  return checked.outcome.value;
}
