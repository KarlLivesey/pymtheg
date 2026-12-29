// SPDX-License-Identifier: MIT
// Studio's code graph reads over HTTP: the stored graph one level at a time.
import {
  FILE_PAGE_SIZE,
  FOLDER_PAGE_SIZE,
  MOST_USES_LISTED,
  USES_LISTED,
} from "../shared/graph-pages.js";
import { isProblemScope } from "../shared/graph-problems.js";
import type { FolderOrder } from "../shared/code-folder.js";
import { folderPage, folderRecords } from "./service-code-folder.js";
import type { AutoSyncStatus } from "../graph/auto-sync.js";
import {
  planItemDetail,
  planVersionsPage,
  recordsLinkedAt,
} from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { planDrift } from "../architecture/plan-drift.js";
import { driftTitles } from "../architecture/drift-titles.js";
import { driftHints } from "../architecture/plan-drift-hints.js";
import {
  graphVersionChoices,
  graphVersionsPerPage,
  planLevel,
  type PlanLevelRequest,
} from "./code-graph-plan.js";
import { pageArgument } from "../architecture/plan-version-status.js";
import { StudioError } from "./service.js";
import { abortOnClose, body, object, type StudioRoute } from "./server-http.js";
import { planVersionStudioError } from "./server-plan-versions.js";
import {
  applyDriftChange,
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
/** How many of each drift list, and of an item's connections, are sent. */
const DRIFT_LISTED = 8,
  CONNECTIONS_LISTED = 20,
  LINKED_LISTED = 20;

/** An item's detail with its first connections and how many it has. */
function listedConnections<T extends { connections: unknown[] }>(detail: T) {
  return {
    ...detail,
    connections: detail.connections.slice(0, CONNECTIONS_LISTED),
    connectionsTotal: detail.connections.length,
  };
}

function parameter(url: URL, name: string): string {
  const value = url.searchParams.get(name) ?? "";
  if (value.length > LIMIT) throw new StudioError(400, `${name} is too long`);
  return value;
}

function pageNumber(url: URL, size: number) {
  const page = Number(url.searchParams.get("page") ?? 1);
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger((page - 1) * size)
  )
    throw new StudioError(400, "Choose a whole page number starting at 1");
  return page;
}

function wholeNumber(
  url: URL,
  name: string,
  least: number,
  most: number,
  usual = least,
) {
  const value = Number(url.searchParams.get(name) ?? usual);
  if (!Number.isInteger(value) || value < least || value > most)
    throw new StudioError(
      400,
      `Choose a whole number of ${name} from ${least} to ${most}`,
    );
  return value;
}

function folderOrder(order: string): FolderOrder {
  if (order === "name") return order;
  if (order && order !== "size")
    throw new StudioError(400, "Choose the order size or name");
  return "size";
}

