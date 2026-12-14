// SPDX-License-Identifier: MIT
import { compareText } from "../shared/order.js";
import { hash } from "../shared/identity.js";
import type { ArchitectureDocument } from "./schema.js";

type DocumentHash = { path: string; hash: string };

/** Validated history manifests have unique paths in compareText order. */
export function compareManifests(
  before: readonly DocumentHash[],
  after: readonly DocumentHash[],
) {
  const changes: {
    path: string;
    change: "added" | "removed" | "changed";
    before: string | null;
    after: string | null;
  }[] = [];
  let i = 0,
    j = 0;
  while (i < before.length || j < after.length) {
    const left = before[i],
      right = after[j];
    if (left && (!right || compareText(left.path, right.path) < 0)) {
      changes.push({
        path: left.path,
        change: "removed",
        before: left.hash,
        after: null,
      });
      i++;
    } else if (right && (!left || compareText(left.path, right.path) > 0)) {
      changes.push({
        path: right.path,
        change: "added",
        before: null,
        after: right.hash,
      });
      j++;
    } else if (left && right) {
      if (left.hash !== right.hash)
        changes.push({
          path: left.path,
          change: "changed",
          before: left.hash,
          after: right.hash,
        });
      i++;
      j++;
    }
  }
  return changes;
}

export function documentSetHash(items: readonly DocumentHash[]): string {
  return hash(
    JSON.stringify(
      [...items]
        .sort((a, b) => compareText(a.path, b.path))
        .map((d) => [d.path, d.hash]),
    ),
  );
}
/** v3 has a locale-independent content checksum, separate from retained legacy IDs. */
export function bundleContentMatches(bundle: {
  schema: string;
  contentHash?: string | undefined;
  index: { id: string; snapshotHash?: string | undefined };
  documents: ArchitectureDocument[];
}): boolean {
  const pairs = bundle.documents.map((d) => ({
    path: d.path,
    hash: hash(d.text),
  }));
  if (bundle.schema === "pymtheg.architecture-bundle/v3")
    return bundle.contentHash === documentSetHash(pairs);
  const recorded = bundle.index.snapshotHash ?? bundle.index.id;
  if (recorded === documentSetHash(pairs)) return true;
  // Existing v1/v2 bundles used the exporting host's collation. Preserve the old
  // originating-locale path; new exports always carry the explicit v3 checksum.
  return (
    recorded ===
    hash(
      JSON.stringify(
        pairs
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((d) => [d.path, d.hash]),
      ),
    )
  );
}
