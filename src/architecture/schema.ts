// SPDX-License-Identifier: MIT
import { acknowledgementSchema } from "./acknowledgements.js";
import {
  architectureLimits,
  maxStoredDocuments,
  documentCountsWithinLimits,
} from "./limits.js";
import { z } from "zod";
import { sameSortedJson } from "../shared/order.js";
import { sourceSelectionSchema } from "../shared/source-contracts.js";
/** A project-relative folder or file path, with "/" separators. */
const projectPath = (message: string) =>
  z
    .string()
    .min(1)
    .max(4096)
    .refine(
      (s) =>
        !s.startsWith("/") &&
        !s.split("/").includes("..") &&
        !s.includes("\\") &&
        !s.includes("\0"),
      message,
    );
/**
 * Why a document path given as input is not in its one canonical form, or
 * null: non-empty segments separated by single "/", none of them "." or
 * "..", no leading or trailing "/", no "\\" and no NUL. Two spellings of
 * one file ("a/b.md", "a//b.md") would otherwise be two documents written
 * to the same design file. Stored documents keep the looser rule above, so
 * a store written before this rule still reads.
 */
export function documentPathProblem(path: string): string | null {
  const segments = path.split("/");
  return path.length === 0 ||
    path.length > 4096 ||
    path.includes("\\") ||
    path.includes("\0") ||
    segments.some((s) => s === "" || s === "." || s === "..")
    ? `Use a relative document path, spelt one way: ${JSON.stringify(path)} has an empty, "." or ".." segment, a leading or trailing "/", a "\\" or a NUL.`
    : null;
}
/** A planned path as every match reads it: empty and "." segments
 * dropped, so "src/", "./src" and "src//" all read "src", and the project
 * root ("." or "") reads "" (a location names a folder or a file, whichever
 * the code has; the root is the folder holding every file). */
export function planPathKey(path: string): string {
  return path
    .split("/")
    .filter((s) => s !== "" && s !== ".")
    .join("/");
}
/** A planned location's path as it is stored: its key, with the project
 * root spelt ".". */
export function canonicalPlanPath(path: string): string {
  return planPathKey(path) || ".";
}
/** Why the first of these input paths is not canonical, or null. */
export function nonCanonicalDocumentPath(
  paths: Iterable<string>,
): string | null {
  for (const path of paths) {
    const problem = documentPathProblem(path);
    if (problem) return problem;
  }
  return null;
}
export const documentSchema = z
  .object({
    path: projectPath("Use a relative document path"),
    // Browser-safe shape bound. Import/index/history enforce UTF-8 byte limits;
    // code capture additionally checks each part before worker submission.
    text: z.string().max(architectureLimits.documentBytes),
  })
  .strict();
export type ArchitectureDocument = z.infer<typeof documentSchema>;
export const entitySchema = z
  .object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    kind: z.enum([
      "document",
      "heading",
      "route",
      "command",
      "review",
      "profile",
      "release",
      "function",
      "type",
      "owner",
      "component",
      "module",
      "interface",
      "method",
      "field",
      "constant",
      "requirement",
      "decision",
      "risk",
      "question",
      "milestone",
      "test",
      "evidence",
      "actor",
      "external-system",
      "data-store",
      "event",
    ]),
    owner: z.string(),
    status: z.string(),
    summary: z.string(),
    contentHash: z.string(),
    relationshipHash: z.string().optional(),
    /** What a link to it is compared by instead, where that is less: a
     * question without its answers (plan-entity.ts). */
    linkHash: z.string().optional(),
    /** A planning record's hash without its lifecycle fields (plan-entity.ts). */
    reviewHash: z.string().optional(),
    conflictOf: z.string().optional(),
    searchText: z.string().optional(),
    searchTruncated: z.boolean().optional(),
    planning: z
      .object({
        hasAcceptance: z.boolean(),
        hasEvidence: z.boolean(),
        evidenceRevision: z.string(),
        originRevision: z.string().optional(),
        linkReviewRevision: z.string().optional(),
        linkBaselines: z.record(z.string(), z.string()).optional(),
      })
      .optional(),
    document: z.string(),
    pointer: z.array(z.union([z.string(), z.number()])),
    identity: z.enum(["declared", "name-derived"]),
  })
  .strict();
