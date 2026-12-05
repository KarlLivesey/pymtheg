// SPDX-License-Identifier: MIT
/** MCP `plan_versions`: the plan → build → next version loop for an agent.
 *
 * status, item, drift and finish first bring the graph up to date through the
 * connection's graph worker (the same incremental sync `code_graph` queries
 * use), waiting up to the inline bound. The answer itself is then read
 * without syncing on this thread. When the update cannot finish in time, or
 * another job holds the graph, the answer says so and keeps
 * `graph.staleFiles`. */
import { z } from "zod";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { agentLimits } from "./limits.js";
import { operationError } from "./operation-errors.js";
import type { AgentWorkspace } from "./workspace.js";
import * as graphJobs from "./graph-jobs.js";
import * as linkJobs from "./links-jobs.js";
import { planDrift } from "../architecture/plan-drift.js";
import {
  changePlanVersion,
  planItemDetail,
  planVersionStatus,
  type PlanVersionChange,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";

const actions = [
  "status",
  "item",
  "drift",
  "start",
  "plan",
  "drop",
  "carry",
  "replan",
  "finish",
] as const;
const id = z.string().min(1).max(120);
/** Actions whose answer depends on built-ness, so they sync the graph first. */
const syncing = new Set(["status", "item", "drift", "finish"]);

interface GraphUpdate {
  state: "updated" | "running" | "failed" | "busy";
  jobId?: string;
}
/** Syncs stale files with the existing graph job (an incremental re-index of
 * changed files), waiting at most the inline bound. Never refuses the call. */
async function updateGraph(workspace: AgentWorkspace): Promise<GraphUpdate> {
  const running = graphJobs.activeId(workspace.graph);
  if (running) return { state: "busy", jobId: running };
  if (linkJobs.activeId(workspace.links)) return { state: "busy" };
  const job = graphJobs.start(workspace.graph, {
    command: "file",
    args: ["pymtheg-code-links-sync-probe"],
    noSync: false,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    job.done,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, agentLimits.linkInlineWaitMs);
    }),
  ]);
  clearTimeout(timer);
  if (!job.exited) return { state: "running", jobId: job.id };
  return { state: job.state === "complete" ? "updated" : "failed" };
}