function request(url: URL): CodeGraphRequest | null {
  switch (url.pathname) {
    case "/api/code-graph/status":
      return {
        op: "status",
        existsOnly: url.searchParams.get("only") === "exists",
      };
    case "/api/code-graph/folder":
    case "/api/code-graph/folder-links": {
      const anchor = parameter(url, "anchor");
      if (anchor && url.searchParams.has("page"))
        throw new StudioError(400, "Choose either a page or a folder entry");
      const offset = (pageNumber(url, FOLDER_PAGE_SIZE) - 1) * FOLDER_PAGE_SIZE;
      return {
        op: url.pathname.endsWith("-links") ? "folder-links" : "folder",
        dir: parameter(url, "dir"),
        offset,
        anchor,
        enter: url.searchParams.get("enter") === "1",
      };
    }
    case "/api/code-graph/file": {
      const anchor = parameter(url, "anchor");
      if (anchor && url.searchParams.has("page"))
        throw new StudioError(400, "Choose either a page or a declaration");
      return {
        op: "file",
        path: parameter(url, "path"),
        page: pageNumber(url, FILE_PAGE_SIZE),
        anchor,
      };
    }
    case "/api/code-graph/file-ties":
      return { op: "file-ties", path: parameter(url, "path") };
    case "/api/code-graph/not-read":
      return { op: "not-read", under: parameter(url, "dir") };
    case "/api/code-graph/folder-ties":
      return { op: "folder-ties", path: parameter(url, "dir") };
    case "/api/code-graph/source":
      return { op: "source", id: parameter(url, "id") };
    case "/api/code-graph/uses":
      return {
        op: "uses",
        id: parameter(url, "id"),
        direction: parameter(url, "direction") === "in" ? "in" : "out",
        under: parameter(url, "under"),
        limit: wholeNumber(url, "limit", 1, MOST_USES_LISTED, USES_LISTED),
        ...(url.searchParams.has("tests")
          ? { tests: wholeNumber(url, "tests", 0, MOST_USES_LISTED) }
          : {}),
      };
    case "/api/code-graph/lines":
      return {
        op: "lines",
        path: parameter(url, "path"),
        line: wholeNumber(url, "line", 1, Number.MAX_SAFE_INTEGER),
      };
    case "/api/code-graph/may-use":
      return {
        op: "may-use",
        id: parameter(url, "id"),
        under: parameter(url, "under"),
        named: url.searchParams.get("named") === "1",
      };
    case "/api/code-graph/focus":
      return {
        op: "focus",
        id: parameter(url, "id"),
        direction: parameter(url, "direction") === "in" ? "in" : "out",
        depth: Number(parameter(url, "depth")) || 1,
      };
    case "/api/code-graph/path": {
      const depth = Number(url.searchParams.get("depth") ?? 6);
      if (!Number.isInteger(depth) || depth < 1 || depth > 10)
        throw new StudioError(
          400,
          "Choose a whole number of calls from 1 to 10",
        );
      return {
        op: "path",
        from: parameter(url, "from"),
        to: parameter(url, "to"),
        depth,
      };
    }
    case "/api/code-graph/search": {
      const scope = parameter(url, "scope") || "all";
      const inFolder = scope === "this-folder" || scope === "folder-files";
      if (
        scope !== "all" &&
        scope !== "this-file" &&
        !inFolder &&
        scope !== "declarations" &&
        scope !== "files" &&
        !isProblemScope(scope) &&
        scope !== "names" &&
        scope !== "selector" &&
        scope !== "suggestions" &&
        scope !== "notes"
      )
        throw new StudioError(400, "Unknown code graph search scope");
      const path = parameter(url, "path");
      if (scope === "this-file" && !path)
        throw new StudioError(400, "Choose a file to search");
      if (inFolder && !path)
        throw new StudioError(400, "Choose a folder to search");
      if (
        path &&
        scope !== "this-file" &&
        !inFolder &&
        scope !== "names" &&
        scope !== "notes"
      )
        throw new StudioError(
          400,
          "Choose Names or Notes to filter by file path",
        );
      return { op: "search", text: parameter(url, "text"), scope, path };
    }
    case "/api/code-graph/drawn-in":
      return { op: "drawn-in", id: parameter(url, "id") };
    case "/api/code-graph/detail": {
      const id = url.searchParams.get("id");
      return {
        op: "detail",
        includeSource: url.searchParams.get("source") === "1",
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

export function codeGraphRoutes(
  jobs: CodeGraphJobs,
  /** Auto-sync as it stands, for the status answer. */
  autoSync: () => Promise<AutoSyncStatus> = () =>
    Promise.resolve({ mode: "off", pending: false }),
) {
  return async ({
    req,
    res,
    url,
    service,
    send,
  }: StudioRoute): Promise<boolean> => {
    if (!url.pathname.startsWith("/api/code-graph/")) return false;
    // Planning from the graph: ordinary planning records and plan versions.
    // A refused plan change (another writer saved first) is a conflict.
    if (req.method === "POST" && url.pathname === "/api/code-graph/plan-here")
      return send(
        await planHere(
          service,
          planHereInput(await body(req)),
          abortOnClose(res).signal,
        ).catch((error: unknown) => {
          throw planVersionStudioError(error);
        }),
      );
    if (req.method === "POST" && url.pathname === "/api/code-graph/plan-edit")
      return send(
        await editPlanned(
          service,
          planEditInput(await body(req)),
          abortOnClose(res).signal,
        ).catch((error: unknown) => {
          throw planVersionStudioError(error);
        }),
      );
    // The plan change drift offered, as the user confirmed it.
    if (req.method === "POST" && url.pathname === "/api/code-graph/drift-fix")
      return send(
        await applyDriftChange(
          service,
          await body(req),
          abortOnClose(res).signal,
        ).catch((error: unknown) => {
          throw planVersionStudioError(error);
        }),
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
    if (url.pathname === "/api/code-graph/versions") {
      try {
        const offset = pageArgument(
          Number(parameter(url, "offset")),
          0,
          Number.MAX_SAFE_INTEGER,
        );
        const page = await planVersionsPage(
          { root: jobs.root },
          offset,
          graphVersionsPerPage,
        );
        return send(graphVersionChoices(page));
      } catch (error) {
        throw planVersionStudioError(error);
      }
    }
    if (url.pathname === "/api/code-graph/planned-for")
      return send(
        await plannedFor(
          jobs.root,
          parameter(url, "path"),
          Number(parameter(url, "offset")),
          parameter(url, "id") || undefined,
        ),
      );
    if (url.pathname === "/api/code-graph/plan-item") {
      const version = parameter(url, "version");
      try {
        const detail = await planItemDetail({
          root: jobs.root,
          item: parameter(url, "item"),
          ...(version ? { version } : {}),
          storedGraph: true,
          offset: "newest",
          limit: 20,
        });
        return send(listedConnections(detail));
      } catch (error) {
        // Code links span versions. A linked record can be newer than this snapshot.
        if (
          version &&
          error instanceof PlanVersionError &&
          error.code === "item-not-found"
        )
          return send({ absentFromVersion: version });
        throw planVersionStudioError(error);
      }
    }
    if (url.pathname === "/api/code-graph/folder-records")
      return send(
        await folderRecords(
          service,
          {
            path: parameter(url, "path"),
            offset: wholeNumber(url, "offset", 0, Number.MAX_SAFE_INTEGER),
          },
          abortOnClose(res).signal,
        ),
      );
    if (url.pathname === "/api/code-graph/folder-page")
      return send(
        await folderPage(
          jobs,
          service,
          {
            under: parameter(url, "dir"),
            offset: wholeNumber(url, "offset", 0, Number.MAX_SAFE_INTEGER),
            order: folderOrder(parameter(url, "order")),
          },
          abortOnClose(res).signal,
        ),
      );
    const read = request(url);
    if (!read) return false;
    try {
      if (res.destroyed) return true;
      const { signal } = abortOnClose(res);
      const answer = await readCodeGraph(jobs, read, signal);
      if (signal.aborted) return true;
      if (object(answer)) {
        if (read.op === "status") {
          if (read.existsOnly) return send(answer);
          return send({ ...answer, autoSync: await autoSync() });
        }
        // Only status can use a missing index as a successful result.
        if (answer.indexExists === false)
          throw new StudioError(
            409,
            "No code index is available. Run pymtheg graph index in the project folder, then retry.",
          );
      }
      return send(answer);
    } catch (error) {
      if (error instanceof StudioError) throw error;
      throw new StudioError(
        500,
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}

/** The records linked to a file's code, or to one declaration in it, in
 * any version: none without a plan. */
async function plannedFor(
  root: string,
  path: string,
  offset: number,
  symbol?: string,
) {
  try {
    return await recordsLinkedAt({
      root,
      path,
      ...(symbol === undefined ? {} : { symbol }),
      storedGraph: true,
      offset,
      limit: LINKED_LISTED,
    });
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return { total: 0, items: [], titles: {} };
    throw planVersionStudioError(error);
  }
}

async function drift(root: string) {
  let found;
  try {
    found = await planDrift({ root, storedGraph: true });
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      found = {
        compared: 0,
        unplanned: [],
        missing: [],
        unconfirmed: [],
        unplannedTotal: 0,
        missingTotal: 0,
        unconfirmedTotal: 0,
      };
    else throw error;
  }
  // The panel lists the first few of each; the totals say how many there
  // are. Each listed item says what to do next, and the change offered
  // covers every item read (`plan-drift-hints.ts`).
  const titles = await driftTitles(root, [
    ...found.unplanned,
    ...found.missing,
    ...found.unconfirmed,
  ]);
  const hinted =
    "revision" in found
      ? driftHints(found, titles)
      : { ...found, change: [], partial: false };
  return {
    compared: found.compared,
    unplanned: hinted.unplanned.slice(0, DRIFT_LISTED),
    missing: hinted.missing.slice(0, DRIFT_LISTED),
    unconfirmed: hinted.unconfirmed.slice(0, DRIFT_LISTED),
    titles,
    ...("revision" in found && hinted.change.length
      ? {
          change: {
            revision: found.revision,
            items: hinted.change,
            partial: hinted.partial,
          },
        }
      : {}),
    totals: {
      // One read lists a part of them.
      unplanned: found.unplannedTotal,
      missing: found.missingTotal,
      unconfirmed: found.unconfirmedTotal,
    },
  };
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
      return {
        type: "folder",
        dir: text(v.dir),
        nodes: nodes(v.nodes),
        ...(v.from === undefined ? {} : { from: text(v.from) }),
      };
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
