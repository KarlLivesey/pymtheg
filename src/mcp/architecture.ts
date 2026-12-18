// SPDX-License-Identifier: MIT
import { workPage } from "../architecture/work-page.js";
import type { BranchState } from "../architecture/store-revisions.js";
import {
  planKindSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
  type Frozen,
} from "../architecture/schema.js";
import type { ArchitectureView } from "../architecture/view.js";
import { statusFromCode } from "../architecture/plan-status.js";
import {
  blocksInIndexOrder,
  searchListingInIndexOrder,
} from "../architecture/plan-entities.js";
import type { SearchListing } from "../architecture/plan-entity.js";
import { jsonReadable, readFresh } from "../architecture/plan-rows.js";
import {
  planCodeStatuses,
  PlanVersionError,
} from "../architecture/plan-versions-store.js";
import { textPage } from "../shared/text-pages.js";
import { json } from "../shared/identity.js";
import { sourceTargetsSchema } from "../shared/source-contracts.js";
import { z } from "zod";
import type { McpServer, CallToolResult } from "@modelcontextprotocol/server";
import * as agentWorkspace from "./workspace.js";
import type { AgentWorkspace } from "./workspace.js";
import type { StudioService } from "../studio/service.js";
import * as architectureAccess from "../studio/service-architecture-access.js";
import { refusal } from "./operation-errors.js";
import * as studio from "../studio/service.js";
import { keptView } from "../studio/service-revision-index.js";
import { designBoundary } from "../architecture/design-local.js";
import { loadDesignTextForRead } from "../architecture/design-sync.js";
import { sourceRegistryPath } from "../architecture/import-merge.js";

/** How many of `items` are `wanted`. */
function count<T>(items: Iterable<T>, wanted: (item: T) => boolean) {
  let n = 0;
  for (const item of items) if (wanted(item)) n++;
  return n;
}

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
  access: StudioService,
  root: string,
  index: ArchitectureIndex | ArchitectureView,
  revision: string | undefined,
): Promise<(e: Pick<ArchitectureEntity, "id" | "status">) => string> {
  const stored = (e: Pick<ArchitectureEntity, "id" | "status">) => e.status;
  if (revision) return stored;
  const records = await studio.architecturePlanningRecords(access, index);
  const fromCode = records
    .each(new Set(planKindSchema.options.filter(statusFromCode)))
    [Symbol.iterator]();
  try {
    if (fromCode.next().done) return stored;
  } finally {
    fromCode.return?.();
  }
  let statuses: Record<string, string>;
  try {
    const read = await planCodeStatuses({
      root,
      storedGraph: true,
      designLoaded: true,
    });
    // Read for the head as it is now: another revision than the answer's
    // (a load or save committed since the view was read) is not mixed in.
    if (read.revision !== index.id) throw new HeadMoved();
    statuses = read.statuses;
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return stored;
    throw error;
  }
  return (e) =>
    (e.id.startsWith("plan:") ? statuses[e.id.slice(5)] : undefined) ??
    e.status;
}

/** The head moved on between two reads of one answer: it is read again. */
class HeadMoved extends Error {
  constructor() {
    super(
      "The design changed while it was read, again and again; read it again.",
    );
  }
}
/** How many times one answer is read whole while the head moves on. */
const headReads = 3;

