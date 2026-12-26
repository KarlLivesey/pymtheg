// SPDX-License-Identifier: MIT
import { RequestError } from "../shared/request-error.js";
import { documentSetHash } from "./manifest.js";
export { documentSetHash } from "./manifest.js";
import { compareText } from "../shared/order.js";
import {
  architectureLimits as limits,
  maxStoredDocuments,
  documentCountsWithinLimits,
} from "./limits.js";
import { z } from "zod";
import { documentSchema, revisionSchema } from "./schema.js";
import { architectureDraftSchema } from "./draft.js";
import { hash } from "../shared/identity.js";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const documents = z
  .array(z.object({ path: documentSchema.shape.path, hash: digest }).strict())
  .min(1)
  .max(maxStoredDocuments)
  .refine(documentCountsWithinLimits);
const blobs = z.array(
  z
    .object({ hash: digest, text: z.string().max(limits.documentBytes) })
    .strict(),
);
export const legacyHistorySchema = z
  .object({
    schema: z.literal("pymtheg.architecture-history/v1"),
    active: digest,
    revisions: z.array(revisionSchema.extend({ documents })).min(1),
    blobs,
    draft: architectureDraftSchema.nullable(),
  })
  .strict();
const historyV2Schema = z
  .object({
    schema: z.literal("pymtheg.architecture-history/v2"),
    active: digest,
    snapshots: z.array(z.object({ id: digest, documents }).strict()).min(1),
    revisions: z
      .array(
        revisionSchema
          .omit({ snapshotHash: true })
          .extend({ id: digest, snapshot: digest }),
      )
      .min(1),
    blobs,
    draft: architectureDraftSchema.nullable(),
  })
  .strict();
/** Snapshot IDs retain old lineage; contentHash binds canonical document content. */
const historyV3Schema = historyV2Schema.extend({
  schema: z.literal("pymtheg.architecture-history/v3"),
  snapshots: z
    .array(z.object({ id: digest, contentHash: digest, documents }).strict())
    .min(1),
});
const text = z.string().max(limits.documentBytes);
const recordKinds = z.enum(["code-link", "plan-version"]);
/** Design data kept beside checkpoints: plan versions with their entries,
 * code links, and the recorded changes of both. Rows are carried as stored. */
export const designDataSchema = z
  .object({
    planVersions: z.array(
      z
        .object({
          id: text,
          title: text,
          note: text,
          status: z.enum(["open", "finished"]),
          startedFrom: text,
        })
        .strict(),
    ),
    planVersionEntries: z.array(
      z
        .object({
          version: text,
          item: text,
          position: z.number().int(),
          group: text,
          state: z.enum([
            "planned",
            "dropped",
            "carried",
            "built",
            "accepted",
            "disabled",
          ]),
          reason: text.nullable(),
          baseline: text.nullable(),
          links: text.nullable(),
        })
        .strict(),
    ),
    codeLinks: z.array(
      z
        .object({ id: text, key: text, body: text, removed: z.boolean() })
        .strict(),
    ),
    records: z.array(
      z
        .object({
          id: text,
          kind: recordKinds,
          key: text,
          hash: digest.nullable(),
          previous: text.optional(),
        })
        .strict(),
    ),
    changes: z.array(
      z
        .object({
          id: text,
          sequence: z.number().int().positive(),
          origin: z
            .object({ machine: text, actor: text, author: text })
            .strict(),
          time: text,
          checkpoint: digest.nullable(),
          changes: z
            .array(
              z
                .object({
                  record: text,
                  before: digest.nullable(),
                  after: digest.nullable(),
                })
                .strict(),
            )
            .min(1),
        })
        .strict(),
    ),
  })
  .strict();
export type DesignData = z.infer<typeof designDataSchema>;
/** Kept verification runs, oldest first (run-history.ts), each its stored
 * body with the project root written as a marker. */
