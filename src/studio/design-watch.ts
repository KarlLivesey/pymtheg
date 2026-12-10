// SPDX-License-Identifier: MIT
/** Brings a change made to the design files outside Studio (an editor, a
 * checkout, the CLI or MCP) to open Studio screens. The folder is watched
 * as auto-sync watches a project (`watchProject`); a notice loads it as a
 * read would (`loadDesignTextForRead`), with the planning watch held, as
 * for Studio's own writes, so the store change the load makes is announced
 * by the planning refresh. A folder the load refuses (a file that does not
 * parse, say) changes no store: the screens are told anyway (`announce`,
 * "refused"), and their own checked reads report why; the first load that
 * succeeds after one is announced too ("loaded"), changed store or not, so
 * an undone edit clears the error. Notices during a load ask for one more
 * load after it, so a burst of edits costs at most two loads. A load
 * waiting for the design lock (another process writing) is abandoned when
 * Studio closes. Where the folder cannot be watched, reads still load it
 * before answering. */
import { join } from "node:path";
import { loadDesignText } from "../architecture/design-sync.js";
import { closeWatch, watchProject, type ProjectWatch } from "../graph/watch.js";
import { designFolder } from "../storage/layout.js";
import { ownNotice } from "../architecture/design-vouch.js";
import { holdPlanning, type PlanningWatch } from "./planning-watch.js";

/** What a watch load found, as announced. */
export type DesignOutcome = "loaded" | "refused";

export interface DesignWatch {
  root: string;
  planning: PlanningWatch;
  /** Tells open screens of a load's outcome (a planning event). */
  announce: (outcome: DesignOutcome) => Promise<void>;
  /** The last load's outcome; null before the first. */
  outcome: DesignOutcome | null;
  /** Stops a load's wait for the design lock when Studio closes. */
  abort: AbortController;
  /** The folder's watch; none while the folder is missing or unwatchable. */
  watch: ProjectWatch | null;
  /** Why the folder is not watched (missing, or the watch refused or
   * ended), while `watch` is null. */
  unavailable: string | null;
  /** Notices received, counted; and how many of them the last finished
   * load covers. Equal while watched: every edit noticed is loaded. */
  noticed: number;
  handled: number;
  /** Starting a watch: one at a time. */
  starting: Promise<void> | null;
  /** The load under way, if any. */
  loading: Promise<void> | null;
  /** A notice came during that load: load once more after it. */
  again: boolean;
  closed: boolean;
}

/** Watches the design folder of `root`, when it can; resolves once the
 * watch holds, so an edit made after it is noticed. */
export async function watchDesign(
  root: string,
  planning: PlanningWatch,
  announce: (outcome: DesignOutcome) => Promise<void>,
): Promise<DesignWatch> {
  const design: DesignWatch = {
    root,
    planning,
    announce,
    outcome: null,
    abort: new AbortController(),
    watch: null,
    unavailable: null,
    noticed: 0,
    handled: 0,
    starting: null,
    loading: null,
    again: false,
    closed: false,
  };
  await startDesignWatch(design, false);
  return design;
}

/** Starts the watch if the folder is there and nothing watches it yet. A
 * folder made after Studio started (the first design write) is watched
 * from the planning change that write makes, and loaded once then: an
 * edit made before its watch held is not missed. */
export function startDesignWatch(
  design: DesignWatch,
  catchUp = true,
): Promise<void> {
  if (design.closed || design.watch) return Promise.resolve();
  return (design.starting ??= (async () => {
    // Every folder the design scan reads is watched (design-folder.ts).
    const watch = await watchProject(
      join(design.root, designFolder),
      undefined,
      // A notice of this process's own save is not a change (design-vouch.ts).
      (path) => {
        if (!ownNotice(design.root, path, () => noticed(design)))
          noticed(design);
      },
      (reason) => {
        design.watch = null;
        design.unavailable = reason;
      },
      { everything: true },
    );
    if ("unavailable" in watch) {
      design.unavailable = watch.unavailable;
      return;
    }
    design.unavailable = null;
    if (design.closed) closeWatch(watch);
    else {
      design.watch = watch;
      if (catchUp) noticed(design);
    }
  })().finally(() => {
    design.starting = null;
  }));
}

function noticed(design: DesignWatch): void {
  if (design.closed) return;
  design.noticed++;
  if (design.loading) {
    design.again = true;
    return;
  }
  design.loading = (async () => {
    do {
      design.again = false;
      const upTo = design.noticed;
      await load(design);
      design.handled = upTo;
    } while (design.again && !design.closed);
  })().finally(() => {
    design.loading = null;
  });
}

async function load(design: DesignWatch): Promise<void> {
  const settle = holdPlanning(design.planning);
  let outcome: DesignOutcome = "loaded";
  try {
    // As a read loads it (keeping no stat keys), its lock wait stoppable.
    await loadDesignText(design.root, undefined, false, design.abort.signal);
  } catch {
    outcome = "refused";
  } finally {
    // Announces the store change the load made, if any; once Studio is
    // closing, nothing is announced and close does not wait for it.
    if (design.closed) void settle();
    else await settle();
  }
  if (design.closed) return;
  const before = design.outcome;
  design.outcome = outcome;
  if (outcome === "refused" || before === "refused")
    await design.announce(outcome);
}

/** Stops watching; resolves once a load under way has ended (one waiting
 * for the design lock stops waiting). */
export async function stopDesignWatch(design: DesignWatch): Promise<void> {
  design.closed = true;
  design.abort.abort();
  if (design.watch) closeWatch(design.watch);
  design.watch = null;
  design.unavailable = "Studio closed";
  await design.starting;
  await design.loading;
}
