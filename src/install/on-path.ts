// SPDX-License-Identifier: MIT
/** Whether a program is installed on the search path, and how to run Pymtheg. */
import { existsSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { identity } from "../shared/identity.js";

/** npx, `npm exec` and package scripts put a `node_modules/.bin` first on
 * PATH only while they run; an agent or shell started later has no such
 * entry, so a program found only there is not installed. */
const transient = (dir: string) =>
  basename(dir) === ".bin" && basename(dirname(dir)) === "node_modules";

export function onPath(program: string, path = process.env.PATH ?? "") {
  return path
    .split(delimiter)
    .some(
      (dir) =>
        dir &&
        !transient(dir) &&
        ["", ".exe", ".cmd"].some((ext) =>
          existsSync(join(dir, program + ext)),
        ),
    );
}

/** How a person runs Pymtheg from a shell: its name when installed, else
 * through npx (the way it was started without an install). */
export const cliCommand = () =>
  onPath(identity.cli) ? identity.cli : `npx ${identity.cli}`;