export const verificationSchema = z
  .object({
    runs: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            body: z.string().max(limits.documentBytes),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();
/** v4 adds the design data; older archives carry none. Verification runs
 * are optional. */
export const historySchema = historyV3Schema.extend({
  schema: z.literal("pymtheg.architecture-history/v4"),
  design: designDataSchema,
  verification: verificationSchema.optional(),
});
export type ArchitectureHistory = z.infer<typeof historySchema>;

export function historyCounts(archive: ArchitectureHistory) {
  return {
    checkpoints: archive.revisions.length,
    planVersions: archive.design.planVersions.length,
    codeLinks: archive.design.codeLinks.length,
    recordedChanges: archive.design.changes.length,
    verificationRuns: archive.verification?.runs.length ?? 0,
  };
}

const count = z.number().int().nonnegative();
export const historySummarySchema = z
  .object({
    checkpoints: count,
    planVersions: count,
    codeLinks: count,
    recordedChanges: count,
    verificationRuns: count,
    active: digest,
    contentHash: digest,
    documents,
    hasDraft: z.boolean(),
  })
  .strict();

/** Only the active manifest and counts need to leave the worker for inspection. */
export function historySummary(
  archive: ArchitectureHistory,
): z.infer<typeof historySummarySchema> {
  // Validation guarantees that the active revision and its snapshot exist.
  const active = archive.revisions.find((r) => r.id === archive.active)!;
  const snapshot = archive.snapshots.find((s) => s.id === active.snapshot)!;
  return {
    ...historyCounts(archive),
    active: archive.active,
    contentHash: snapshot.contentHash,
    documents: snapshot.documents,
    hasDraft: archive.draft !== null,
  };
}

export class HistoryArchiveTooLarge extends RequestError {
  constructor() {
    super(
      413,
      `Portable history exceeds the ${limits.archiveBytes / 2 ** 20} MiB archive limit. Existing history was not changed.`,
    );
  }
}

/** Normalize old archives before validating content. Checkpoints and content identity are distinct. */
export function validateHistory(raw: unknown): ArchitectureHistory {
  const source = raw as { schema?: unknown } | null;
  const legacy =
    source?.schema === "pymtheg.architecture-history/v1"
      ? (() => {
          const old = legacyHistorySchema.parse(raw);
          return historyV2Schema.parse({
            schema: "pymtheg.architecture-history/v2",
            active: old.active,
            snapshots: old.revisions.map(({ id, documents }) => ({
              id,
              documents,
            })),
            revisions: old.revisions.map((revision) => {
              const kept: Partial<typeof revision> = { ...revision };
              delete kept.documents;
              delete kept.snapshotHash;
              return { ...kept, snapshot: revision.id };
            }),
            blobs: old.blobs,
            draft: old.draft,
          });
        })()
      : source?.schema === "pymtheg.architecture-history/v2"
        ? historyV2Schema.parse(raw)
        : null;
  if (legacy)
    for (const snapshot of legacy.snapshots) {
      if (
        hash(
          JSON.stringify(snapshot.documents.map((d) => [d.path, d.hash])),
        ) !== snapshot.id
      )
        throw Error("History snapshot does not match its document hashes");
    }
  const archive = legacy
    ? historySchema.parse({
        ...legacy,
        schema: "pymtheg.architecture-history/v4",
        snapshots: legacy.snapshots.map((snapshot) => ({
          ...snapshot,
          contentHash: documentSetHash(snapshot.documents),
        })),
        design: noDesignData(),
      })
    : source?.schema === "pymtheg.architecture-history/v3"
      ? historySchema.parse({
          ...historyV3Schema.parse(raw),
          schema: "pymtheg.architecture-history/v4",
          design: noDesignData(),
        })
      : historySchema.parse(raw);
  if (Buffer.byteLength(JSON.stringify(raw)) > limits.archiveBytes)
    throw new HistoryArchiveTooLarge();
  const sizes = new Map<string, number>();
  const content = new Map<string, string>();
  for (const blob of archive.blobs) {
    const bytes = Buffer.byteLength(blob.text);
    if (bytes > limits.documentBytes)
      throw Error("History document exceeds the 16 MiB document byte limit");
    if (sizes.has(blob.hash) || hash(blob.text) !== blob.hash)
      throw Error("Invalid or duplicate history content hash");
    sizes.set(blob.hash, bytes);
    content.set(blob.hash, blob.text);
  }
  const snapshots = new Set<string>();
  for (const snapshot of archive.snapshots) {
    if (snapshots.has(snapshot.id)) throw Error("Duplicate history snapshot");
    snapshots.add(snapshot.id);
    snapshot.documents.sort((a, b) => compareText(a.path, b.path));
    const paths = new Set<string>();
    let bytes = 0;
    for (const document of snapshot.documents) {
      if (paths.has(document.path) || !sizes.has(document.hash))
        throw Error("Missing or duplicate history document");
      paths.add(document.path);
      bytes += sizes.get(document.hash)!;
      if (bytes > limits.archiveBytes)
        throw Error(
          "History revision exceeds the 64 MiB logical snapshot byte limit",
        );
    }
    if (documentSetHash(snapshot.documents) !== snapshot.contentHash)
      throw Error("History snapshot does not match its document hashes");
  }
  const revisions = new Set<string>();
  for (const revision of archive.revisions) {
    if (revisions.has(revision.id)) throw Error("Duplicate history revision");
    revisions.add(revision.id);
    if (!snapshots.has(revision.snapshot))
      throw Error("History checkpoint refers to a missing snapshot");
  }
  for (const revision of archive.revisions)
    for (const against of revision.reviewedAgainst ?? [])
      if (!revisions.has(against))
        throw Error("Branch review refers to a missing revision");
  const acknowledgementIds = new Set<string>();
  for (const revision of archive.revisions)
    for (const record of revision.reviewRecords ?? []) {
      if (!revisions.has(record.against))
        throw Error("Branch acknowledgement refers to a missing revision");
      if (acknowledgementIds.has(record.id))
        throw Error("Duplicate branch acknowledgement identity");
      acknowledgementIds.add(record.id);
    }
  validateParentGraph(
    new Map(archive.revisions.map((r) => [r.id, r.parentId])),
  );
  if (!revisions.has(archive.active))
    throw Error("History active revision is missing");
  if (archive.draft?.baseRevision && !revisions.has(archive.draft.baseRevision))
    throw Error("History draft refers to a missing revision");
  validateDesignData(archive.design);
  return archive;
}

function isJsonObjectOrArray(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null;
  } catch {
    return false;
  }
}

const noDesignData = (): DesignData => ({
  planVersions: [],
  planVersionEntries: [],
  codeLinks: [],
  records: [],
  changes: [],
});

/** Identities are unique, entries belong to a carried version, at most one
 * version is open and one link active per key, and every recorded change
 * names a carried record. */
function validateDesignData(design: DesignData) {
  const unique = (ids: string[], what: string) => {
    if (new Set(ids).size !== ids.length)
      throw Error(`History design data has a duplicate ${what}`);
  };
  unique(
    design.planVersions.map((v) => v.id),
    "plan version",
  );
  unique(
    design.planVersionEntries.map((e) => JSON.stringify([e.version, e.item])),
    "plan version entry",
  );
  unique(
    design.codeLinks.map((l) => l.id),
    "code link",
  );
  unique(
    design.codeLinks.filter((l) => !l.removed).map((l) => l.key),
    "active code link key",
  );
  unique(
    design.records.map((r) => r.id),
    "record identity",
  );
  unique(
    design.changes.map((c) => c.id),
    "recorded change",
  );
  const versions = new Set(design.planVersions.map((v) => v.id));
  if (design.planVersionEntries.some((e) => !versions.has(e.version)))
    throw Error("History plan version entry refers to a missing version");
  if (design.planVersions.filter((v) => v.status === "open").length > 1)
    throw Error("History design data has more than one open plan version");
  const json = [
    ...design.codeLinks.map((l) => l.body),
    ...design.planVersionEntries.flatMap((e) => [e.baseline, e.links]),
  ];
  for (const value of json)
    if (value !== null && !isJsonObjectOrArray(value))
      throw Error("History design data has an invalid stored row");
  const records = new Set(design.records.map((r) => r.id));
  if (design.changes.some((c) => c.changes.some((d) => !records.has(d.record))))
    throw Error("History recorded change refers to a missing record");
}

/** Validate the combined lineage as well as individual portable archives. */
export function validateParentGraph(
  parents: ReadonlyMap<string, string | null | undefined>,
) {
  const visited = new Set<string>();
  for (const id of parents.keys()) {
    const path = new Set<string>();
    let current: string | null | undefined = id;
    while (current && !visited.has(current)) {
      if (!parents.has(current))
        throw Error("History checkpoint refers to a missing parent");
      if (path.has(current)) throw Error("History checkpoint parent cycle");
      path.add(current);
      current = parents.get(current);
    }
    for (const id of path) visited.add(id);
  }
}
