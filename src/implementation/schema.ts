// SPDX-License-Identifier: MIT
import { z } from "zod";
import { libraryEvidence } from "../graph/identity.js";
import type { LibraryEvidence } from "../graph/types.js";
import {
  createObservedGraphV2Validator,
  type ObservedGraphV2Validator,
  validateObservedPartV2,
  validateObservedGraphProvenance,
  validateObservedGraphV2Header,
} from "./schema-provenance.js";

const relativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.split("/").includes(".."),
    "Use a project-relative source path",
  );
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const span = z
  .object({
    file: relativePath,
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .strict();
const versionSchema = z
  .object({
    label: z.string(),
    gitCommit: z.string().nullable(),
    // D22: unknown when Git was not asked (an untrusted folder) or failed.
    dirty: z.union([z.boolean(), z.literal("unknown")]),
  })
  .strict();
const omittedFile = z
  .object({
    path: relativePath,
    bytes: z.number().int().nonnegative(),
    reason: z.string().max(1000),
  })
  .strict();
const nodeKindsV1 = [
  "module",
  "binding",
  "function",
  "method",
  "class",
  "interface",
  "type",
] as const;
const bodyCategory = z.enum([
  "declaration-only",
  "empty",
  "fail-fast",
  "present",
  "unparsed",
]);
const edgeKindsV1 = [
  "contains",
  "imports",
  "calls",
  "uses-type",
  "references",
  "written-by",
] as const;
const diagnostic = z
  .object({
    span,
    severity: z.enum(["error", "warning"]),
    message: z.string(),
  })
  .strict();
export const observedGraphSchema = z
  .object({
    schema: z.literal("pymtheg.observed-graph/v1"),
    snapshotId: digest,
    projectId: z.string().nullable(),
    version: versionSchema,
    reader: z.object({ id: z.string(), version: z.string() }).strict(),
    dependencyModel: z.enum(["lexical-v1", "lexical-v2"]).optional(),
    moduleObjectAliases: z
      .array(z.object({ file: relativePath, target: relativePath }).strict())
      .max(100000)
      .optional(),
    originIndependentTargets: z
      .array(z.string().max(8192))
      .max(100000)
      .optional(),
    requireOriginsIncomplete: z.literal(true).optional(),
    opaqueExportFiles: z.array(relativePath).max(10000).optional(),
    commonjsFiles: z.array(relativePath).max(10000).optional(),
    moduleMemberAliases: z
      .array(
        z
          .object({
            file: relativePath,
            name: z.string(),
            target: relativePath,
            targetName: z.string().optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    inheritanceForwards: z
      .array(
        z
          .object({
            file: relativePath,
            name: z.string(),
            target: relativePath,
            targetName: z.string().optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    inheritanceOrigins: z
      .array(
        z
          .object({
            owner: z.string().max(8192),
            base: z.string().max(8192).nullable(),
            importTarget: z
              .object({ file: relativePath, name: z.string() })
              .strict()
              .optional(),
            uncertain: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    escapedImports: z
      .array(
        z
          .object({
            file: relativePath,
            name: z.string(),
            moduleObject: z.literal(true).optional(),
            memberObject: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    importedWrites: z
      .array(
        z
          .object({
            file: relativePath,
            name: z.string(),
            writer: z.string(),
            span,
            moduleObject: z.literal(true).optional(),
            memberObject: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    exports: z
      .array(
        z
          .object({
            file: relativePath,
            name: z.string(),
            nodeId: z.string(),
            mutable: z.boolean().optional(),
            callableMutable: z.boolean().optional(),
          })
          .strict(),
      )
      .max(100000)
      .optional(),
    scope: z
      .object({
        files: z.array(relativePath).max(10000),
        discoveryComplete: z.boolean(),
      })
      .strict(),
    files: z
      .array(
        z
          .object({
            path: relativePath,
            hash: digest,
            bytes: z.number().int().nonnegative(),
            text: z.string().optional(),
            coverage: z
              .object({
                declarations: z.enum(["complete", "partial"]),
                relationships: z.enum(["complete", "partial"]),
              })
              .optional(),
          })
          .strict(),
      )
      .max(10000),
    omittedFiles: z.array(omittedFile).max(10000).optional(),
    nodes: z
      .array(
        z
          .object({
            id: z.string().max(8192),
            name: z.string(),
            qualifiedName: z.string(),
            moduleScoped: z.boolean().optional(),
            kind: z.enum(nodeKindsV1),
            span,
            signature: z.string(),
            declarationHash: digest,
            body: bodyCategory,
            bodyHash: digest.nullable(),
          })
          .strict(),
      )
      .max(100000),
    edges: z
      .array(
        z
          .object({
            from: z.string(),
            to: z.string().nullable(),
            targetName: z.string(),
            kind: z.enum(edgeKindsV1),
            resolution: z.enum(["resolved", "unresolved"]),
            targetKind: z
              .enum([
                "project",
                "builtin",
                "external-package",
                "local-binding",
                "unknown",
              ])
              .optional(),
            span,
            importTarget: z
              .object({ file: relativePath, name: z.string() })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .max(1000000),
    diagnostics: z.array(diagnostic),
    completeness: z.enum(["complete", "partial"]),
    coverage: z
      .object({
        declarations: z.enum(["complete", "partial"]),
        relationships: z.enum(["complete", "partial"]),
      })
      .strict(),
    limitations: z.array(z.string()),
    staleFiles: z.array(relativePath).default([]),
  })
  .strict();
export type ObservedGraph = z.infer<typeof observedGraphSchema>;
export interface ObservedSource {
  path: string;
  text: string;
  hash: string;
}

export { validateObservedGraphProvenance };
export {
  finishObservedGraphV2,
  observedNodeId,
  parseObservedNodeId,
  type ObservedGraphV2Totals,
  type ObservedNodeIdParts,
} from "./schema-provenance.js";
export function readObservedGraph(value: unknown): ObservedGraph {
  return validateObservedGraphProvenance(observedGraphSchema.parse(value));
}

// Observed graph v2 (OBS-0): a projection of the code graph, stored and
// checked one file part at a time. It has no whole-graph count or byte cap;
// every bound below is per item.
const languageId = z.enum(["go", "rust"]);
const declarationCoverage = z.enum(["complete", "partial"]);
const coverageV2 = z
  .object({
    declarations: declarationCoverage,
    relationships: z.enum(["complete", "complete-with-assumptions", "partial"]),
    targets: z.enum(["complete", "partial"]),
  })
  .strict();
const label = z.string().min(1).max(256);
const graphKind = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9_-]*$/);
const nodeId = z.string().max(8192);
export const targetAvailabilities = [
  "observed",
  "outside-selection",
  "omitted",
  "unmapped-kind",
] as const;
const availability = z.enum(targetAvailabilities);
/** The graph's library target (`LibraryTarget`); `libraryTarget` checks it. */
const libraryTargetSchema = z
  .object({
    ecosystem: z.string(),
    unit: z.string(),
    symbol: z.string().optional(),
    version: z.string().optional(),
    versionSource: z.string().optional(),
    evidence: z.enum(
      Object.keys(libraryEvidence) as [LibraryEvidence, ...LibraryEvidence[]],
    ),
  })
  .strict();
const setTarget = z.union([
  z.object({ id: nodeId, availability }).strict(),
  z.object({ library: libraryTargetSchema }).strict(),
]);

export const observedGraphV2HeaderSchema = z
  .object({
    schema: z.literal("pymtheg.observed-graph/v2"),
    snapshotId: digest,
    projectId: z.string().nullable(),
    version: versionSchema,
    reader: z
      .object({
        id: z.string(),
        version: z.string(),
        /** Per language: which route decided its links. */
        route: z.partialRecord(languageId, z.enum(["default", "toolchain"])),
      })
      .strict(),
    /** The selection; omitted files are in it but have no part. */
    scope: z
      .object({ files: z.array(relativePath), discoveryComplete: z.boolean() })
      .strict(),
    omittedFiles: z.array(omittedFile).optional(),
    completeness: z.enum(["complete", "partial"]),
    coverage: coverageV2,
    limitations: z.array(z.string()),
    staleFiles: z.array(relativePath).default([]),
  })
  .strict();
export type ObservedGraphV2Header = z.infer<typeof observedGraphV2HeaderSchema>;

const nodeV2 = z
  .object({
    /** `lang:path#languageKind:identity[@ordinal]`; see `observedNodeId`. */
    id: nodeId,
    name: z.string(),
    qualifiedName: z.string(),
    kind: z.enum([...nodeKindsV1, "field", "macro", "impl"]),
    language: languageId,
    languageKind: graphKind,
    /** More than one node in this file has this graph kind and identity. */
    sharedIdentity: z.boolean(),
    span,
    signature: z.string(),
    declarationHash: digest,
    body: bodyCategory,
    bodyHash: digest.nullable(),
  })
  .strict();
const edgeV2 = z
  .object({
    from: nodeId,
    /** A resolved edge's one target (else `targets` lists several). */
    to: nodeId.nullable(),
    availability: availability.optional(),
    targetName: z.string(),
    kind: z.enum([...edgeKindsV1, "implements", "uses-macro"]),
    graphKind,
    /** Two states: the complete target set is known, or it is not. */
    resolution: z.enum(["resolved", "library", "unresolved", "failed"]),
    library: libraryTargetSchema.optional(),
    /** A resolved edge with several targets, all real (build variants, union members). */
    targets: z
      .object({
        /** The first 16 targets; `count` is the true size of the set. */
        items: z.array(setTarget).min(1).max(16),
        count: z.number().int().min(2),
      })
      .strict()
      .optional(),
    failedFiles: z.array(relativePath).min(1).optional(),
    assumptions: z.array(label).min(1).max(16).optional(),
    span,
  })
  .strict();
export const observedPartV2Schema = z
  .object({
    file: z
      .object({
        path: relativePath,
        hash: digest,
        bytes: z.number().int().nonnegative(),
        text: z.string().optional(),
        status: z.enum(["clean", "partial", "failed"]),
        coverage: coverageV2,
      })
      .strict(),
    nodes: z.array(nodeV2),
    edges: z.array(edgeV2),
    diagnostics: z.array(diagnostic),
  })
  .strict();
export type ObservedPartV2 = z.infer<typeof observedPartV2Schema>;

export function readObservedGraphV2Header(
  value: unknown,
): ObservedGraphV2Header {
  return validateObservedGraphV2Header(
    observedGraphV2HeaderSchema.parse(value),
  );
}

/**
 * Checks a v2 observation part by part: each part is parsed and checked
 * alone against the header, and only per-file facts and counters are kept,
 * so memory follows the largest part, not the project.
 */
export type ObservedGraphV2Reader = ObservedGraphV2Validator;
export function createObservedGraphV2Reader(
  header: unknown,
): ObservedGraphV2Reader {
  return createObservedGraphV2Validator(readObservedGraphV2Header(header));
}
export function readObservedPartV2(
  reader: ObservedGraphV2Reader,
  value: unknown,
): ObservedPartV2 {
  return validateObservedPartV2(reader, observedPartV2Schema.parse(value));
}
