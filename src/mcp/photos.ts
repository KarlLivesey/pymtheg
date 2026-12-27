// SPDX-License-Identifier: MIT
/** The photos an agent hands over by their paths. The server reads them, so it
 * takes none from elsewhere: an agent misled by what it reads could look at any
 * picture on the machine that way. */
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, sep } from "node:path";
import {
  photoAt,
  refusePhoto,
  type NewPhoto,
} from "../architecture/photo-files.js";

export async function agentPhotos(
  root: string,
  paths: readonly string[] = [],
): Promise<NewPhoto[]> {
  if (!paths.length) return [];
  const temporary = tmpdir();
  const folders = await Promise.all(
    [root, temporary, "/tmp"].map((path) => realpath(path).catch(() => null)),
  );
  return Promise.all(
    paths.map(async (path) => {
      // Every link is followed first; a name says nothing of where it leads.
      const real = await realpath(resolve(root, path)).catch(() => null);
      if (real === null) throw refusePhoto(`There is no file ${path}.`);
      if (!folders.some((one) => one !== null && real.startsWith(one + sep)))
        throw refusePhoto(
          `${path} is neither in this project nor in the temporary folder. Copy it to ${temporary} first.`,
        );
      return photoAt(real, path);
    }),
  );
}