export type ArchitectureEntity = z.infer<typeof entitySchema>;
export const edgeSchema = z
  .object({
    from: z.string(),
    to: z.string(),
    targetName: z.string(),
    kind: z.string(),
    order: z.number(),
    document: z.string(),
    pointer: z.array(z.union([z.string(), z.number()])),
    binding: z.enum([
      "recorded",
      "partial",
      "missing",
      "not-applicable",
      "unknown",
    ]),
    unresolved: z.boolean(),
  })
  .strict();
export type ArchitectureEdge = z.infer<typeof edgeSchema>;

/** Whether `value`'s own fields come in `keys`' order, each one named. */
function inOrderOf(keys: readonly string[], value: object): boolean {
  let at = 0;
  for (const key in value) {
    while (at < keys.length && keys[at] !== key) at++;
    if (at === keys.length) return false;
  }
  return true;
}
const edgeKeys = Object.keys(edgeSchema.shape);
/** An edge with its fields in the schema's order, as an index read back
 * from the store has them (its `from` is set after the rest is made):
 * itself when they are in it already, so an answer sending it is the same
 * text from a view as from the stored index. */
export function inEdgeOrder<T extends Partial<ArchitectureEdge>>(edge: T): T {
  if (inOrderOf(edgeKeys, edge)) return edge;
  const fields = edge as Record<string, unknown>,
    ordered: Record<string, unknown> = {};
  for (const key of edgeKeys)
    if (Object.hasOwn(fields, key)) ordered[key] = fields[key];
  for (const key in fields)
    if (!Object.hasOwn(ordered, key)) ordered[key] = fields[key];
  return ordered as T;
}
export const architectureIndexVersion = 33 as const;
export const indexSchema = z
  .object({
    schema: z.literal("pymtheg.architecture/v1"),
    indexVersion: z
      .literal(architectureIndexVersion)
      .default(architectureIndexVersion),
    id: z.string(),
    snapshotHash: z.string().optional(),
    reviewRecords: z.array(acknowledgementSchema).optional(),
    reviewRecordCount: z.number().int().nonnegative().optional(),
    reviewedAgainst: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
    entities: z.array(entitySchema),
    edges: z.array(edgeSchema),
    documents: z.array(
      z.object({ path: z.string(), hash: z.string(), bytes: z.number() }),
    ),
    warnings: z.array(z.string()),
    measurements: z.object({
      documents: z.number(),
      bytes: z.number(),
      entities: z.number(),
      edges: z.number(),
      indexVisits: z.number(),
    }),
  })
  .strict();
export type ArchitectureIndex = z.infer<typeof indexSchema>;
/** `T` read-only throughout, objects and arrays: what a frozen value
 * (`keepIndex`) is, so a caller that would change it fails to compile. */
export type Frozen<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly (infer U)[]
    ? readonly Frozen<U>[]
    : T extends object
      ? { readonly [K in keyof T]: Frozen<T[K]> }
      : T;
export type FrozenIndex = Frozen<ArchitectureIndex>;
export type FrozenEntity = Frozen<ArchitectureEntity>;
export type FrozenEdge = Frozen<ArchitectureEdge>;

export const revisionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    created: z.string(),
    source: z.string(),
    snapshotHash: z.string().optional(),
    reviewRecords: z.array(acknowledgementSchema).optional(),
    reviewRecordCount: z.number().int().nonnegative().optional(),
    reviewedAgainst: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
    parentId: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .optional(),
  })
  .strict();
export const importSourceSchema = z
  .object({
    id: z.string().min(1).max(4096),
    label: z.string().min(1).max(4096),
    kind: z.enum(["folder", "upload", "bundle"]),
    selection: z.enum(["project-documents", "all-text"]).optional(),
    /** A folder source's include, exclude and attach patterns, kept for refresh. */
    include: z.array(z.string().min(1).max(4096)).max(1000).optional(),
    exclude: z.array(z.string().min(1).max(4096)).max(1000).optional(),
    attach: z.array(z.string().min(1).max(4096)).max(1000).optional(),
  })
  .strict();
export const importResolutionSchema = z
  .object({
    path: z.string(),
    localHash: z.string().nullable(),
    incomingHash: z.string().nullable(),
    choice: z.enum(["keep-local", "take-incoming", "keep-both"]),
  })
  .strict();
