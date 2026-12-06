// SPDX-License-Identifier: MIT
import type { BranchState } from "../architecture/store-revisions.js";
import {
  planKindSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
} from "../architecture/schema.js";
import { statusFromCode } from "../architecture/plan-status.js";
import {
  planCodeStatuses,
  PlanVersionError,
} from "../architecture/plan-versions-store.js";
import { json } from "../shared/identity.js";
import { sourceTargetsSchema } from "../shared/source-contracts.js";
import { z } from "zod";
import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import type { AgentWorkspace } from "./workspace.js";
import * as studio from "../studio/service.js";

/** Search text is an index detail, not part of a record's public shape. */
function withoutSearchText<T extends { searchText?: string | undefined }>(
  entity: T,
): Omit<T, "searchText"> {
  const copy = { ...entity };
  delete copy.searchText;
  return copy;
}

/** A record's status as shown. A code item's comes from its code links
 * (built, planned, unverified, superseded) for the current plan; an earlier
 * revision shows what it stored. */
async function shownStatus(
  workspace: AgentWorkspace,
  index: ArchitectureIndex,
  revision: string | undefined,
): Promise<(e: ArchitectureEntity) => string> {
  const stored = (e: ArchitectureEntity) => e.status;
  if (
    revision ||
    !index.entities.some(
      (e) => e.id.startsWith("plan:") && statusFromCode(e.kind),
    )
  )
    return stored;
  let statuses: Record<string, string>;
  try {
    statuses = (
      await planCodeStatuses({ root: workspace.root, storedGraph: true })
    ).statuses;
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return stored;
    throw error;
  }
  return (e) =>
    (e.id.startsWith("plan:") ? statuses[e.id.slice(5)] : undefined) ??
    e.status;
}

