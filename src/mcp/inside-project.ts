// SPDX-License-Identifier: MIT
// A file or folder an agent names over MCP: inside the project it serves,
// and nowhere else. The Studio and CLI imports take any folder their user
// names; an agent is limited to the checkout it was opened in.
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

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
    throw Object.assign(
      Error(`${JSON.stringify(given)} is not in the project.`),
      {
        code: "invalid-input",
      },
    );
  }
  const inside = relative(project, real);
  if (inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside))
    throw Object.assign(
      Error(
        `${JSON.stringify(given)} is outside the project; over MCP only files and folders inside it can be read.`,
      ),
      { code: "invalid-input" },
    );
  return real;
}
