// SPDX-License-Identifier: MIT
/** MCP `plan_versions`: the plan → build → next version loop for an agent.
 *
 * Reads use the current code graph without syncing it (a bounded read; no
 * language module runs on this thread). Built-ness therefore reflects the
 * graph as last synced: `graph.staleFiles` names files edited since, and any
 * `requirement_links` add/check or `code_graph` index brings it up to date. */
import { z } from "zod";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { agentLimits } from "./limits.js";
import { operationError } from "./operation-errors.js";
import type { AgentWorkspace } from "./workspace.js";
import * as graphJobs from "./graph-jobs.js";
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
      ? "No version yet: start one, then plan items into it."
      : stale.length
        ? "Files changed since the graph was synced; built-ness may be out of date. Sync with code_graph index or requirement_links check, then read status again."
        : v.status === "finished"
          ? "This version is finished; read status without version for the open one."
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
        "Plan versions: a named set of planned records (requirements, components, …) on top of what is built. status (default) shows the open version (or version), progress per group and toBuild. item shows one record's note, planned connections, code links and version history. drift compares planned connections between records with the code: unplanned (code connects records the plan does not), missing (planned, both built, no code link) and unconfirmed (an unresolved call or failed file could be the link). start opens a version (id, title, note); plan adds records (items, each with an optional group); drop, carry or replan mark one item (reason optional); finish closes the open version (refused while toBuild is not empty) and opens next. Built is read from code links, never claimed: link each item's code with requirement_links add. Create records with requirement_links requirement. Reads use the graph as last synced (see graph.staleFiles).",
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
              z.object({ item: id, group: z.string().max(120).optional() }),
            )
            .min(1)
            .max(200)
            .optional()
            .describe("plan"),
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
        if (graphJobs.activeId(workspace.graph))
          throw Object.assign(
            Error(
              "A graph job is running; await graph_result before reading plan versions.",
            ),
            { code: "busy" },
          );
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
          );
        else if (a.action === "drift") body = { ...(await planDrift(options)) };
        else if (a.action === "item")
          body = {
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
            };
          else if (a.action === "plan")
            change = {
              action: "plan",
              items: need(a.items, "items") as { item: string }[],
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
          body = statusView(result, a.offset, a.limit, result.checkpoint);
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
