// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a long-lived process (the MCP server, Studio): the service
 * (graph/auto-sync.ts) with a graph worker of its own for its syncs, so a
 * sync never holds up the process's queries.
 */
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
      await job.done;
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
