// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a long-lived process (the MCP server, Studio): the service
 * (graph/auto-sync.ts) with a graph worker of its own for its syncs, so a
 * sync never holds up the process's queries.
 */
import { appendFileSync } from "node:fs";
import {
  autoSyncDisabled,
  startAutoSync,
  stopAutoSync,
  type AutoSync,
} from "../graph/auto-sync.js";
import { projectSourceFilter } from "../graph/commands-settings.js";
import { discoverLanguages } from "../graph/registry.js";
import { findProjectRoot, storagePath } from "../storage/local.js";
import * as graphJobs from "./graph-jobs.js";

export interface ProjectSync {
  readonly autoSync: AutoSync;
  readonly jobs: graphJobs.GraphJobs;
}

/** Starts auto-sync at a project root; none elsewhere or when opted out. */
export async function startProjectSync(
  root: string,
): Promise<ProjectSync | undefined> {
  if (autoSyncDisabled() || findProjectRoot(root) !== root) return undefined;
  const registry = await discoverLanguages();
  const jobs = graphJobs.createGraphJobs(root);
  const autoSync = startAutoSync(root, {
    registry,
    loadFilter: () => projectSourceFilter(root),
    leasePath: storagePath(root, "graphSync"),
    runSync: async (snapshot, counter) => {
      const job = graphJobs.start(
        jobs,
        { command: "sync" },
        { snapshot, counter },
      );
      const started = performance.now();
      await job.done;
      trace(job, performance.now() - started);
      if (job.state !== "complete")
        throw Error(
          typeof job.error === "string"
            ? job.error
            : (job.error?.message ?? `Auto-sync ended ${job.state}`),
        );
    },
  });
  return { autoSync, jobs };
}

export async function stopProjectSync(sync: ProjectSync): Promise<void> {
  stopAutoSync(sync.autoSync);
  await graphJobs.close(sync.jobs);
}

/**
 * Each sync's time, memory and slowest stages, appended to the file named
 * by PYMTHEG_AUTO_SYNC_TRACE (an observation for measurements, off by default).
 */
function trace(job: graphJobs.GraphJob, ms: number): void {
  const path = process.env.PYMTHEG_AUTO_SYNC_TRACE;
  if (!path) return;
  const stages = Object.entries(
    (job.work?.stages ?? {}) as Record<string, { wallMs?: number }>,
  )
    .map(([name, stage]) => [name, Math.round(stage.wallMs ?? 0)] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  try {
    appendFileSync(
      path,
      JSON.stringify({
        ms: Math.round(ms),
        state: job.state,
        workerEnded: job.workerEnded ?? false,
        memory: job.memory,
        stages,
      }) + "\n",
    );
  } catch {
    // An observation only.
  }
}