/** Read access only. Architecture status stays an authored/imported claim. */
export function registerArchitectureTools(
  server: McpServer,
  workspace: AgentWorkspace,
  output: (value: Record<string, unknown>, failed?: boolean) => CallToolResult,
) {
  server.registerTool(
    "read_architecture",
    {
      description:
        "Read the retained architecture, including planning records and complete source documents. Imported and authored claims remain unverified. Start with summary, then page records or documents (a private source's documents are marked local: kept on this machine, never committed); follow stable record IDs and dependencies. model (id) turns a catalogue function record and the records it calls into design-language source to check: abstract ops for the callees, a flow calling them in order, arguments bound only where the catalogue's bindings name a parameter or an earlier call, everything else unknown and listed as unresolved. contracts checks every catalogue function's call edges against the signatures they call, paged by function (at most 20): each argument agrees, disagrees (with the checker's message) or is unresolved (with its reason; never a pass). compare (path, toPath) lists what one revision of a catalogue adds, removes and changes against another, by stable function and type ID, with the changed fields and relationships, paged. attachments lists the large files a folder import kept by path, size and SHA-256 (not stored or parsed); attachment (path, its sourceId when several sources keep that path, byteOffset) reads one from its source folder in pages, only while the file still matches its hash (state changed or missing otherwise). Never writes the project.",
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
              "attachments",
              "attachment",
              "search",
              "changes",
              "work",
              "branches",
              "branch_reviews",
              "branch_withdrawals",
              "source_contracts",
              "source_contract",
              "compare",
              "model",
              "contracts",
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
          toPath: z
            .string()
            .optional()
            .describe(
              "compare: the other revision of path's catalogue (both documents of one revision)",
            ),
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
          characterOffset: z
            .number()
            .int()
            .min(0)
            .default(0)
            .describe(
              "Document offset in UTF-16 code units. Continue with nextCharacterOffset and the same revision.",
            ),
          byteOffset: z
            .number()
            .int()
            .min(0)
            .default(0)
            .describe("attachment: where the page starts, in bytes"),
          source: z
            .string()
            .max(4096)
            .optional()
            .describe(
              "attachment: the import source ID (sourceId) the attachments list gives, when more than one source keeps a file at path",
            ),
        })
        .strict(),
    },
    async (a, ctx) => {
      try {
        // The project a server started in a subdirectory reads is the one
        // above it, as plan_versions resolves it.
        const { root, access } = await agentWorkspace.projectAccess(workspace);
        // One answer from one revision: a head read whose parts would come
        // from two (the head moved on between them) is read again whole.
        const read = async (): Promise<CallToolResult> => {
          // The design folder is checked first, as plan_versions and Studio's
          // reads check it, for every action that reads the head: a file
          // edited by hand is loaded before anything is read, and the reads
          // below are told so (designLoaded), so none loads it mid-call
          // under a view read before. A named revision never changes: it is
          // read without loading the folder, which may not load.
          if (a.revision)
            await architectureAccess.openReader(access.architecture);
          else await loadDesignTextForRead(root, undefined, ctx.mcpReq.signal);
          if (a.section === "source_contracts")
            return output(
              await studio.sourceContractPage(
                access,
                {
                  ...(a.sourceSnapshotId
                    ? { snapshotId: a.sourceSnapshotId }
                    : {}),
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
                  access,
                  { targets: [a.id], limit: 1 },
                  ctx.mcpReq.signal,
                )
              ).snapshotId;
            return output(
              await studio.sourceContractDetail(
                access,
                {
                  id: a.id,
                  snapshotId,
                  revision: a.revision,
                  planId: a.planId,
                },
                ctx.mcpReq.signal,
              ),
            );
          }
          if (a.section === "search" && a.offset > 0 && !a.revision)
            throw Error(
              "Continue search with the revision returned by its first page",
            );
          // The revision as Studio's records page reads it (keptView: the
          // active revision's planning records from the rows, an earlier
          // revision as a side), never its whole index.
          const index =
            (await keptView(access.architecture, a.revision))?.view ?? null;
          const boundary =
            "Stored architecture information. Import, planning status and linked evidence are not semantic verification.";
          if (!index)
            return output({
              boundary,
              available: false,
              revisions: [],
              next: "No architecture is stored for this project yet. Add design documents with design_documents (action “put” or “import”), or start a version with plan_versions.",
            });
          // Branches and revisions are read a page at a time from the store.
          const branchesIn = (state: BranchState) =>
            studio.architectureBranches(access, state, a.offset, a.limit);
          const all = await branchesIn("all");
          const common = {
            boundary,
            revision: index.id,
            branchCounts: all.counts,
          };
          // One page of `items`, read one at a time; only the page is shown.
          const paged = <T>(
            items: Iterable<T>,
            show: (item: T) => unknown = (item) => item,
          ) => {
            let total = 0;
            const page: unknown[] = [];
            for (const item of items) {
              if (total >= a.offset && total < a.offset + a.limit)
                page.push(show(item));
              total++;
            }
            return {
              ...common,
              total,
              offset: a.offset,
              items: page,
              nextOffset:
                a.offset + a.limit < total ? a.offset + a.limit : null,
            };
          };
          // Planning records come from the store's rows when they are current;
          // read them before the next await (see architecturePlanningRecords).
          const planningRecords = () =>
            studio.architecturePlanningRecords(access, index);
          switch (a.section) {
            case "branch_withdrawals":
              if (!a.id) throw Error("Choose a branch acknowledgement ID");
              return output({
                ...common,
                ...(await studio.branchWithdrawalHistory(
                  access,
                  a.id,
                  a.offset,
                  a.limit,
                )),
              });
            case "branch_reviews":
              return output({
                ...common,
                ...(await studio.branchReviewHistory(
                  access,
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
            case "work": {
              // Counted as Needs attention counts them (a summarized
              // document walked only where the page reaches it).
              const page = workPage(
                (
                  await studio.architectureWorkIssues(
                    access,
                    index.id,
                    ctx.mcpReq.signal,
                    true,
                  )
                ).issues,
                a.offset,
                a.limit,
              );
              return output({
                ...common,
                total: page.total,
                offset: a.offset,
                items: page.items,
                nextOffset: page.nextOffset,
              });
            }
            case "summary": {
              const [needing, unknown, reviewed, revisions] = await Promise.all(
                [
                  branchesIn("unreviewed"),
                  branchesIn("unknown"),
                  branchesIn("reviewed"),
                  studio.architectureRevisionPage(access, a.offset, a.limit),
                ],
              );
              const planningDocuments = new Set(
                (await planningRecords()).documents(),
              );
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
                  // No planning record is a document: a view that keeps its
                  // native records elsewhere counts without reading them.
                  documents: count(
                    index.residentEntities?.() ?? index.entities(),
                    (e) =>
                      e.kind === "document" &&
                      !planningDocuments.has(e.document),
                  ),
                  storedDocuments: index.documents.length,
                },
                warnings: index.warnings,
                revisions: revisions.items,
                totalRevisions: revisions.total,
              });
            }
            case "records": {
              const shown = await shownStatus(access, root, index, a.revision);
              // The store the records are read from, opened before them (no
              // await after the records are read).
              const store = await architectureAccess.open(access.architecture);
              const records = await planningRecords();
              const query = a.query.toLowerCase();
              // Every record is matched as its listing, as Studio's records page
              // matches it; only the page's records are read whole (hashes).
              function* matching(index: ArchitectureView) {
                for (const listed of searchListingInIndexOrder(
                  index,
                  records,
                )) {
                  const e = { ...listed, status: shown(listed) };
                  if (
                    (!a.owner || e.owner === a.owner) &&
                    (!a.kind || e.kind === a.kind) &&
                    `${e.key} ${e.summary} ${e.kind} ${e.status} ${e.searchText ?? ""}`
                      .toLowerCase()
                      .includes(query)
                  )
                    yield e;
                }
              }
              const show = (listed: Frozen<SearchListing>) => {
                const e = listed.planning
                  ? {
                      ...(records.get(listed.id) ?? listed),
                      status: listed.status,
                    }
                  : listed;
                return {
                  ...withoutSearchText(e),
                  summary: e.summary.slice(0, 1000),
                  summaryTruncated: e.summary.length > 1000,
                };
              };
              // Without a query, a planning document whose rows answer is
              // counted in SQL and only the page's records are read
              // (`searchRows`, as Studio's records page reads them), so a page
              // costs the same wherever it is; its matches are the walk's
              // (owner and kind alone).
              // A filter SQLite would read otherwise (a lone surrogate) is
              // matched by the walk.
              const sqlReads =
                !query &&
                (!a.owner || jsonReadable(a.owner)) &&
                (!a.kind || jsonReadable(a.kind));
              const pageOf = () => {
                const blocks = sqlReads
                  ? records.searchRows?.({
                      owner: a.owner,
                      kind: a.kind,
                      query: "",
                      codeStatuses: {},
                    })
                  : undefined;
                if (!blocks) return undefined;
                let total = 0;
                const items: unknown[] = [];
                for (const e of blocksInIndexOrder(index, records, blocks)) {
                  if ("tally" in e) {
                    const matched = e.tally().matched;
                    const from = Math.max(a.offset - total, 0),
                      to = Math.min(end - total, matched);
                    if (from < to)
                      for (const listed of e.page(from, to - from))
                        items.push(show({ ...listed, status: shown(listed) }));
                    total += matched;
                  } else if (
                    (!a.owner || e.owner === a.owner) &&
                    (!a.kind || e.kind === a.kind)
                  ) {
                    if (total >= a.offset && total < end)
                      items.push(show({ ...e, status: shown(e) }));
                    total++;
                  }
                }
                return { total, items };
              };
              const end = a.offset + a.limit;
              // Each document's tally and slice read in one read
              // transaction: a save between them is in both or neither.
              const found = store ? readFresh(store.db, pageOf) : pageOf();
              if (!found) return output(paged(matching(index), show));
              const { total, items } = found;
              return output({
                ...common,
                total,
                offset: a.offset,
                items,
                nextOffset: end < total ? end : null,
              });
            }
            case "documents": {
              // Documents of private sources stay on this machine, never in the
              // committed design folder (design-local.ts).
              const registry = index.documents.some(
                (d) => d.path === sourceRegistryPath,
              )
                ? (
                    await studio.architectureDocument(
                      access,
                      index.id,
                      sourceRegistryPath,
                    )
                  ).text
                : undefined;
              const { local } = designBoundary(
                (path) => (path === sourceRegistryPath ? registry : undefined),
                index.documents.map((d) => d.path),
              );
              return output(
                paged(index.documents, (d) =>
                  local.has(d.path) ? { ...d, local: true } : d,
                ),
              );
            }
            case "attachments":
              // Large files a folder import kept by path, size and hash, each
              // with whether its file still holds that content.
              return output(
                paged(await studio.architectureAttachments(access, index.id)),
              );
            case "attachment":
              if (!a.path) throw Error("Choose a recorded attachment path");
              return output({
                ...common,
                ...(await studio.architectureAttachmentPage(
                  access,
                  index.id,
                  a.path,
                  a.source,
                  a.byteOffset,
                )),
              });
            case "record": {
              if (!a.id) throw Error("Choose a record ID");
              const record = await studio.architectureRecord(
                access,
                index.id,
                a.id,
                true,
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
              const shown = await shownStatus(access, root, index, a.revision);
              const entity = {
                ...withoutSearchText(record.entity),
                status: shown(record.entity),
              };
              return output({
                ...common,
                entity,
                ...content,
                dependents: record.dependents.slice(
                  a.offset,
                  a.offset + a.limit,
                ),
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
                outgoing: index
                  .edgesFrom(a.id)
                  .slice(a.offset, a.offset + a.limit),
              });
            }
            case "model":
              if (!a.id)
                throw Error("model takes id: a catalogue function record's ID");
              return output({
                ...common,
                ...(await studio.recordModel(access, index.id, a.id)),
                next: "Check source with check_design (file and buffers, e.g. file record-model.pym with buffers {'record-model.pym': source}); every unknown is a fact the catalogue does not give (unresolved). Refine it into your design; the record stays the source.",
              });
            case "contracts": {
              const page = await studio.contractAgreement(
                access,
                index.id,
                a.offset,
                a.limit,
              );
              const next = page.offset + page.functions.length;
              return output({
                ...common,
                ...page,
                next:
                  next < page.totalFunctions
                    ? `More functions: read section contracts with revision ${page.revision} and offset ${next}. A disagreement names the argument and the checker's message; unresolved is never a pass (read its reasons, or the function's model section).`
                    : "Every catalogue function with call edges is listed. A disagreement names the argument and the checker's message; unresolved is never a pass.",
              });
            }
            case "compare": {
              if (!a.path || !a.toPath)
                throw Error(
                  "compare takes path and toPath: two revisions of one catalogue",
                );
              return output({
                ...common,
                ...(await studio.compareCatalogues(
                  access,
                  index.id,
                  a.path,
                  a.toPath,
                  a.offset,
                  a.limit,
                )),
              });
            }
            case "document": {
              if (!a.path) throw Error("Choose a retained document path");
              const document = await studio.architectureDocument(
                access,
                index.id,
                a.path,
              );
              const page = textPage(
                document.text,
                Math.min(a.characterOffset, document.text.length),
                16000,
                "nextCharacterOffset",
              );
              return output({
                ...common,
                path: document.path,
                characterOffset: a.characterOffset,
                text: page.text,
                totalCharacters: document.text.length,
                nextCharacterOffset: page.nextOffset,
              });
            }
            case "search": {
              const query = a.query.trim().toLowerCase();
              const records = await planningRecords();
              function* matching(index: ArchitectureView) {
                if (!query) return;
                // Search listings: the text matched, without the hashes.
                for (const e of searchListingInIndexOrder(index, records))
                  if (
                    e.planning &&
                    `${e.key} ${e.summary} ${e.searchText ?? ""}`
                      .toLowerCase()
                      .includes(query)
                  )
                    yield e;
              }
              const matches = paged(matching(index), (e) => ({
                id: e.id,
                name: e.name,
                kind: e.kind,
                document: e.document,
              }));
              return output({
                ...common,
                recordMatches: matches.items,
                recordTotal: matches.total,
                nextRecordOffset: matches.nextOffset,
                ...(await studio.searchArchitecturePage(
                  access,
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
                  access,
                  index.id,
                  a.previous,
                )),
              });
            }
          }
        };
        for (let attempt = 1; ; attempt++)
          try {
            return await read();
          } catch (error) {
            if (!(error instanceof HeadMoved) || attempt === headReads)
              throw error;
          }
      } catch (error) {
        // Refused as plan_versions refuses: an error with its code, and what
        // to do (a design file that does not load names it).
        return output({ error: refusal(error, workspace.root) }, true);
      }
    },
  );
}
