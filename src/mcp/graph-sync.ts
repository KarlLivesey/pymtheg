// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a long-lived process (the MCP server, Studio). The shared
 * daemon (graph-daemon.ts) runs it for every process on the project; a
 * process that cannot use one runs it itself (`startProjectSync`): the
 * service (graph/auto-sync.ts) with a graph worker of its own for its
 * syncs, so a sync never holds up the process's queries.
 */
import { appendFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { agentLimits } from "./limits.js";
import { freemem, totalmem } from "node:os";
import {
  autoSyncDisabled,
  autoSyncStatus,
  holdAutoSync,
  startAutoSync,
  stopAutoSync,
  watchedSource,
  type AutoSync,
  type AutoSyncStatus,
} from "../graph/auto-sync.js";
import {
  registerSource,
  unregisterSource,
  type InventorySource,
} from "../graph/live-inventory.js";
import {
  closeDaemonClient,
  connectDaemon,
  daemonSource,
  daemonStatus,
  rootIdentity,
  type DaemonClient,
} from "./graph-daemon-client.js";
import type { WorkerInventory } from "./graph-worker.js";
import { projectSourceFilter } from "../graph/commands-settings.js";
import { discoverLanguages } from "../graph/registry.js";
import { findProjectRoot, storagePath } from "../storage/local.js";
import * as graphJobs from "./graph-jobs.js";

export interface ProjectSync {
  readonly autoSync: AutoSync;
  readonly jobs: graphJobs.GraphJobs;
}

/** A process's auto-sync: through the shared daemon, or its own. */
export type GraphSync =
  | {
      kind: "daemon";
      root: string;
      client: DaemonClient;
      source: InventorySource;
    }
  | { kind: "local"; root: string; project: ProjectSync };

/** Starts auto-sync at a project root; none elsewhere or when opted out. */
export async function startGraphSync(
  root: string,
): Promise<GraphSync | undefined> {
  if (autoSyncDisabled() || findProjectRoot(root) !== root) return undefined;
  if (process.env.PYMTHEG_GRAPH_DAEMON !== "0") {
    const client = await connectDaemon(root);
    if (client) {
      const source = daemonSource(client);
      registerSource(root, source);
      return { kind: "daemon", root, client, source };
    }
  }
  const project = await startProjectSync(root);
  return project && { kind: "local", root, project };
}

export async function stopGraphSync(sync: GraphSync): Promise<void> {
  if (sync.kind === "local") return stopProjectSync(sync.project);
  unregisterSource(sync.root, sync.source);
  await closeDaemonClient(sync.client);
}

export async function graphSyncStatus(
  sync: GraphSync | undefined,
): Promise<AutoSyncStatus> {
  if (!sync) return { mode: "off", pending: false };
  if (sync.kind === "local") {
    // As the daemon answers: file events already waiting are noticed first.
    await new Promise(setImmediate);
    return autoSyncStatus(sync.project.autoSync);
  }
  try {
    return await daemonStatus(sync.client);
  } catch {
    return {
      mode: "on-demand",
      pending: false,
      reason: "the shared graph daemon is not reachable",
    };
  }
}

/**
 * Holds this process's own auto-sync (one that runs here, not in the shared
 * daemon) while an explicit index runs in this process's graph jobs, so the
 * two never take the store from each other (C-62). The shared daemon is held
 * by the command itself while it writes (GraphExecutionOptions.holdSync).
 * Resolves once no sync is writing, with the release.
 */
export async function holdGraphSync(
  sync: GraphSync | undefined,
): Promise<() => Promise<void>> {
  if (sync?.kind !== "local") return () => Promise.resolve();
  const release = await holdAutoSync(sync.project.autoSync);
  return () => Promise.resolve(release());
}

/**
 * Waits while auto-sync has changes it has noticed and not yet synced, at
 * most `agentLimits.autoSyncWaitMs` (a backstop: a read after it reports
 * the files still stale). Returns the status it ended with.
 */
export async function autoSyncSettled(
  sync: GraphSync | undefined,
  status: AutoSyncStatus,
  signal: AbortSignal,
): Promise<AutoSyncStatus> {
  const until = Date.now() + agentLimits.autoSyncWaitMs;
  while (status.pending && Date.now() < until) {
    await pause(100, undefined, { signal });
    status = await graphSyncStatus(sync);
  }
  return status;
}

/**
 * The tree for a graph worker's request, while it is watched: the worker
 * reads it in place of walking. Undefined when it is not watched.
 */
export async function workerInventory(
  sync: GraphSync | undefined,
  signal: AbortSignal,
): Promise<WorkerInventory | undefined> {
  if (!sync) return undefined;
  if (sync.kind === "local") {
    const source = watchedSource(sync.project.autoSync);
    if (!source) return undefined;
    return {
      snapshot: await source.capture(signal),
      counter: sync.project.autoSync.inventory.counter,
    };
  }
  try {
    const snapshot = await sync.source.capture(signal);
    // The daemon's notices reach this process only with its next snapshot.
    const counter = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(counter, 0, snapshot.notices);
    return { snapshot, counter };
  } catch {
    return undefined;
  }
}

/** An auto-sync worker with no sync for this long ends, with its session. */
export const autoSyncIdleMs = 10 * 60_000;
/** The share of the machine's memory past which a sync worker ends after a sync. */
export const autoSyncMemoryShare = 0.25;

/** Runs auto-sync in this process (the daemon's, or a fallback). */
export async function startProjectSync(
  root: string,
  /** Called when the root was deleted and made again at its path. */
  replaced?: () => void,
): Promise<ProjectSync | undefined> {
  if (autoSyncDisabled() || findProjectRoot(root) !== root) return undefined;
  // A root deleted and made again at its path is another project: this
  // process (its working directory gone) syncs it no more.
  const identity = rootIdentity(root);
  const registry = await discoverLanguages();
  // The sync worker keeps its index session (a TypeScript program, Rust
  // setup) from one sync to the next while edits come, so the next answer
  // is quick. It ends, with its session, after `autoSyncIdleMs` without a
  // sync, or after a sync when the machine is short of memory or the
  // process holds more than `autoSyncMemoryShare` of it. The next sync
  // starts a new worker: the same results, only slower.
  const jobs = graphJobs.createGraphJobs(root, {
    idleMs: autoSyncIdleMs,
    retireAfter: (memory) =>
      freemem() < Math.max(1024 * 1024 * 1024, memory.liveBytes) ||
      process.memoryUsage().rss > totalmem() * autoSyncMemoryShare,
  });
  const autoSync = startAutoSync(root, {
    registry,
    loadFilter: () => projectSourceFilter(root),
    leasePath: storagePath(root, "graphSync"),
    knownPath: storagePath(root, "knownFiles"),
    // The Rust toolchain route indexes the whole tree in its own process
    // after a sync left it pending: the next sync follows it.
    busy: () => (jobs.upgrade.child ? jobs.upgrade.exited : undefined),
    runSync: async (snapshot, counter) => {
      if (rootIdentity(root) !== identity) {
        if (replaced) setImmediate(replaced);
        throw Error(
          "The project folder was deleted and made again at its path: this process no longer syncs it. Start a new session.",
        );
      }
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
        // Which path each module's analysis took (scoped, or full and why).
        paths: Object.fromEntries(
          Object.entries(job.work?.counts ?? {}).filter(([name]) =>
            /fullPass|scoped|handedOver|isomorphic|index\.reuse|changedContexts|previousFiles|incompatible/.test(
              name,
            ),
          ),
        ),
      }) + "\n",
    );
  } catch {
    // An observation only.
  }
}
