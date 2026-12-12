// SPDX-License-Identifier: MIT
// A file or folder an agent names over MCP: inside the project it serves,
// and nowhere else. The Studio and CLI imports take any folder their user
// names; an agent is limited to the checkout it was opened in.
import { realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

const notInProject = (given: string) =>
  Object.assign(Error(`${JSON.stringify(given)} is not in the project.`), {
    code: "invalid-input",
  });

/** Refuses `real` unless it lies inside the real project root. */
function within(project: string, real: string, given: string): string {
  const inside = relative(project, real);
  if (inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside))
    throw Object.assign(
      Error(
        `${JSON.stringify(given)} is outside the project; over MCP only files and folders inside it can be used.`,
      ),
      { code: "invalid-input" },
    );
  return real;
}

/** Match a captured path without following links in today's checkout.
 * Only use this for snapshot lookups, never to open a file on disk. */
export function snapshotPath(root: string, given: string): string {
  return within(root, resolve(root, given), given);
}

/**
 * The real path of `given` (relative to the project) once every link is
 * followed, when that lies inside the project root. Anything else is
 * refused before a byte of it is read, and the refusal names only `given`,
 * never a machine path.
 */
export async function insideProject(
  root: string,
  given: string,
): Promise<string> {
  const project = await realpath(root);
  let real: string;
  try {
    real = await realpath(resolve(project, given));
  } catch {
    throw notInProject(given);
  }
  return within(project, real, given);
}

/**
 * Where to create the new file `given` (relative to the project): its
 * nearest existing parent, with every link followed, must lie inside the
 * project root; the names below that parent are kept as given. The caller
 * creates the file exclusively, so a link already at the final name is
 * refused as an existing file rather than followed.
 */
export async function insideProjectForWrite(
  root: string,
  given: string,
): Promise<string> {
  const project = await realpath(root);
  let parent = dirname(resolve(project, given));
  const rest = [basename(resolve(project, given))];
  for (;;) {
    let real: string | null = null;
    try {
      real = await realpath(parent);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw notInProject(given);
    }
    if (real !== null) return join(within(project, real, given), ...rest);
    const up = dirname(parent);
    if (up === parent) throw notInProject(given);
    rest.unshift(basename(parent));
    parent = up;
  }
}
