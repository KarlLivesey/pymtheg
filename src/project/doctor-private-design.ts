// SPDX-License-Identifier: MIT
/**
 * Doctor's check of private design sources (architecture/design-local.ts):
 * their documents stay in this machine's planning store, so none of them
 * may sit in the committed design folder, where Git would pick them up,
 * and a path the shared design also holds is a conflict to resolve.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  localPaths,
  privateConflictText,
  privateConflicts,
} from "../architecture/design-local.js";
import {
  sourceRegistry,
  sourceRegistryPath,
} from "../architecture/import-merge.js";
import {
  type ArchitectureStore,
  findStoreDocument,
  storeActiveRevisionId,
  storeDocumentPaths,
  storeHasRevision,
} from "../architecture/store.js";
import { designFolder } from "../storage/layout.js";

const name = "Private design sources";

/** A readable SQLite file can still have a missing or invalid registry. */
export function privateDesignCheck(root: string, store: ArchitectureStore) {
  try {
    if (store.storageVersion === 0) return undefined;
    const head = storeActiveRevisionId(store);
    if (!head) return undefined;
    // Check the saved paths and hashes before trusting an absent registry.
    if (!storeHasRevision(store, head)) return unreadable;
    const document = findStoreDocument(store, head, sourceRegistryPath);
    if (!document) return undefined;
    const registry = sourceRegistry([document]);
    if (!registry.sources.some((source) => source.private)) return undefined;
    const local = localPaths(registry, storeDocumentPaths(store, head));
    return report(root, local, privateConflicts([document]));
  } catch {
    return unreadable;
  }
}

const unreadable = {
  name,
  status: "failed" as const,
  detail: `Cannot verify private design sources. Check the active planning checkpoint and its source registry before sharing ${designFolder}. Run pymtheg doctor again after recovery.`,
};

function report(
  root: string,
  local: Set<string>,
  conflicts: ReturnType<typeof privateConflicts>,
) {
  if (!local.size && !conflicts.length) return undefined;
  // A path the shared design and a private source both hold keeps the
  // shared text; the user chooses which one keeps the path.
  if (conflicts.length)
    return {
      name,
      status: "failed" as const,
      detail: `${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"} between the shared design and private sources: ${conflicts
        .slice(0, 5)
        .map(privateConflictText)
        .join(" ")}${conflicts.length > 5 ? " …" : ""}`,
    };
  // A document of a private source in the folder would be committed.
  const committed = [...local].filter((path) =>
    existsSync(join(root, designFolder, "documents", path)),
  );
  return committed.length
    ? {
        name,
        status: "failed" as const,
        detail: `${committed.length} file${committed.length === 1 ? "" : "s"} from private sources would be committed in ${designFolder}: ${committed
          .slice(0, 5)
          .map((p) => "documents/" + p)
          .join(
            ", ",
          )}${committed.length > 5 ? ", …" : ""}. Remove them from the folder; the planning store keeps them.`,
      }
    : {
        name,
        status: "ready" as const,
        detail: `${local.size} document${local.size === 1 ? "" : "s"} from private sources stay in the local planning store, out of ${designFolder}`,
      };
}
