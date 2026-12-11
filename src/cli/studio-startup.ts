// SPDX-License-Identifier: MIT
/** Studio's start-up design load's process (studio/design-load-process.ts),
 * started as the CLI starts when its command is `studio`: before the
 * commands' modules load (main.ts), so the child's own start runs while
 * they load and it is ready when Studio tells it the checkout. Null for any
 * other command. One the command never tells is ended by it
 * (main-commands.ts). */
import { forkDesignLoadOr } from "../studio/design-load-process.js";

export const startupDesignLoad =
  process.argv[2] === "studio" ? forkDesignLoadOr() : null;
