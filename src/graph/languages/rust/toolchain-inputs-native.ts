// SPDX-License-Identifier: MIT
/** C-109: the native boundary: declared native files and the PATH's pkg-config. */
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  lstat,
  readdir,
  readFile,
  readlink,
  realpath,
  stat,
} from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { hashParts } from "../../../shared/identity.js";
import {
  insideCheckout,
  insideFolder,
} from "../../../project/repository-programs.js";
import { byName, type Unavailable } from "./toolchain-inputs-git.js";

/** Whether two real folders overlap either way, by file identity. */
export const overlaps = async (a: string, b: string) =>
  (await insideFolder(a, b)) || (await insideFolder(b, a));

/**
 * The declared native files as they are now: each path's real location,
 * and every file under it by path, mode and content (links by target,
 * never followed). A special or unreadable file fails.
 */
export async function nativeDigest(
  root: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<string | Unavailable> {
  const parts: string[] = [];
  const walk = async (abs: string): Promise<Unavailable | void> => {
    signal?.throwIfAborted();
    let info;
    try {
      info = await lstat(abs);
    } catch {
      return { unavailable: `declared native input ${abs} cannot be read` };
    }
    if (info.isSymbolicLink()) {
      parts.push(`${abs}\u0000link\u0000${await readlink(abs)}`);
      return;
    }
    if (info.isFile()) {
      try {
        parts.push(
          `${abs}\u0000${info.mode & 0o777}\u0000${createHash("sha256")
            .update(await readFile(abs))
            .digest("hex")}`,
        );
      } catch {
        return { unavailable: `declared native input ${abs} cannot be read` };
      }
      return;
    }
    if (!info.isDirectory())
      return {
        unavailable: `declared native input ${abs} is not a file or folder`,
      };
    let names;
    try {
      names = (await readdir(abs, { withFileTypes: true })).sort(byName);
    } catch {
      return { unavailable: `declared native input ${abs} cannot be read` };
    }
    parts.push(`${abs}\u0000folder`);
    for (const entry of names) {
      const problem = await walk(join(abs, entry.name));
      if (problem) return problem;
    }
  };
  for (const path of [...paths].sort()) {
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      return { unavailable: `declared native input ${path} cannot be read` };
    }
    if (await overlaps(real, root))
      return {
        unavailable: `declared native input ${path} overlaps the checkout`,
      };
    parts.push(`${path}\u0000${real}`);
    const problem = await walk(real);
    if (problem) return problem;
  }
  return hashParts("c109-native", ...parts);
}

/**
 * The pkg-config the run's PATH finds (the first, as a build script's
 * pkg-config crate would run it), by path and content; `absent` when none.
 * A declared one must be that one.
 */
export async function effectivePkgConfig(
  root: string,
  path: string,
  declared: string | undefined,
): Promise<string | Unavailable> {
  let found: string | undefined;
  for (const dir of path.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, "pkg-config");
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      found = candidate;
      break;
    } catch {
      /* next */
    }
  }
  if (declared !== undefined) {
    const real = await realpath(declared).catch(() => undefined);
    if (!found || !real || (await realpath(found)) !== real)
      return {
        unavailable: `the pkg-config on the Rust route's PATH is not the declared ${declared}`,
      };
  }
  if (!found) return "absent";
  const real = await realpath(found);
  if (await insideCheckout(real, root))
    return {
      unavailable:
        "the pkg-config on the Rust route's PATH lies inside the checkout",
    };
  try {
    return hashParts(
      "c109-pkg-config",
      found,
      real,
      createHash("sha256")
        .update(await readFile(real))
        .digest("hex"),
    );
  } catch {
    return { unavailable: `the pkg-config at ${found} cannot be read` };
  }
}
