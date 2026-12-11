// SPDX-License-Identifier: MIT
/** Studio's start-up design load's process (studio/design-load-process.ts)
 * and Studio's start (studio/start.ts), begun as the CLI starts when its
 * command is `studio`: before the commands' modules and Studio's server's
 * load (main.ts), so the child's own start and its load run while they do.
 * Null for any other command, and for a `studio` command that is refused
 * or only asks for help (main-commands.ts says so). */
import {
  designLoadListening,
  forkDesignLoadOr,
} from "../studio/design-load-process.js";
import { studioArguments } from "./studio-arguments.js";

const args = process.argv.slice(2);
const studio =
  args[0] === "studio" && !args.includes("--help")
    ? (() => {
        try {
          return studioArguments(args.slice(1));
        } catch {
          return null;
        }
      })()
    : null;
export const startupDesignLoad = studio ? forkDesignLoadOr() : null;
/** Its failure is the command's, reported where the command takes it. */
export const startupStudio =
  studio && startupDesignLoad
    ? import("../studio/start.js").then(async ({ beginStudio }) => {
        const start = await beginStudio(studio.path, startupDesignLoad);
        // Told once it listens: that is waited for here, with nothing else
        // running, before the commands' modules load (main.ts).
        await designLoadListening(startupDesignLoad);
        return start;
      })
    : null;
startupStudio?.catch(() => undefined);