export const importConflictSchema = z
  .object({
    path: z.string(),
    reason: z.string(),
    local: z.string().nullable(),
    incoming: z.string().nullable(),
    localHash: z.string().nullable(),
    incomingHash: z.string().nullable(),
    choices: z.array(z.enum(["keep-local", "take-incoming", "keep-both"])),
  })
  .strict();
const byteBudget = z.object({
  used: z.number(),
  limit: z.number(),
  net: z.number(),
  remaining: z.number(),
});
export const capacitySchema = z.object({
  live: byteBudget,
  retained: byteBudget,
  softBytes: z.number().nullable(),
  hardBytes: z.number().nullable(),
  reclaimedBytes: z.number(),
  diskAvailableBytes: z.number(),
  checkpointBytes: z.number(),
  recordBytes: z.number(),
  blockedBy: z.enum(["live", "checkpoint", "records"]).nullable(),
});
export type ArchitectureCapacity = z.infer<typeof capacitySchema>;

export const importPreviewSchema = z
  .object({
    token: z.string(),
    baseRevision: z.string().nullable(),
    capacity: capacitySchema.nullable(),
    label: z.string(),
    mode: z.enum(["add", "refresh"]),
    source: importSourceSchema,
    summary: z.object({
      added: z.array(z.string()),
      changed: z.array(z.string()),
      removed: z.array(z.string()),
      keptLocal: z.array(z.string()),
      keptShared: z.array(z.string()).default([]),
      adopted: z.array(z.string()),
      archivedMetadata: z.array(z.string()),
      keptNative: z.array(z.string()),
      sources: z.array(importSourceSchema),
    }),
    conflicts: z.array(importConflictSchema),
    /** Those that are here already, word for word. */
    unchanged: z.array(z.string()).optional(),
    /** Those among the incoming that this source brought before. */
    broughtBefore: z.array(z.string()).optional(),
    unresolvedLinks: z.number(),
    newlyBrokenAuthoredLinks: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        target: z.string(),
      }),
    ),
    warnings: z.array(z.string()),
  })
  .strict();
/** A separate branch relative to the current version. */
export const branchSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    reviewed: z.boolean(),
    lineage: z.enum(["recorded", "unknown"]),
  })
  .strict();
/** A listed revision, marked when it is a separate branch. */
export const listedRevisionSchema = revisionSchema.extend({
  branch: branchSchema.pick({ reviewed: true, lineage: true }).optional(),
});
/** Older revisions, a page at a time (newest first). */
export const revisionPageSchema = z
  .object({ items: z.array(listedRevisionSchema), total: z.number() })
  .strict();
/** The overview's counts when it is read without its records (`summary=1`). */
export const overviewSummarySchema = z
  .object({
    /** Records of each kind, owner groups left out. */
    kinds: z.record(z.string(), z.number()),
    /** Planning records (`plan:`) of each kind. */
    planningKinds: z.record(z.string(), z.number()),
    /** Documents that hold planning records. */
    planningDocuments: z.array(z.string()),
    designDocumentCount: z.number(),
    conflictCount: z.number(),
    /** Catalogue calls with unrecorded or partial argument bindings. */
    partialBindings: z.number(),
    headings: z
      .object({
        total: z.number(),
        first: z.array(
          z.object({ id: z.string(), name: z.string(), key: z.string() }),
        ),
      })
      .strict(),
    entityCount: z.number(),
  })
  .strict();
