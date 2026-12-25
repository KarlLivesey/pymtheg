// SPDX-License-Identifier: MIT
/** Studio's start before its server (server.ts): the checkout found, its
 * planning store and design folder watched, and its design loading. Its
 * modules are few, so the CLI begins it before Studio's server modules
 * load (cli/studio-startup.ts), and the load runs while they do. */
import { realpath, stat } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { findWorkspace } from "../project/workspace.js";
import { storageDirectory } from "../storage/local.js";
import { vouchForReads } from "../architecture/design-vouch.js";
import {
  shareReadCheck,
  readWhileWaiting,
} from "../architecture/design-sync.js";
import {
  type DesignLoad,
  type DesignLoadStopped,
  dropDesignLoad,
  runDesignLoad,
} from "./design-load-process.js";
import {
  holdPlanningForLoad,
  stopPlanningWatch,
  watchPlanning,
  type PlanningWatch,
} from "./planning-watch.js";
import {
  designCaughtUp,
  designSeen,
  designWord,
  startDesignWatch,
  stopDesignWatch,
  watchDesign,
  type DesignOutcome,
  type DesignWatch,
} from "./design-watch.js";

export interface StudioStart {
  /** The checkout Studio opened, and the file it was opened on, if any
   * (relative to the checkout). */
  root: string;
  file: string | null;
  planning: PlanningWatch;
  /** The design folder's watch (design-watch.ts). */
  design: DesignWatch;
  /** Ends reads' trust in the watch's word (design-vouch.ts). */
  withdraw: () => void;
  /** Settles once the start-up design load has ended. */
  loaded: Promise<void>;
  /** Tells open screens of a planning change; from the design folder's
   * watch, with what its load found (`designFiles`). Studio's server sets
   * it once it has screens to tell; there are none before. */
  announce: (extra?: { designFiles?: DesignOutcome }) => Promise<void>;
  /** Set once Studio starts closing: nothing more is announced. */
  closing: boolean;
}

/** Begins Studio's start on `path`, loading its design in `designLoad`'s
 * process (dropped if the start fails). */
export async function beginStudio(
  path: string,
  designLoad: DesignLoad | DesignLoadStopped,
): Promise<StudioStart> {
  let planning: PlanningWatch | undefined, design: DesignWatch | undefined;
  try {
    const input = await realpath(path);
    const root =
      (await findWorkspace(input))?.root ??
      ((await stat(input)).isDirectory() ? input : resolve(input, ".."));
    const file = (await stat(input)).isFile() ? relative(root, input) : null;
    const told: Pick<StudioStart, "announce" | "closing"> = {
      announce: async () => {},
      closing: false,
    };
    // A planning store change by any process tells open screens the head
    // revision, so they refresh records, versions and code links.
    planning = watchPlanning(root, async () => {
      if (told.closing) return;
      // The first design write makes the design folder: it is watched
      // before the change is announced, so an edit made after is noticed.
      if (design) await startDesignWatch(design);
      return told.announce();
    });
    // Its first look takes the state later looks compare with; the load
    // holds its looks (below), so that look is made first.
    await planning.ready;
    // The watch follows a design folder made or replaced later through its
    // parent (.pymtheg/), watched only if it exists when the watch is set:
    // made now, as Studio's recovery store (recovery.ts) makes it in any
    // case. One that cannot be made is that store's to report.
    try {
      storageDirectory(root, "drafts", true);
    } catch {
      // Not writable: the watch is set without its parent.
    }
    // An edit to the design files outside Studio is loaded and announced
    // as a planning change (design-watch.ts). Watched before the start-up
    // load reads the folder, and before anyone has the server's address.
    const watch = await watchDesign(root, planning, (designFiles) =>
      told.announce({ designFiles }),
    );
    design = watch;
    // Reads in this process take the watch's word that the folder has not
    // changed, while it can give one (design-vouch.ts).
    const distrust = vouchForReads(
      root,
      () => designWord(watch),
      () => designSeen(watch),
      () => designCaughtUp(watch),
    );
    // Two versions of a record close the plan to saving, not to reading.
    const close = readWhileWaiting(root);
    const withdraw = () => {
      distrust();
      close();
    };
    // The design is loaded now, by the check the first read would make, so
    // the first screen does not wait for all of it: a read arriving while
    // it runs shares it (design-sync.ts). It runs in a process of its own
    // (design-load-process.ts), so the page and every other request are
    // answered meanwhile. What it finished with is that read's; one that
    // did not finish leaves the read to check on its own. Start-up does not
    // wait. Like Studio's own writes, it holds the planning watch's looks:
    // the child's commits are announced once, when it ends, not each by a
    // look that would make this process load again meanwhile. Closing does
    // not wait for that look (it may queue behind one waiting for the
    // design lock), and a look once closing announces nothing.
    const stopLoad = watch.abort.signal,
      settle = holdPlanningForLoad(planning);
    const loaded = shareReadCheck(
      root,
      (read) => runDesignLoad(designLoad, root, stopLoad, read),
      stopLoad,
    )
      .then(
        () => undefined,
        () => undefined,
      )
      // A child that shared another's check instead was never told.
      .finally(() => dropDesignLoad(designLoad));
    void loaded.then(settle);
    return Object.assign(told, {
      root,
      file,
      planning,
      design: watch,
      withdraw,
      loaded,
    });
  } catch (error) {
    // A folder that cannot be watched, say: nothing it made is left running.
    dropDesignLoad(designLoad);
    if (design) await stopDesignWatch(design);
    if (planning) stopPlanningWatch(planning);
    throw error;
  }
}

/** Ends what `beginStudio` made: nothing more is announced, and the load
 * is stopped and has ended. Ending it again waits for the load's end. */
export async function endStudioStart(start: StudioStart): Promise<void> {
  if (!start.closing) {
    start.closing = true;
    start.withdraw();
    await stopDesignWatch(start.design);
  }
  // Stopping the watch stops the start-up load's wait for the lock.
  await start.loaded;
  stopPlanningWatch(start.planning);
}
