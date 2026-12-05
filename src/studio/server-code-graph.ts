// SPDX-License-Identifier: MIT
// Studio's code graph reads over HTTP: the stored graph one level at a time.
import { planItemDetail } from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { planDrift } from "../architecture/plan-drift.js";
import { planLevel, type PlanLevelRequest } from "./code-graph-plan.js";
import { StudioError } from "./service.js";
import { abortOnClose, body, type StudioRoute } from "./server-http.js";
import {
  editPlanned,
  planEditInput,
  planHere,
  planHereInput,
} from "./code-graph-planning.js";
import {
  readCodeGraph,
  type CodeGraphJobs,
  type CodeGraphRequest,
} from "./code-graph-jobs.js";

const LIMIT = 4096;

function parameter(url: URL, name: string): string {
  const value = url.searchParams.get(name) ?? "";
  if (value.length > LIMIT) throw new StudioError(400, `${name} is too long`);
  return value;
}

function request(url: URL): CodeGraphRequest | null {
  switch (url.pathname) {
    case "/api/code-graph/status":
      return { op: "status" };
    case "/api/code-graph/folder":
      return { op: "folder", dir: parameter(url, "dir") };
    case "/api/code-graph/folder-links":
      return { op: "folder-links", dir: parameter(url, "dir") };
    case "/api/code-graph/file":
      return { op: "file", path: parameter(url, "path") };
    case "/api/code-graph/source":
      return { op: "source", id: parameter(url, "id") };
    case "/api/code-graph/focus":
      return {
        op: "focus",
        id: parameter(url, "id"),
        direction: parameter(url, "direction") === "in" ? "in" : "out",
        depth: Number(parameter(url, "depth")) || 1,
      };
    case "/api/code-graph/path":
      return {
        op: "path",
        from: parameter(url, "from"),
        to: parameter(url, "to"),
      };
    case "/api/code-graph/search":
      return { op: "search", text: parameter(url, "text") };
    case "/api/code-graph/detail": {
      const id = url.searchParams.get("id");
      return {
        op: "detail",
        node:
          id === null
            ? { type: "file", path: parameter(url, "path") }
            : { type: "symbol", id: parameter(url, "id") },
      };
    }
    default:
      return null;
  }
}

export function codeGraphRoutes(jobs: CodeGraphJobs) {
  return async ({
    req,
    res,
    url,
    service,
    send,
  }: StudioRoute): Promise<boolean> => {
    if (!url.pathname.startsWith("/api/code-graph/")) return false;
    // Planning from the graph: ordinary planning records and plan versions.
    if (req.method === "POST" && url.pathname === "/api/code-graph/plan-here")
      return send(await planHere(service, planHereInput(await body(req))));
    if (req.method === "POST" && url.pathname === "/api/code-graph/plan-edit")
      return send(
        await editPlanned(
          service,
          planEditInput(await body(req)),
          abortOnClose(res).signal,
        ),
      );
    if (
      req.method === "POST" &&
      url.pathname === "/api/code-graph/plan-level"
    ) {
      const raw = (await body(req)) as { version?: unknown; level?: unknown };
      return send(
        await planLevel(
          jobs.root,
          typeof raw.version === "string" && raw.version
            ? raw.version
            : undefined,
          levelRequest(raw.level),
        ),
      );
    }
    if (req.method !== "GET") return false;
    if (url.pathname === "/api/code-graph/drift")
      return send(await drift(jobs.root));
    if (url.pathname === "/api/code-graph/plan-item")
      return send(
        await planItemDetail({
          root: jobs.root,
          item: parameter(url, "item"),
          noSync: true,
        }),
      );
    const read = request(url);
    if (!read) return false;
    try {
      return send(await readCodeGraph(jobs, read));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new StudioError(
        /project-relative/.test(message) ? 400 : 500,
        message,
      );
    }
  };
}

/**
 * The plan version the graph overlays: its items, their state now and the
 * code they link to. It never indexes (`noSync`); a project without
 * planning records has no version.
 */
/** Where plan and code disagree about connections; none without a plan. */
async function drift(root: string) {
  try {
    return await planDrift({ root, noSync: true });
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return { compared: 0, unplanned: [], missing: [], unconfirmed: [] };
    throw error;
  }
}

/** The level a plan overlay is asked for, checked (node lists bounded). */
function levelRequest(raw: unknown): PlanLevelRequest {
  const v = (raw ?? {}) as Record<string, unknown>;
  const text = (value: unknown, max = LIMIT) => {
    if (typeof value !== "string" || value.length > max)
      throw new StudioError(400, "Invalid plan level");
    return value;
  };
  const nodes = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 1000)
      throw new StudioError(400, "Invalid plan level");
    return value.map((node) => text(node));
  };
  switch (v.type) {
    case "folder":
      return { type: "folder", dir: text(v.dir), nodes: nodes(v.nodes) };
    case "file":
      return { type: "file", path: text(v.path) };
    case "plan":
      return { type: "plan", item: text(v.item, 120) };
    case "declarations":
      return { type: "declarations", nodes: nodes(v.nodes) };
    default:
      throw new StudioError(400, "Invalid plan level");
  }
}
