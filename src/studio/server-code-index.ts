// SPDX-License-Identifier: MIT
// Re-index the code from Studio: the index job MCP's `code_graph index` runs,
// in Studio's own graph-jobs instance, one at a time, with its progress. It is
// the fallback when auto-sync is off or cannot watch: every answer says which
// (`autoSync`), and Studio offers the button only then.
// An overlapping auto-sync is safe: the later run wins and the other writes
// nothing (C-62), and the next sync after this index finds nothing changed.
import * as graphJobs from "../mcp/graph-jobs.js";
import type { GraphJobs, GraphJob } from "../mcp/graph-jobs.js";
import { textPage } from "../shared/text-pages.js";
import { StudioError } from "./service.js";
import { body, object, type StudioRoute } from "./server-http.js";
import type { AutoSyncStatus } from "../graph/auto-sync.js";

export interface CodeIndex {
  jobs: GraphJobs | null;
  last: GraphJob | null;
  root: string;
  /** Studio has closed: nothing is begun any more that nobody would end. */
  closed: boolean;
}
export const codeIndex = (root: string): CodeIndex => ({
  jobs: null,
  last: null,
  root,
  closed: false,
});

/** Use the same job as the path, even if a newer index has replaced the file. */
function failureReason(job: GraphJob, ref: unknown) {
  if (typeof ref !== "string") return;
  const detail = job.view?.details.get(ref);
  if (!detail) return;
  const { reason } = JSON.parse(detail) as { reason?: unknown };
  if (typeof reason !== "string" || !reason) return;
  const { text, nextOffset } = textPage(reason, 0, 400);
  return nextOffset === null ? text : text + "…";
}

/** What Studio shows of an index run: its state, phase and counts. */
function view(job: GraphJob | null) {
  if (!job) return { state: "none" as const };
  const summary = job.view?.summary;
  // Includes context and capture failures outside the source file counts.
  const failure = job.view?.tables.failed_files?.[0];
  // Use the bounded example from this job. The warning detail also contains
  // every partial path, which can be large and need not be parsed here.
  const partial = job.view?.tables.warnings?.find(
    (warning) => warning.code === "partial-files",
  )?.example;
  // What a complete run still has to say: why a build script failed.
  const failedScripts = (job.view?.tables.warnings ?? []).flatMap((warning) =>
    warning.code === "rust-build-script-failed"
      ? [String(warning.message)]
      : [],
  );
  // And what has no answers from Rust's toolchain, or waits for them.
  const { rust } = (summary?.toolchain ?? {}) as {
    rust?: { gapNote?: string; secondRunNote?: string; nestedNote?: string };
  };
  const notices = [
    ...failedScripts,
    ...(rust?.gapNote ? [rust.gapNote] : []),
    ...(rust?.secondRunNote ? [rust.secondRunNote] : []),
    ...(rust?.nestedNote ? [rust.nestedNote] : []),
  ];
  const counts = summary?.counts as Record<string, number> | undefined;
  const sync = summary?.sync as
    | { complete?: boolean; revision?: number }
    | undefined;
  return {
    id: job.id,
    state: job.exited ? job.state : ("running" as const),
    progress: job.progress,
    // A result has its own warnings.
    ...(job.notices.length && job.state !== "complete"
      ? { notices: job.notices }
      : notices.length
        ? { notices }
        : {}),
    ...(job.exited &&
    job.state === "complete" &&
    sync?.complete &&
    typeof sync.revision === "number"
      ? { completedRevision: sync.revision }
      : {}),
    ...(counts ? { counts } : {}),
    // A finished job can still report an incomplete index without file failures.
    ...(summary?.status === "incomplete"
      ? {
          incomplete: true,
          staleFileCount: summary.staleFileCount,
          firstStaleFile: job.view?.tables.stale_files?.[0],
        }
      : {}),
    ...(typeof failure?.path === "string"
      ? {
          failedFileCount: summary?.failedFileCount,
          firstFailedPath: failure.path,
          firstFailedReason: failureReason(job, failure.detailRef),
        }
      : partial
        ? { firstPartial: partial }
        : {}),
    ...(job.error
      ? {
          error: typeof job.error === "string" ? job.error : job.error.message,
        }
      : {}),
  };
}

export function codeIndexRoutes(
  index: CodeIndex,
  autoSync: () => Promise<AutoSyncStatus> = () =>
    Promise.resolve({ mode: "off", pending: false }),
  /** Holds auto-sync while the index runs (holdGraphSync). */
  hold: () => Promise<() => Promise<void>> = () =>
    Promise.resolve(() => Promise.resolve()),
) {
  const handle = async ({ req, url, send }: StudioRoute): Promise<boolean> => {
    if (url.pathname === "/api/code-index/cancel") {
      if (req.method !== "POST") throw new StudioError(405, "Use POST");
      const data = await body(req);
      if (!object(data) || typeof data.id !== "string" || !data.id)
        throw new StudioError(400, "Expected a code index job ID.");
      const job = index.last;
      if (!index.jobs || job?.id !== data.id)
        throw new StudioError(409, "The current code index job has changed.");
      // A second request can arrive while the worker is still stopping.
      if (job.state === "cancelled") await job.done;
      else if (!job.exited) await graphJobs.cancel(index.jobs, job.id);
      return send(view(job));
    }
    if (url.pathname !== "/api/code-index") return false;
    if (req.method === "GET")
      return send({ ...view(index.last), autoSync: await autoSync() });
    if (req.method !== "POST") throw new StudioError(405, "Use GET or POST");
    if (index.closed) throw new StudioError(503, "Studio is closing");
    index.jobs ??= graphJobs.createGraphJobs(index.root);
    // One run at a time: a second click shows the run already going.
    if (!graphJobs.activeId(index.jobs)) {
      const release = await hold();
      if (index.closed || graphJobs.activeId(index.jobs)) await release();
      else {
        index.last = graphJobs.start(index.jobs, { command: "index" });
        void index.last.done.finally(release);
      }
    }
    return send(view(index.last));
  };
  return (route: StudioRoute): Promise<boolean> => handle(route);
}

export async function closeCodeIndex(index: CodeIndex) {
  index.closed = true;
  if (index.jobs) await graphJobs.close(index.jobs);
}
