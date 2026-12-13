// SPDX-License-Identifier: MIT
/**
 * Where this machine's import sources outside the project are. The shared
 * design records such a source by a label only (its machine path is never
 * committed); this local, ignored file maps the import source ID to its
 * real path, so this machine can still read the source's attachments.
 */
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { storagePath } from "../storage/local.js";

export async function readLocations(
  root: string,
): Promise<Record<string, string>> {
  try {
    const value: unknown = JSON.parse(
      await readFile(storagePath(root, "importLocations"), "utf8"),
    );
    const locations: Record<string, string> = {};
    if (value && typeof value === "object" && !Array.isArray(value))
      for (const [id, path] of Object.entries(value))
        if (typeof path === "string") locations[id] = path;
    return locations;
  } catch {
    return {};
  }
}

/** The real path this machine imported the source from, if recorded. */
export async function importLocation(root: string, sourceId: string) {
  return (await readLocations(root))[sourceId];
}

/** Records the real path this machine imports the source from. */
export async function recordImportLocation(
  root: string,
  sourceId: string,
  realPath: string,
) {
  const locations = await readLocations(root);
  if (locations[sourceId] === realPath) return;
  locations[sourceId] = realPath;
  await writeLocations(root, locations);
}

export async function writeLocations(
  root: string,
  locations: Record<string, string>,
) {
  const file = storagePath(root, "importLocations", true);
  const staged = `${file}.${randomUUID()}.tmp`;
  await writeFile(staged, JSON.stringify(locations, null, 2) + "\n", {
    mode: 0o600,
  });
  await rename(staged, file);
}
