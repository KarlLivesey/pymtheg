// SPDX-License-Identifier: MIT
/** The last plan, shown while the design files cannot be loaded: a read on a
 * screen goes on with what the store has, and says so. Needs the load only as a
 * function (`orLastPlan`). Holds, per checkout on a screen, why its folder was
 * refused, what waits for a choice and when it was looked at. */
import type {
  DesignQuestion,
  DesignWaiting,
} from "../shared/design-questions.js";
import { openDatabase, storagePath } from "../storage/local.js";
import { storeExists } from "./design-check.js";
import {
  type Manifest,
  manifestOf,
  noManifest,
  scanDesignFolder,
  stateDigest,
} from "./design-folder.js";
import { holdsDesignLock } from "./design-lock.js";
import { AskAPerson, questionsDigest } from "./design-question.js";
import {
  heldDigest,
  noticesSoFar,
  vouchClock,
  watchMark,
} from "./design-vouch.js";
import { ArchitectureConflict } from "./import-merge.js";
import { activeRevisionId } from "./store-records.js";

export interface LastPlan {
  /** Why the design files cannot be loaded; null when they are. */
  refused: string | null;
  /** They could be, and a person has to choose which of two texts goes on. */
  asks: boolean;
  /** Whether there is an earlier plan, which is then shown. */
  shown: boolean;
  /** Counts what is said here: a higher one is newer. 0 while the files were
   * never refused. */
  count: number;
}

/** Checkouts shown on a screen: while the folder cannot be loaded (a merge
 * with conflicts, a file that is no JSON), the plan is shown as the store has
 * it, with why beside it. Anyone else's read is refused: nobody acts on an
 * older plan without knowing. Saving is refused for all. */
interface Screen extends LastPlan {
  /** What waits for a person's choice (design-question.ts). */
  questions: readonly DesignQuestion[];
  users: number;
  /** The folder that was refused, once it was looked at twice: while it is
   * the same, and the store holds the same, it is refused still. */
  folder: { manifest: Manifest; digest: string; held: string | null } | null;
  /** When it was last looked at. */
  at: number;
  notices: number | undefined;
}

const screens = new Map<string, Screen>();

/** How long reads share one look at a folder that is refused, while its watch
 * notices nothing. Without a watch each looks for itself. */
const sharedLookMs = 1000;

/** Has this process's reads of `root` go on with the store's plan while the
 * folder cannot be loaded; returns the function that ends it. */
export function readWhileRefused(root: string): () => void {
  const screen = screens.get(root) ?? {
    refused: null,
    asks: false,
    shown: true,
    count: 0,
    questions: [],
    users: 0,
    folder: null,
    at: 0,
    notices: undefined,
  };
  screen.users++;
  screens.set(root, screen);
  return () => {
    if (!--screen.users) screens.delete(root);
  };
}

/** Whether the plan that is read is an older one, as the last read found it. */
export function lastPlanRead(root: string): LastPlan {
  const { refused, asks, shown, count } = screens.get(root) ?? {
    refused: null,
    asks: false,
    shown: true,
    count: 0,
  };
  return { refused, asks, shown, count };
}

/** What waits for a person's choice, as the last read found it. */
export function designWaits(root: string): Omit<DesignWaiting, "saved"> {
  const questions = screens.get(root)?.questions ?? [];
  return { questions, seen: questionsDigest(questions) };
}

function sayLastPlan(
  screen: Screen,
  refused: string | null,
  shown: boolean,
  asks = false,
) {
  if (screen.refused !== refused || screen.shown !== shown) screen.count++;
  Object.assign(screen, { refused, asks, shown });
}

/** The folder as it is, by its files' stat keys where they are known. */
function folderSeen(root: string, screen: Screen): Screen["folder"] {
  try {
    const known = screen.folder?.manifest ?? noManifest(),
      state = scanDesignFolder(root, known, false);
    return (
      state && {
        manifest: manifestOf(state),
        digest: stateDigest(state),
        held: heldDigest(root),
      }
    );
  } catch {
    return null;
  }
}

/** Whether the store has a plan to go on with. */
async function hasPlan(root: string) {
  if (!(await storeExists(root))) return false;
  const db = openDatabase(storagePath(root, "planning"), { readOnly: true });
  try {
    return activeRevisionId(db) !== null;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/**
 * What `load` gives, a read's load of the folder; while the folder is refused
 * and `root` is on a screen (`readWhileRefused`), "current": the read goes on
 * with the plan as the store has it, and a folder that is still the refused one
 * is not loaded again. Any other failure is `load`'s own, passed on.
 */
export async function orLastPlan<T>(
  root: string,
  load: () => Promise<T>,
): Promise<T | "current"> {
  const screen = holdsDesignLock(root) ? undefined : screens.get(root);
  if (!screen) return load();
  let folder: Screen["folder"] = null;
  if (screen.refused !== null && screen.shown) {
    await noticesSoFar(root);
    const { at, notices } = screen;
    if (
      notices !== undefined &&
      notices === watchMark(root)?.notices &&
      vouchClock() - at < sharedLookMs
    )
      return "current";
    // Looked at before it is loaded: a file mended in between is loaded, or
    // is another folder at the next look.
    folder = folderSeen(root, screen);
    if (
      folder &&
      folder.digest === screen.folder?.digest &&
      folder.held === screen.folder.held
    ) {
      Object.assign(screen, {
        folder,
        at: vouchClock(),
        notices: watchMark(root)?.notices,
      });
      return "current";
    }
  }
  const notices = watchMark(root)?.notices;
  try {
    const result = await load();
    sayLastPlan(screen, null, true);
    Object.assign(screen, { folder: null, questions: [] });
    return result;
  } catch (error) {
    if (!(error instanceof ArchitectureConflict)) throw error;
    const shown = await hasPlan(root);
    sayLastPlan(screen, error.message, shown, error instanceof AskAPerson);
    const questions = error instanceof AskAPerson ? error.questions : [];
    Object.assign(screen, { folder, questions, at: vouchClock(), notices });
    if (!shown) throw error;
    return "current";
  }
}
