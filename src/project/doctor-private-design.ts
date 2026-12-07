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
  designBoundary,
  privateConflictText,
  privateConflicts,
} from "../architecture/design-local.js";
import { storeHeadDocuments } from "../architecture/design-next.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
} from "../architecture/store.js";
import { designFolder } from "../storage/layout.js";
import { storagePath } from "../storage/local.js";

/** Absent while the project has no private source. */
export async function privateDesignCheck(root: string) {
  if (!existsSync(storagePath(root, "planning"))) return undefined;
  const store = await openArchitectureStore(root, { readOnly: true });
  let documents;
  try {
    documents = storeHeadDocuments(store);
  } finally {
    closeArchitectureStore(store);
  }
  const byPath = new Map(documents.map((d) => [d.path, d.text]));
  const { local } = designBoundary((p) => byPath.get(p), byPath.keys());
  const conflicts = privateConflicts(documents);
  if (!local.size && !conflicts.length) return undefined;
  const name = "Private design sources";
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