/** Read access only. Architecture status stays an authored/imported claim. */
export function registerArchitectureTools(
  server: McpServer,
  workspace: AgentWorkspace,
  output: (value: Record<string, unknown>) => CallToolResult,
) {
  server.registerTool(
    "read_architecture",
    {
      description:
        "Read the retained architecture, including planning records and complete source documents. Imported and authored claims remain unverified. Start with summary, then page records or documents; follow stable record IDs and dependencies. Never writes the project.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: z
        .object({
          section: z
            .enum([
              "summary",
              "records",
              "record",
              "documents",
              "document",
              "search",
              "changes",
              "work",
              "branches",
              "branch_reviews",
              "branch_withdrawals",
              "source_contracts",
              "source_contract",
            ])
            .default("summary"),
          branchState: z
            .enum(["all", "unreviewed", "reviewed", "unknown"])
            .default("all"),
          revision: z.string().optional(),
          sourceSnapshotId: z.string().optional(),
          planId: z
            .string()
            .max(240)
            .optional()
            .describe(
              "Planning record ID, such as plan:R1. Selects that plan's recorded source expectations for source_contract comparisons; omit only when no per-plan comparison is needed.",
            ),
          sourceTargets: sourceTargetsSchema.optional(),
          previous: z.string().optional(),
          id: z.string().optional(),
          path: z.string().optional(),
          query: z.string().max(256).default(""),
          owner: z.string().optional(),
          kind: z
            .union([
              z.enum([
                "route",
                "command",
                "review",
                "profile",
                "release",
                "document",
                "heading",
                "owner",
              ]),
              planKindSchema,
            ])
            .optional(),
          offset: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(50).default(20),
          characterOffset: z.number().int().min(0).default(0),
        })
        .strict(),
    },
    async (a, ctx) => {
      if (a.section === "source_contracts")
        return output(
          await studio.sourceContractPage(
            workspace.access,
            {
              ...(a.sourceSnapshotId ? { snapshotId: a.sourceSnapshotId } : {}),
              ...(a.path ? { file: a.path } : {}),
              query: a.query,
              offset: a.offset,
              limit: a.limit,
              targets: a.sourceTargets,
            },
            ctx.mcpReq.signal,
          ),
        );
      if (a.section === "source_contract") {
        if (!a.id?.startsWith("source:"))
          throw Error(
            "Choose a source:<file>#<component> ID from source_contracts",
          );
        const snapshotId =
          a.sourceSnapshotId ??
          (
            await studio.sourceContractPage(
              workspace.access,
              { targets: [a.id], limit: 1 },
              ctx.mcpReq.signal,
            )
          ).snapshotId;
        return output(
          await studio.sourceContractDetail(
            workspace.access,
            { id: a.id, snapshotId, revision: a.revision, planId: a.planId },
            ctx.mcpReq.signal,
          ),
        );
      }
      if (a.section === "search" && a.offset > 0 && !a.revision)
        throw Error(
          "Continue search with the revision returned by its first page",
        );
      const { index } = await studio.architectureOverview(
        workspace.access,
        a.revision,
      );
      const boundary =
        "Stored architecture information. Import, planning status and linked evidence are not semantic verification.";
      if (!index) return output({ boundary, available: false, revisions: [] });
      // Branches and revisions are read a page at a time from the store.
      const branchesIn = (state: BranchState) =>
        studio.architectureBranches(workspace.access, state, a.offset, a.limit);
      const all = await branchesIn("all");
      const common = {
        boundary,
        revision: index.id,
        branchCounts: all.counts,
      };
      const paged = (items: unknown[]) => ({
        ...common,
        total: items.length,
        offset: a.offset,
        items: items.slice(a.offset, a.offset + a.limit),
        nextOffset:
          a.offset + a.limit < items.length ? a.offset + a.limit : null,
      });
      const planningDocuments = new Set(
        index.entities.filter((e) => e.planning).map((e) => e.document),
      );
      switch (a.section) {
        case "branch_withdrawals":
          if (!a.id) throw Error("Choose a branch acknowledgement ID");
          return output({
            ...common,
            ...(await studio.branchWithdrawalHistory(
              workspace.access,
              a.id,
              a.offset,
              a.limit,
            )),
          });
        case "branch_reviews":
          return output({
            ...common,
            ...(await studio.branchReviewHistory(
              workspace.access,
              a.id ?? index.id,
              a.offset,
              a.limit,
            )),
          });
        case "branches": {
          const page = await branchesIn(a.branchState ?? "all");
          return output({
            ...common,
            total: page.total,
            offset: a.offset,
            items: page.items,
            nextOffset:
              a.offset + a.limit < page.total ? a.offset + a.limit : null,
          });
        }
        case "work":
          return output(
            paged(
              await studio.architectureWork(
                workspace.access,
                index.id,
                ctx.mcpReq.signal,
              ),
            ),
          );
        case "summary": {
          const [needing, unknown, reviewed, revisions] = await Promise.all([
            branchesIn("unreviewed"),
            branchesIn("unknown"),
            branchesIn("reviewed"),
            studio.architectureRevisionPage(
              workspace.access,
              a.offset,
              a.limit,
            ),
          ]);
          return output({
            ...common,
            branchesNeedingReview: needing.items,
            unknownLineage: unknown.items,
            reviewedBranches: reviewed.items,
            branchPaging: {
              offset: a.offset,
              limit: a.limit,
              nextOffset:
                a.offset + a.limit <
                Math.max(needing.total, unknown.total, reviewed.total)
                  ? a.offset + a.limit
                  : null,
            },
            measurements: {
              ...index.measurements,
              documents: index.entities.filter(
                (e) =>
                  e.kind === "document" && !planningDocuments.has(e.document),
              ).length,
              storedDocuments: index.documents.length,
            },
            warnings: index.warnings,
            revisions: revisions.items,
            totalRevisions: revisions.total,
          });
        }
        case "records": {
          const shown = await shownStatus(workspace, index, a.revision);
          return output(
            paged(
              index.entities
                .map((e) => ({ ...e, status: shown(e) }))
                .filter(
                  (e) =>
                    (!a.owner || e.owner === a.owner) &&
                    (!a.kind || e.kind === a.kind) &&
                    `${e.key} ${e.summary} ${e.kind} ${e.status} ${e.searchText ?? ""}`
                      .toLowerCase()
                      .includes(a.query.toLowerCase()),
                )
                .map(withoutSearchText)
                .map((e) => ({
                  ...e,
                  summary: e.summary.slice(0, 1000),
                  summaryTruncated: e.summary.length > 1000,
                })),
            ),
          );
        }
        case "documents":
          return output(paged(index.documents));
        case "record": {
          if (!a.id) throw Error("Choose a record ID");
          const record = await studio.architectureRecord(
            workspace.access,
            index.id,
            a.id,
          );
          const content =
            Buffer.byteLength(json(record.data)) > 128 * 1024
              ? {
                  dataOmitted: true,
                  reason:
                    "Read the complete original document in character pages.",
                  document: record.entity.document,
                  pointer: record.entity.pointer,
                }
              : { data: record.data };
          const shown = await shownStatus(workspace, index, a.revision);
          const entity = {
            ...withoutSearchText(record.entity),
            status: shown(record.entity),
          };
          return output({
            ...common,
            entity,
            ...content,
            dependents: record.dependents.slice(a.offset, a.offset + a.limit),
            totalDependents: record.dependents.length,
            impact: Object.fromEntries(
              Object.entries(record.impact).map(([kind, items]) => [
                kind,
                {
                  total: items.length,
                  items: items.slice(a.offset, a.offset + a.limit),
                },
              ]),
            ),
            outgoing: index.edges
              .filter((e) => e.from === a.id)
              .slice(a.offset, a.offset + a.limit),
          });
        }
        case "document": {
          if (!a.path) throw Error("Choose a retained document path");
          const document = await studio.architectureDocument(
            workspace.access,
            index.id,
            a.path,
          );
          return output({
            ...common,
            path: document.path,
            characterOffset: a.characterOffset,
            text: document.text.slice(
              a.characterOffset,
              a.characterOffset + 16000,
            ),
            totalCharacters: document.text.length,
            nextCharacterOffset:
              a.characterOffset + 16000 < document.text.length
                ? a.characterOffset + 16000
                : null,
          });
        }
        case "search": {
          const query = a.query.trim().toLowerCase();
          const records = query
            ? index.entities.filter(
                (e) =>
                  e.planning &&
                  `${e.key} ${e.summary} ${e.searchText ?? ""}`
                    .toLowerCase()
                    .includes(query),
              )
            : [];
          return output({
            ...common,
            recordMatches: records
              .slice(a.offset, a.offset + a.limit)
              .map((e) => ({
                id: e.id,
                name: e.name,
                kind: e.kind,
                document: e.document,
              })),
            recordTotal: records.length,
            nextRecordOffset:
              a.offset + a.limit < records.length ? a.offset + a.limit : null,
            ...(await studio.searchArchitecturePage(
              workspace.access,
              index.id,
              a.query,
              a.offset,
              a.limit,
            )),
          });
        }
        case "changes": {
          if (!a.previous) throw Error("Choose the previous revision");
          return output({
            ...common,
            previous: a.previous,
            ...(await studio.compareArchitecture(
              workspace.access,
              index.id,
              a.previous,
            )),
          });
        }
      }
    },
  );
}