export type OverviewSummary = z.infer<typeof overviewSummarySchema>;
export const overviewSchema = z
  .object({
    index: indexSchema.nullable(),
    /** With `summary=1`: the counts, and `index` without records or edges. */
    summary: overviewSummarySchema.optional(),
    /** The newest revisions plus the current, displayed and parent ones. */
    revisions: z.array(listedRevisionSchema),
    revisionTotal: z.number(),
    /** Offset of the next page of older revisions, or null. */
    revisionNextOffset: z.number().nullable(),
    branches: z
      .object({
        counts: z
          .object({
            unreviewed: z.number(),
            unknown: z.number(),
            reviewed: z.number(),
          })
          .strict(),
        unreviewed: z.array(branchSchema),
        unknown: z.array(branchSchema),
        reviewed: z.array(branchSchema),
      })
      .strict(),
    displayedBranch: branchSchema.nullable(),
    /** How many saved versions continue from the displayed one. */
    childCount: z.number(),
    activeRevision: z.string().nullable().optional(),
    /** Documents kept on this machine: those of private import sources. */
    localDocuments: z.array(z.string()).optional(),
    /** Paths the shared design and a private source both hold. */
    privateConflicts: z
      .array(z.object({ path: z.string(), source: z.string() }).strict())
      .optional(),
    // Saved CLI patterns can exceed the limits for new upload requests.
    sources: z
      .array(
        importSourceSchema.extend({
          include: z.array(z.string()).optional(),
          exclude: z.array(z.string()).optional(),
          attach: z.array(z.string()).optional(),
        }),
      )
      .optional(),
  })
  .strict();
export const bundleSchema = z
  .object({
    schema: z.enum([
      "pymtheg.architecture-bundle/v1",
      "pymtheg.architecture-bundle/v2",
      "pymtheg.architecture-bundle/v3",
    ]),
    contentHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    revision: revisionSchema.optional(),
    index: indexSchema.extend({
      indexVersion: z
        .union([
          z.literal(2),
          z.literal(3),
          z.literal(4),
          z.literal(5),
          z.literal(6),
          z.literal(7),
          z.literal(8),
          z.literal(9),
          z.literal(10),
          z.literal(11),
          z.literal(12),
          z.literal(13),
          z.literal(14),
          z.literal(15),
          z.literal(16),
          z.literal(17),
          z.literal(18),
          z.literal(19),
          z.literal(architectureIndexVersion),
        ])
        .optional(),
    }),
    documents: z
      .array(documentSchema)
      .min(1)
      .max(maxStoredDocuments)
      .refine(
        documentCountsWithinLimits,
        "A snapshot supports 4,096 architecture documents and 10,000 observed-code parts.",
      ),
  })
  .strict()
  .refine(
    (bundle) =>
      bundle.schema !== "pymtheg.architecture-bundle/v3" ||
      !!bundle.contentHash,
    { message: "v3 bundle requires a content checksum" },
  );
export const differenceSchema = z
  .object({
    recordChanges: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          fields: z.array(
            z.object({
              path: z.string(),
              before: z.string(),
              after: z.string(),
              truncated: z.boolean(),
            }),
          ),
          truncated: z.boolean(),
        }),
      )
      .optional(),
    documentChanges: z
      .array(
        z.object({
          path: z.string(),
          startLine: z.number(),
          before: z.string(),
          after: z.string(),
          truncated: z.boolean(),
        }),
      )
      .optional(),
    removedNames: z.record(z.string(), z.string()).optional(),
    changed: z.array(z.string()),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    renamed: z.array(
      z.object({ id: z.string(), before: z.string(), after: z.string() }),
    ),
    changedDocuments: z.array(z.string()),
    removedDocuments: z.array(z.string()),
  })
  .strict();
export const searchSchema = z.array(
  z.object({
    path: z.string(),
    snippet: z.string(),
    /** Of a Markdown document, the line that it is found in, as prose. */
    line: z.string().optional(),
  }),
);
export const searchPageSchema = z.object({
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  nextOffset: z.number().int().nonnegative().nullable(),
  matches: searchSchema,
});
/** Planning record kinds: design kinds, and kinds that match code so a plan
 * can name the module, type or function it intends before it exists. Every
 * earlier plan's kinds are still here, so old plans read unchanged. */
export const planKinds = [
  "requirement",
  "decision",
  "risk",
  "question",
  "component",
  "milestone",
  "test",
  "evidence",
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
  "actor",
  "external-system",
  "data-store",
  "event",
] as const;
export const planKindSchema = z.enum(planKinds);
export type PlanKind = (typeof planKinds)[number];
/** Planned connections between records. The code kinds (calls, uses-type,
 * imports, extends) name the connection the code graph will show; implements
 * serves both. Containment is not a connection: it is the record's parent. */
