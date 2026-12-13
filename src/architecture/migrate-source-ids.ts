// SPDX-License-Identifier: MIT
// Replace generated folder IDs in the active design only. Historical
// checkpoints keep their original inventories, evidence and checksums.
import { hash } from "../shared/identity.js";
import { sharedSourceLabel } from "../storage/paths.js";
import {
  inventoryOf,
  inventoryPath,
  legacyFolderId,
  newFolderId,
} from "./folder-source.js";
import { readLocations, writeLocations } from "./import-locations.js";
import {
  registryDocument,
  sourceRegistry,
  sourceRegistryPath,
} from "./import-merge.js";
import { parseGate, reviewGateFolder } from "./review-gate.js";
import {
  keepStoreCheckpoint,
  storeActiveRevisionId,
  storeStoredDocuments,
  type ArchitectureStore,
} from "./store.js";

export async function migrateSourceIds(
  root: string,
  store: ArchitectureStore | null,
  preview: boolean,
  signal: AbortSignal,
) {
  const head = store && storeActiveRevisionId(store);
  const current = store && head ? storeStoredDocuments(store, head) : [];
  if (!current) throw Error("The current design could not be read.");
  const registry = sourceRegistry(current);
  const legacy = registry.sources.filter(
    (s) => s.kind === "folder" && legacyFolderId.test(s.id),
  );
  if (!store || !head || !legacy.length)
    return { committed: false, revision: head, migrated: [] };
  const locations = await readLocations(root);
  let copyLocations = false;
  const documents = new Map(current.map((d) => [d.path, d]));
  const ids = new Map<string, string>();
  const paths = new Map<string, string>();
  const baselines = new Map<string, string>();
  for (const source of legacy) {
    const old = source.id;
    const path = inventoryPath(old);
    const inventory = documents.get(path);
    if (
      ids.has(old) ||
      !inventory ||
      !source.documents.some((d) => d.path === path)
    )
      throw Error(
        "Missing or ambiguous source inventory for " +
          old +
          ". Nothing was migrated.",
      );
    const id = newFolderId();
    const next = inventoryPath(id);
    if (documents.has(next))
      throw Error("Inventory name already taken. Retry the migration.");
    const value = inventoryOf(inventory);
    const shared = sharedSourceLabel(root, value.source);
    let text = inventory.text;
    if (shared !== value.source) {
      // Pre-relative inventories also kept an absolute source label.
      if (
        source.documents.some(
          (d) => d.path === path && d.baselineHash !== hash(text),
        )
      )
        throw Error("Resolve local edits to " + path + " before migrating.");
      text = JSON.stringify({ ...value, source: shared }, null, 2);
      baselines.set(path, hash(text));
    }
    const location = locations[old];
    if (location) {
      locations[id] = location;
      copyLocations = true;
    }
    ids.set(old, id);
    paths.set(path, next);
    documents.delete(path);
    documents.set(next, { path: next, text });
    source.id = id;
    source.label = sharedSourceLabel(root, source.label);
  }

  const rename = (path: string) => paths.get(path) ?? path;
  for (const source of registry.sources)
    for (const d of source.documents) {
      d.baselineHash = baselines.get(d.path) ?? d.baselineHash;
      d.path = rename(d.path);
      if (d.sourcePath) d.sourcePath = rename(d.sourcePath);
    }
  registry.nativeDocuments = registry.nativeDocuments.map(rename);
  for (const fork of registry.divergedDocuments) {
    fork.sourceId = ids.get(fork.sourceId) ?? fork.sourceId;
    fork.path = rename(fork.path);
    fork.sourcePath = rename(fork.sourcePath);
    if (fork.upstreamPath) fork.upstreamPath = rename(fork.upstreamPath);
  }
  documents.set(sourceRegistryPath, registryDocument(registry));
  // A review can explicitly name an inventory. Keep its scores bound
  // to the original frozen inputs, even when the new path needs review.
  for (const [path, document] of documents) {
    if (!path.startsWith(reviewGateFolder) || !path.endsWith(".json")) continue;
    const gate = parseGate(path, document.text);
    if (!gate.inputs.some((p) => paths.has(p))) continue;
    gate.inputs = gate.inputs.map(rename);
    documents.set(path, { path, text: JSON.stringify(gate, null, 2) });
  }
  if (!preview) {
    // Stage new keys first. A stop before the checkpoint leaves only
    // unused local keys. Old keys still serve historical attachments.
    if (copyLocations) await writeLocations(root, locations);
    signal.throwIfAborted();
    const next = [...documents.values()].sort((a, b) =>
      Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)),
    );
    await keepStoreCheckpoint(
      store,
      "Migrate folder source IDs",
      "Pymtheg",
      next,
      undefined,
      head,
      {},
      signal,
    );
  }
  return {
    committed: !preview,
    revision: storeActiveRevisionId(store),
    migrated: [...ids].map(([from, to]) => (preview ? { from } : { from, to })),
  };
}
