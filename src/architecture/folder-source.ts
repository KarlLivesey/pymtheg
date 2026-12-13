// SPDX-License-Identifier: MIT
// A source owns an inventory. Its location is a way to find that source,
// never its identity. Browser uploads have no machine location and refresh
// by explicit selection.
import { randomUUID } from "node:crypto";
import { hash } from "../shared/identity.js";
import { externalSourceLabel, sharedSourceLabel } from "../storage/paths.js";
import { readLocations } from "./import-locations.js";
import type { sourceRegistry } from "./import-merge.js";
import type { ArchitectureDocument } from "./schema.js";

export const legacyFolderId = /^folder:[a-f0-9]{64}$/;
export const newFolderId = () => "folder:" + randomUUID();
export const inventoryPath = (id: string) =>
  `.pymtheg-imports/${encodeURIComponent(id)}.json`;

export function inventoryOf(document: ArchitectureDocument) {
  const value: unknown = JSON.parse(document.text);
  if (
    !value ||
    typeof value !== "object" ||
    !("schema" in value) ||
    value.schema !== "pymtheg.import/v1" ||
    !("source" in value) ||
    typeof value.source !== "string"
  )
    throw Error("Invalid import inventory at " + document.path);
  return { ...value, source: value.source };
}

export async function retainedFolder(
  project: string,
  folder: string,
  sources: ReturnType<typeof sourceRegistry>["sources"],
  documents: readonly ArchitectureDocument[],
  options: { sourceId?: string | undefined; newSource?: boolean | undefined },
) {
  if (options.sourceId !== undefined && options.newSource)
    throw Error(
      "Choose --source-id to refresh or --new-source to add; not both.",
    );
  if (options.newSource) return;
  const relative = sharedSourceLabel(project, folder);
  const byPath = new Map(documents.map((d) => [d.path, d]));
  const locations = await readLocations(project);
  let legacyId: string | undefined;
  const matches = sources.filter((source) => {
    if (options.sourceId !== undefined) return source.id === options.sourceId;
    if (source.kind !== "folder") return false;
    const path = inventoryPath(source.id);
    const inventory = byPath.get(path);
    if (!inventory || !source.documents.some((d) => d.path === path))
      return false;
    const recorded = inventoryOf(inventory).source;
    if (recorded !== externalSourceLabel)
      return (
        recorded === folder ||
        (relative !== externalSourceLabel && recorded === relative)
      );
    // Old external imports may predate the local map. Never match an
    // original path after the source has been explicitly relocated.
    const local = locations[source.id];
    if (local !== undefined) return local === folder;
    if (!legacyFolderId.test(source.id)) return false;
    legacyId ??= "folder:" + hash(folder);
    return source.id === legacyId;
  });
  if (matches.length > 1)
    throw Error(
      "Several sources match this folder. Choose --source-id " +
        matches.map((s) => s.id + " (" + s.label + ")").join(", ") +
        ".",
    );
  if (!matches.length && options.sourceId !== undefined)
    throw Error(
      "No retained source has ID " +
        options.sourceId +
        ". Run an import preview to see source IDs.",
    );
  return matches[0];
}
