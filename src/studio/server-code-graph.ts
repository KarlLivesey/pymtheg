// SPDX-License-Identifier: MIT
// Studio's code graph reads over HTTP: the stored graph one level at a time.
import { StudioError } from "./service.js";
import type { StudioRoute } from "./server-http.js";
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
  return async ({ req, url, send }: StudioRoute): Promise<boolean> => {
    if (req.method !== "GET" || !url.pathname.startsWith("/api/code-graph/"))
      return false;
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