export const planConnectionKinds = [
  "depends-on",
  "satisfies",
  "tests",
  "implements",
  "supersedes",
  "supports",
  "calls",
  "uses-type",
  "imports",
  "extends",
] as const;
export type PlanConnectionKind = (typeof planConnectionKinds)[number];
/** Where a planned item is meant to live in code and what it will be called.
 * A plan, never a claim: built still comes from code links. */
export const planLocationSchema = z
  .object({
    path: projectPath(
      "Use a project-relative path with / separators",
    ).optional(),
    symbol: z.string().min(1).max(1000).optional(),
    signature: z.string().min(1).max(2000).optional(),
  })
  .strict()
  .refine(
    (l) =>
      l.path !== undefined ||
      l.symbol !== undefined ||
      l.signature !== undefined,
    "Give a path, a symbol or a signature",
  );
export type PlanLocation = z.infer<typeof planLocationSchema>;
export const planTextLimit = 100_000;
export const planItemSchema = z
  .object({
    id: z.string().min(1).max(120),
    kind: planKindSchema,
    title: z.string().min(1).max(240),
    owner: z.string().min(1).max(120),
    status: z.enum([
      "proposed",
      "accepted",
      "in-progress",
      "implemented",
      "reviewed",
      "superseded",
    ]),
    detail: z.string().max(planTextLimit),
    acceptance: z.string().max(planTextLimit),
    evidence: z.string().max(100000),
    evidenceRevision: z.string().max(120),
    originRevision: z.string().max(120).optional(),
    linkReviewRevision: z.string().max(120).optional(),
    /** Server-recorded revision at which each not-yet-reviewed document link was added. Never a review. */
    linkBaselines: z
      .record(z.string().max(8192), z.string().max(120))
      .optional(),
    sourceExpectations: z.record(z.string(), z.string().length(64)).optional(),
    sourceRoots: z
      .record(
        z.string(),
        z
          .object({
            expectations: z.record(z.string(), z.string().length(64)),
            hashes: z.record(z.string(), z.string().length(64)),
            precise: z.boolean(),
          })
          .strict(),
      )
      .optional(),
    sourceHashes: z.record(z.string(), z.string().length(64)).optional(),
    sourceReviewSnapshot: z.string().max(120).optional(),
    sourceSelectionSnapshot: z.string().max(120).optional(),
    sourceSelections: z
      .record(z.string().max(8192), sourceSelectionSchema)
      .optional(),
    sourceReviewSelection: sourceSelectionSchema.optional(),
    /** The record this one is part of (`plan:<ID>`): a module holds its
     * types and functions, a component its modules. One parent; no cycles. */
    parent: z
      .string()
      .regex(/^plan:./, "A parent is a planning record ID, plan:<ID>")
      .max(8192)
      .optional(),
    /** `parts`: only its parts build it, all live ones; its own code links
     * and satisfiers do not (a requirement whose clauses each need code). */
    requires: z.literal("parts").optional(),
    location: planLocationSchema.optional(),
    /** The IDs this record had before it was renamed, oldest first: the
     * entries of versions finished under them belong to it. */
    previousIds: z.array(z.string().min(1).max(120)).max(100).optional(),
    /** The last settled wording while an edited decision is proposed. */
    previousDecision: z
      .object({
        revision: z.string().min(1).max(120),
        id: z.string().min(1).max(120),
        status: z.enum(["accepted", "implemented", "reviewed"]),
        textHash: z.string().length(64),
      })
      .optional(),
    /** Made from a design document's heading (plan-from-document.ts): the
     * heading's identity and a hash of the kind, title and note it last
     * gave the record. Only such a record is updated from its heading. */
    fromHeading: z
      .object({
        heading: z.string().min(1).max(8192),
        hash: z.string().length(64),
      })
      .strict()
      .optional(),
    links: z
      .array(
        z.object({
          kind: z.enum(planConnectionKinds),
          target: z.string().min(1).max(8192),
        }),
      )
      .max(1000)
      .default([]),
  })
  .passthrough();
export type PlanItem = z.infer<typeof planItemSchema>;
/** Save-request fields that show which source a newly added link was chosen
 * from. A save checks them for links new to the stored record only, then
 * drops them: the stored record never keeps them. */
export const newLinkSourceFields = [
  "sourceSelections",
  "sourceSelectionSnapshot",
] as const;