function output(value: Record<string, unknown>, isError = false) {
  const body = { viewSchema: "pymtheg.agent/v1", ...value };
  const result: CallToolResult = {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
  return result;
}

/** A status page an agent can act on: what is left first, bounded items. */
function statusView(
  status: PlanVersionStatus,
  offset: number,
  limit: number,
  update: GraphUpdate | null,
  checkpoint?: string,
) {
  const v = status.version;
  const left = v
    ? v.items.filter((i) => i.state === "planned" || i.state === "unverified")
    : [];
  const items = v?.items.slice(offset, offset + limit) ?? [];
  const next =
    offset + items.length < (v?.items.length ?? 0)
      ? offset + items.length
      : null;
  const stale = status.graph?.staleFiles ?? [];
  return {
    ...(checkpoint ? { checkpoint } : {}),
    ...(update ? { graphUpdate: update } : {}),
    revision: status.revision,
    versions: status.versions,
    version: v
      ? {
          id: v.id,
          title: v.title,
          note: v.note,
          status: v.status,
          progress: v.progress,
          groups: v.groups,
          toBuild: left.map((i) => i.item),
          items,
          offset,
          nextOffset: next,
        }
      : null,
    graph: status.graph
      ? {
          complete: status.graph.complete,
          staleFiles: stale.slice(0, 20),
          failedFiles: status.graph.failedFiles.length,
        }
      : null,
    next: !v
      ? "No version yet: start one with its items (new records need a title; add a note and connections)."
      : stale.length
        ? update?.jobId
          ? `Files changed since the graph was synced and graph job ${update.jobId} is still running; built-ness may be out of date. Wait with graph_result, then read status again.`
          : "Files changed since the graph was synced and the update did not complete; built-ness may be out of date. Read status again; if it stays stale, see graph.failedFiles and code_graph."
        : v.status === "finished"
          ? "This version is finished; read status without version for the open one."
          : !v.items.length
            ? "Nothing is planned in this version yet: plan items into it (new records need a title; add a note and connections)."
            : left.length
              ? "Build the items in toBuild and link each to its code with requirement_links add; mark items you will not build dropped or carried. Finish when toBuild is empty."
              : "Every item is built, dropped or carried: finish this version to start the next.",
  };
}

export function registerPlanVersionTools(
  server: McpServer,
  workspace: AgentWorkspace,
) {
  server.registerTool(
    "plan_versions",
    {
      description:
        "Plan versions: a named set of planned records (requirements, components, …) on top of what is built. status (default) shows the open version (or version), progress per group and toBuild. item shows one record's note, planned connections, code links and version history. drift compares planned connections between records with the code: unplanned (code connects records the plan does not), missing (planned, both built, no code link) and unconfirmed (an unresolved call or failed file could be the link). start opens a version (id, title, note, and optionally items); plan adds items to the open version, each {item, group?, title?, note?, kind?, connections?: [{kind, to}]}: a new record needs a title and is created, a note replaces the record's note, and connections (depends-on, satisfies, tests, implements, supports) are planned links to other records, compared with the code by drift; drop, carry or replan mark one item (reason optional); finish closes the open version (refused while toBuild is not empty) and opens next. Built is read from code links, never claimed: link each item's code with requirement_links add. status, item, drift and finish first sync changed files into the graph (waiting up to 5s); graphUpdate says whether that finished, and graph.staleFiles lists files still out of date.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      inputSchema: z
        .object({
          action: z.enum(actions).default("status"),
          version: z
            .string()
            .min(1)
            .max(60)
            .optional()
            .describe("status: which version; default the open one"),
          item: id.optional().describe("item, drop, carry, replan"),
          items: z
            .array(
              z
                .object({
                  item: id,
                  group: z.string().max(120).optional(),
                  title: z
                    .string()
                    .max(240)
                    .optional()
                    .describe("required to create a new record"),
                  note: z
                    .string()
                    .max(10000)
                    .optional()
                    .describe(
                      "what the item is for; replaces the record's note",
                    ),
                  kind: z
                    .enum([
                      "requirement",
                      "component",
                      "decision",
                      "risk",
                      "milestone",
                      "test",
                    ])
                    .optional()
                    .describe("a new record's kind; default requirement"),
                  connections: z
                    .array(
                      z
                        .object({
                          kind: z.enum([
                            "depends-on",
                            "satisfies",
                            "tests",
                            "implements",
                            "supports",
                          ]),
                          to: id,
                        })
                        .strict(),
                    )
                    .max(50)
                    .optional()
                    .describe("planned connections from this record, added"),
                })
                .strict(),
            )
            .min(1)
            .max(200)
            .optional()
            .describe("plan, or start to plan the new version's items"),
          reason: z.string().max(4000).optional(),
          id: z.string().min(1).max(60).optional().describe("start"),
          title: z.string().max(240).optional(),
          note: z.string().max(10000).optional(),
          next: z
            .object({
              id: z.string().min(1).max(60),
              title: z.string().max(240).optional(),
              note: z.string().max(10000).optional(),
            })
            .optional()
            .describe("finish: the version to start"),
          offset: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(100).default(50),
        })
        .strict(),
    },
    async (a, ctx) => {
      try {
        const update = syncing.has(a.action)
          ? await updateGraph(workspace)
          : null;
        const options = {
          root: workspace.root,
          noSync: true,
          signal: ctx.mcpReq.signal,
        };
        const need = (value: unknown, name: string) => {
          if (value === undefined)
            throw Object.assign(Error(`${a.action} requires ${name}`), {
              code: "invalid-input",
            });
          return value;
        };
        let body: Record<string, unknown>;
        if (a.action === "status")
          body = statusView(
            await planVersionStatus({
              ...options,
              ...(a.version ? { version: a.version } : {}),
            }),
            a.offset,
            a.limit,
            update,
          );
        else if (a.action === "drift")
          body = { graphUpdate: update, ...(await planDrift(options)) };
        else if (a.action === "item")
          body = {
            graphUpdate: update,
            ...(await planItemDetail({
              ...options,
              item: need(a.item, "item") as string,
            })),
          };
        else {
          let change: PlanVersionChange;
          if (a.action === "start")
            change = {
              action: "start",
              id: need(a.id, "id") as string,
              ...(a.title !== undefined ? { title: a.title } : {}),
              ...(a.note !== undefined ? { note: a.note } : {}),
              ...(a.items ? { items: a.items } : {}),
            };
          else if (a.action === "plan")
            change = {
              action: "plan",
              items: need(a.items, "items") as NonNullable<typeof a.items>,
            };
          else if (a.action === "finish")
            change = {
              action: "finish",
              next: need(a.next, "next") as { id: string },
            };
          else
            change = {
              action: a.action,
              item: need(a.item, "item") as string,
              ...(a.reason ? { reason: a.reason } : {}),
            };
          const result = await changePlanVersion({ ...options, ...change });
          body = statusView(
            result,
            a.offset,
            a.limit,
            update,
            result.checkpoint,
          );
        }
        const result = output(body);
        if (
          Buffer.byteLength(JSON.stringify(result)) >
          agentLimits.linkResponseBytes
        )
          throw Error(
            "Plan version response exceeds 64 KiB; request fewer items with limit. A change may have committed; read status before retrying.",
          );
        return result;
      } catch (error) {
        const e = error as { items?: unknown };
        return output(
          {
            error: operationError(error, "invalid-input"),
            ...(Array.isArray(e.items) && e.items.length
              ? { items: e.items }
              : {}),
          },
          true,
        );
      }
    },
  );
}
