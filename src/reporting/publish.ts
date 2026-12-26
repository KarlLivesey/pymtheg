// SPDX-License-Identifier: MIT
import type { BigIntStats } from "node:fs";
import { open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, join, basename, resolve } from "node:path";
import { randomUUID } from "node:crypto";

/** Which writing of a file this is: it outlives a rename, not a write. */
export const fileStamp = (file: BigIntStats) =>
  `${file.ino}:${file.size}:${file.mtimeNs}`;

/** Returns the stamp of what it wrote. */
export async function atomicWrite(
  destination: string,
  contents: string,
  signal?: AbortSignal,
): Promise<string> {
  const temporary = join(
    dirname(destination),
    `.${basename(destination)}.${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    if (signal?.aborted) throw Error("Publication cancelled");
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    const stamp = fileStamp(await handle.stat({ bigint: true }));
    await handle.close();
    handle = null;
    if (signal?.aborted) throw Error("Publication cancelled");
    await rename(temporary, destination);
    return stamp;
  } finally {
    await handle?.close().catch(() => {});
    await unlink(temporary).catch((e) => {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    });
  }
}
/**
 * Throws `message` when writing `destination` would replace one of `sources`.
 * atomicWrite renames over the directory entry, so entries are compared with
 * their directories' symlinks resolved.
 */
export async function refuseSourceDestination(
  destination: string,
  sources: readonly string[],
  message: string,
): Promise<void> {
  const entry = async (file: string) => {
    const path = resolve(file);
    const directory = await realpath(dirname(path)).catch(() => dirname(path));
    return join(directory, basename(path));
  };
  const target = await entry(destination);
  for (const source of sources)
    if ((await entry(source)) === target) throw Error(message);
}