/** A record in the plan-item schema's key order, the order every writer of
 * a plan gives it (the store's plan text and the design folder's record
 * files alike), so its text changes only when the record does, however a
 * change added its fields. A record the schema would change keeps its own
 * order. */
export const canonicalPlanItem = <T extends { id: string }>(item: T): T =>
  canonicalFrom(item, planItemSchema.safeParse(item));
/** `canonicalPlanItem` of `item` from the plan-item schema's result for it
 * (`planItemSchema.safeParse(item)`), already made. */
export function canonicalFrom<T>(
  item: T,
  parsed: { success: boolean; data?: unknown },
): T {
  return parsed.success && sameSortedJson(parsed.data, item)
    ? (parsed.data as T)
    : item;
}
/** Which earlier revision a document link is compared with, and what it truthfully is. */
export function linkComparisonBase(
  item: Pick<
    PlanItem,
    "linkBaselines" | "linkReviewRevision" | "originRevision"
  >,
  target: string,
): {
  revision: string | undefined;
  state: "never-reviewed" | "reviewed" | "none";
  label: string;
} {
  const baseline = item.linkBaselines?.[target];
  if (baseline)
    return {
      revision: baseline,
      state: "never-reviewed",
      label: "version when this link was added",
    };
  if (item.linkReviewRevision)
    return {
      revision: item.linkReviewRevision,
      state: "reviewed",
      label: "reviewed version",
    };
  if (item.originRevision)
    return {
      revision: item.originRevision,
      state: "never-reviewed",
      label: "version when this link was added",
    };
  return { revision: undefined, state: "none", label: "earlier version" };
}
/** Whether `text` may be a plan, a fast test before the parse that
 * decides: a plan's schema value written with no escape is the literal
 * `"pymtheg.plan/v1"`, and a text with any escape (`\/`, `\u…`) may spell
 * it otherwise. It never refuses a plan. */
export const mayBePlan = (text: string) =>
  text.includes('"pymtheg.plan/v1"') || text.includes("\\");
export const planSchema = z
  .object({
    schema: z.literal("pymtheg.plan/v1"),
    items: z.array(planItemSchema).max(100000),
  })
  .passthrough();

export const impactSchema = z
  .object({
    direct: z.array(z.string()),
    transitive: z.array(z.string()),
    planning: z.array(z.string()),
  })
  .strict();

export const workIssueSchema = z
  .object({
    id: z.string(),
    kind: z.enum([
      "missing-criteria",
      "missing-evidence",
      "stale-evidence",
      "unknown-evidence",
      "unscoped-evidence",
      "broken-link",
      "unresolved-type",
      "open-decision",
      "open-question",
      "retitled-target",
      "changed-target",
      "moved-target",
      "dropped-target",
      "diverged-target",
      "unknown-link-review",
      "linked-code",
      "plan-drift",
    ]),
    message: z.string(),
    /** The same in a few words, where the kind alone says too little. */
    brief: z.string().optional(),
    origin: z.enum(["authored", "imported"]),
    target: z.string().optional(),
    /** For link findings: compared with an explicit review, or with the baseline recorded when the never-reviewed link was added. */
    linkReview: z.enum(["reviewed", "never-reviewed"]).optional(),
    /** Distinct unavailable document revisions for this record and review state. */
    missingRevisions: z.array(z.string()).optional(),
    /** A kind read one page at a time (plan drift): how many gaps of this
     * kind there are in all, when the list holds fewer. */
    kindTotal: z.number().int().optional(),
  })
  .strict();
/** One page of work issues with every kind's count (`/api/architecture/work`,
 * work-page.ts). */
export const workPageSchema = z
  .object({
    revision: z.string(),
    origin: z.enum(["authored", "imported"]).nullable(),
    /** What the issues were made from: a later page sends it back. */
    key: z.string(),
    total: z.number().int(),
    offset: z.number().int(),
    items: z.array(workIssueSchema),
    nextOffset: z.number().int().nullable(),
    kinds: z.array(
      z
        .object({
          kind: workIssueSchema.shape.kind,
          count: z.number().int(),
          kindTotal: z.number().int().optional(),
          message: z.string().optional(),
        })
        .strict(),
    ),
  })
  .strict();
