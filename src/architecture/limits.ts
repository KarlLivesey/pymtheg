// SPDX-License-Identifier: MIT
/** Shared representation budgets. Counts and byte limits do not depend on machine speed. */
export const architectureLimits = Object.freeze({
  documentBytes: 16 * 1024 * 1024,
  snapshotBytes: 128 * 1024 * 1024,
  // JSON uploads need room for escaping and import metadata.
  uploadBytes: 140 * 1024 * 1024,
  archiveBytes: 64 * 1024 * 1024,
  // A single design including native plan pages stays bounded independently
  // of the history accumulated across revisions.
  designBytes: 512 * 1024 * 1024,
  retainedBytes: 1024 * 1024 * 1024,
  draftBytes: 16 * 1024 * 1024,
  /** A folder import's attachment: a file over the document limit, kept by
   * path, size and hash, never stored or parsed (store-folder.ts). */
  attachmentBytes: 1024 * 1024 * 1024,
  maxDocuments: 4096,
  maxObservationParts: 10000,
  /** The least visit budget of an index; a larger design gets
   * `indexVisitsPerByte` for each byte of its documents. */
  indexVisits: 1_000_000,
  indexVisitsPerByte: 4,
});

/** Reserved, parser-produced code parts have a separate count budget from user documents. */
export function isObservationPart(path: string) {
  return /^\.pymtheg-code-parts\/[a-f0-9]{64}\.json$/.test(path);
}
export const maxStoredDocuments =
  architectureLimits.maxDocuments + architectureLimits.maxObservationParts;
export function documentCountsWithinLimits(
  documents: readonly { path: string }[],
) {
  const parts = documents.filter((d) => isObservationPart(d.path)).length;
  return (
    parts <= architectureLimits.maxObservationParts &&
    documents.length - parts <= architectureLimits.maxDocuments
  );
}
