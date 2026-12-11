// SPDX-License-Identifier: MIT
/** Studio's start-up design load's process (studio/design-load-process.ts)
 * and Studio's start (studio/start.ts), begun as the CLI starts when its
 * command is `studio` (main.ts): before the commands' modules and Studio's
 * server's load, so the child's own start and its load run while they do. */
import type { StudioStart } from "../studio/start.js";
import {
  designLoadListening,
  forkDesignLoadOr,
  type DesignLoad,
  type DesignLoadStopped,
} from "../studio/design-load-process.js";
import { studioArguments } from "./studio-arguments.js";

export interface StudioStartup {
  designLoad: DesignLoad | DesignLoadStopped;
  /** Its failure is the command's, reported where the command takes it. */
  start: Promise<StudioStart>;
}

/** The start begun, if any (`beginStudioStartup`); the `studio` command
 * takes it, or ends it (main-commands.ts). */
export let studioStartup: StudioStartup | null = null;

/** Begins Studio's start for `args` (the CLI's) when they are a `studio`
 * command it would run: not one that only asks for help, refuses its
 * arguments, or names output plugins, which are checked first, before
 * anything is started or written (the command does that itself). Settles
 * once the load child has been told to load, or the start has failed, or
 * `signal` stops the wait. */
export async function beginStudioStartup(
  args: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  if (args[0] !== "studio" || args.includes("--help") || signal.aborted) return;
  let studio: ReturnType<typeof studioArguments>;
  try {
    studio = studioArguments(args.slice(1));
  } catch {
    return;
  }
  if (studio.launch.specifications.length) return;
  const designLoad = forkDesignLoadOr();
  const start = import("../studio/start.js").then(({ beginStudio }) =>
    beginStudio(studio.path, designLoad),
  );
  start.catch(() => undefined);
  studioStartup = { designLoad, start };
  // Told once it listens: that is waited for here, with nothing else
  // running, before the commands' modules load.
  await start.then(
    () => designLoadListening(designLoad, signal),
    () => undefined,
  );
}
