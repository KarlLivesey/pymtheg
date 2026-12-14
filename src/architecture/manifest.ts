// SPDX-License-Identifier: MIT
import { compareText } from "../shared/order.js";
import { hash } from "../shared/identity.js";
import type { ArchitectureDocument } from "./schema.js";

type DocumentHash = { path: string; hash: string };
export type Manifest = Iterable<DocumentHash> | AsyncIterable<DocumentHash>;

function entries(manifest: Manifest) {
  return Symbol.asyncIterator in manifest
    ? manifest[Symbol.asyncIterator]()
    : manifest[Symbol.iterator]();
}

/** Both inputs have unique paths in compareText order. Walk them in step
 * so large design folders can yield one file at a time. */
export async function compareManifests(
  before: Manifest,
  after: Manifest,
  signal?: AbortSignal,
) {
  const changes: {
    path: string;
    change: "added" | "removed" | "changed";
    before: string | null;
    after: string | null;
  }[] = [];
  const a = entries(before),
    b = entries(after);
  let left = await a.next(),
    right = await b.next();
  let beforeCount = 0,
    afterCount = 0;
  let steps = 0;
  while (!left.done || !right.done) {
    // File-backed iterators use synchronous reads. Let the CLI handle
    // cancellation between batches, even on a long run of matches.
    if (signal && ++steps % 64 === 0) {
      await new Promise<void>((resume) => setImmediate(resume));
      signal.throwIfAborted();
    }
    const order = left.done
      ? 1
      : right.done
        ? -1
        : compareText(left.value.path, right.value.path);
    const old = !left.done && order <= 0 ? left.value : undefined;
    const next = !right.done && order >= 0 ? right.value : undefined;
    if (old?.hash !== next?.hash) {
      changes.push({
        path: old?.path ?? next!.path,
        change: !old ? "added" : !next ? "removed" : "changed",
        before: old?.hash ?? null,
        after: next?.hash ?? null,
      });
    }
    if (old) {
      beforeCount++;
      left = await a.next();
    }
    if (next) {
      afterCount++;
      right = await b.next();
    }
  }
  return { before: beforeCount, after: afterCount, changes };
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
