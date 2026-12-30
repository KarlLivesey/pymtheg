// SPDX-License-Identifier: MIT
/** Whether a program is installed on the search path, and how to run Pymtheg. */
import { existsSync } from "node:fs";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { identity } from "../shared/identity.js";
import { packageVersion } from "../shared/package-version.js";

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

/** How this very Pymtheg is run from a shell: by its name where it is
 * installed, through npx at its version where a package manager only keeps it
 * for a while, else from the folder it was built in. */
export function thisPymtheg(): string {
  if (onPath(identity.cli)) return identity.cli;
  const main = fileURLToPath(new URL("../cli/main.js", import.meta.url));
  if (main.split(sep).includes("node_modules"))
    return `npx -y ${identity.cli}@${packageVersion}`;
  return `node ${/^[\w./:@+-]+$/.test(main) ? main : JSON.stringify(main)}`;
}
