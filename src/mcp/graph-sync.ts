// SPDX-License-Identifier: MIT
/**
 * Auto-sync for a long-lived process (the MCP server, Studio). The shared
 * daemon (graph-daemon.ts) runs it for every process on the project; a
 * process that cannot use one runs it itself (`startProjectSync`): the
 * service (graph/auto-sync.ts) with a graph worker of its own for its
 * syncs, so a sync never holds up the process's queries.
 */
import type { GraphProgress } from "../graph/commands.js";
import { appendFileSync, rmSync } from "node:fs";
import { ownedFile, sweepOwnedFiles } from "./sync-owned-files.js";
import { setTimeout as pause } from "node:timers/promises";
import { agentLimits } from "./limits.js";
import {
  autoSyncDisabled,
  autoSyncStatus,
  holdAutoSync,
  noticedSoFar,
  rewatch,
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
  writeNotices,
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
import { namesMoved, watchedSourceFilter } from "../graph/commands-settings.js";
import { discoverLanguages } from "../graph/registry.js";
import { usableMemory } from "../graph/usable-memory.js";
import { findProjectRoot, storagePath } from "../storage/local.js";
import * as graphJobs from "./graph-jobs.js";
import {
  closeSecondRun,
  createRustSecondRun,
  yieldSecondRun,
  type RustSecondRun,
} from "./rust-second-run.js";
import { upgradeAfter } from "./rust-upgrade.js";
import {
  emptySnapshot,
  stopWaiting,
  waitForSource,
  waitingCaughtUp,
  type WaitingSync,
} from "./graph-sync-waiting.js";

export interface ProjectSync {
  readonly autoSync: AutoSync;
  readonly jobs: graphJobs.GraphJobs;
  /** The Rust run with every feature on. */
  readonly second: RustSecondRun;
}

/** A process's auto-sync: through the shared daemon, or its own; or, for a
 * project with nothing to index, waiting for something (graph-sync-waiting.ts). */
export type GraphSync =
  | {
      kind: "daemon";
      root: string;
      client: DaemonClient;
      source: InventorySource;
    }
  | { kind: "local"; root: string; project: ProjectSync }
  | { kind: "waiting"; root: string; waiting: WaitingSync<GraphSync> };

/** Starts auto-sync at a project root; none elsewhere or when opted out. A
 * daemon already running for the project is used; with none, a project with
 * nothing to index waits for something (`waitForSource`). */
export async function startGraphSync(
  root: string,
): Promise<GraphSync | undefined> {
  if (autoSyncDisabled() || findProjectRoot(root) !== root) return undefined;
  const daemon = process.env.PYMTHEG_GRAPH_DAEMON !== "0";
  const running = daemon && (await connectDaemon(root, { start: false }));
  if (running) return daemonSync(root, running);
  const waiting = await waitForSource(root, storagePath(root, "graph"), () =>
    syncNow(root, daemon),
  );
  if (waiting) return { kind: "waiting", root, waiting };
  return syncNow(root, daemon);
}
async function syncNow(
  root: string,
  daemon: boolean,
): Promise<GraphSync | undefined> {
  const client = daemon ? await connectDaemon(root) : undefined;
  if (client) return daemonSync(root, client);
  const project = await startProjectSync(root);
  return project && { kind: "local", root, project };
}
function daemonSync(root: string, client: DaemonClient): GraphSync {
  const source = daemonSource(client);
  registerSource(root, source);
  return { kind: "daemon", root, client, source };
}

export async function stopGraphSync(sync: GraphSync): Promise<void> {
  if (sync.kind === "waiting") {
    const started = await stopWaiting(sync.waiting);
    return started && stopGraphSync(started);
  }
  if (sync.kind === "local") return stopProjectSync(sync.project);
  unregisterSource(sync.root, sync.source);
  await closeDaemonClient(sync.client);
}

/**
 * Auto-sync as it stands. What is decided by it (nothing pending, so the
 * index is current) must hold for every edit made before the call, which is
 * waited for where events come late (`caughtUp`). `shown`: it is only told,
 * beside an answer that has seen to that itself.
 */
export async function graphSyncStatus(
  sync: GraphSync | undefined,
  { shown = false }: { shown?: boolean } = {},
): Promise<AutoSyncStatus> {
  if (!sync) return { mode: "off", pending: false };
  if (sync.kind === "waiting") {
    const { started, startEnded, sync: running } = sync.waiting;
    if (running) return graphSyncStatus(running, { shown });
    if (!started) {
      if (!shown) await waitingCaughtUp(sync.waiting);
      if (sync.waiting.started) return graphSyncStatus(sync, { shown });
      return { mode: "watching", pending: false };
    }
    // While auto-sync starts, the source found is not yet indexed; a start
    // that failed leaves none, as when auto-sync does not start at all.
    return startEnded
      ? { mode: "off", pending: false }
      : { mode: "watching", pending: true };
  }
  if (sync.kind === "local") {
    // As the daemon answers: what was edited before is noticed first.
    await (shown
      ? new Promise(setImmediate)
      : noticedSoFar(sync.project.autoSync));
    return autoSyncStatus(sync.project.autoSync);
  }
  try {
    return await daemonStatus(sync.client, shown);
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
  if (sync?.kind === "waiting") {
    await sync.waiting.started;
    return holdGraphSync(sync.waiting.sync);
  }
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
    status = await graphSyncStatus(sync, { shown: true });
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
  if (sync.kind === "waiting") {
    // Until auto-sync has started, a read takes the tree as waiting saw it
    // (nothing to index; status says a sync is pending once source was
    // found), without waiting for the start; but every file made before the
    // read has been noticed.
    await waitingCaughtUp(sync.waiting);
    const running = sync.waiting.sync;
    if (running) return workerInventory(running, signal);
    const snapshot = emptySnapshot(sync.waiting);
    const counter = new Int32Array(new SharedArrayBuffer(4));
    Atomics.store(counter, 0, snapshot.notices);
    return { snapshot, counter };
  }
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
  // The sync worker is a process of its own that keeps its index session
  // (a TypeScript program, Rust setup) from one sync to the next. It is
  // ended after the jobs' idle time with no sync, or when the machine is
  // short of memory, and its memory then goes back to the system (a
  // worker thread's would stay in this process); the next sync rebuilds it.
  const jobs = graphJobs.createGraphJobs(root, {
    separateProcess: true,
    retireAfter: (memory) =>
      usableMemory() < Math.max(1024 * 1024 * 1024, memory.liveBytes),
  });
  const second = createRustSecondRun(
    root,
    () =>
      !!autoSync.syncing ||
      autoSync.holds > 0 ||
      jobs.upgrade.child !== undefined,
    () => upgradeAfter(jobs.upgrade, "stale", true),
  );
  /** The set of named files that the tree was last watched anew for. */
  let watchedFor: string | undefined;
  const autoSync: AutoSync = startAutoSync(root, {
    registry,
    loadFilter: () => watchedSourceFilter(root),
    leasePath: storagePath(root, "graphSync"),
    knownPath: storagePath(root, "knownFiles"),
    // The Rust toolchain route indexes the whole tree in its own process
    // after a sync left it pending: the next sync follows it.
    busy: () => (jobs.upgrade.child ? jobs.upgrade.exited : undefined),
    yields: () => void yieldSecondRun(second),
    second: () => second.run.child !== undefined,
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
        {
          snapshot,
          counter,
          ...(autoSync.inventory.noticesFile
            ? { noticesFile: autoSync.inventory.noticesFile }
            : {}),
        },
        // With no file any module claims or needs (a design-only project)
        // there is nothing for the process to keep between syncs: it ends
        // once this one has finished, and its memory goes back to the
        // system. The first file a module wants starts a new one.
        !snapshot.files.length,
      );
      // A query waiting for this sync reports where it is (graph.ts).
      const report = (progress: GraphProgress) => {
        if (progress.phase !== "notice") autoSync.progress = progress;
        autoSync.notices = job.notices;
      };
      job.listeners.add(report);
      const started = performance.now();
      try {
        await job.done;
      } finally {
        job.listeners.delete(report);
        autoSync.progress = undefined;
        autoSync.notices = [];
      }
      // The worker reports its memory after the answer: the trace waits
      // for it, the sync does not.
      const ms = performance.now() - started;
      void job.rested.then(() => trace(job, ms));
      if (job.state !== "complete")
        throw Error(
          typeof job.error === "string"
            ? job.error
            : (job.error?.message ?? `Auto-sync ended ${job.state}`),
        );
      // A config that names a file Git ignores: from now on it is watched.
      // Once for each set of names: one that watching anew leaves unknown to
      // the filter must not start the next sync, and that one the next.
      const filter = autoSync.watch?.filter;
      const names = filter && namesMoved(root, filter);
      if (names !== undefined && names !== watchedFor) {
        watchedFor = names;
        void rewatch(autoSync);
      }
    },
  });
  // The sync process shares no memory: it reads the notice count from this
  // file. One it cannot read makes every capture read as not current.
  // Its own file, named for this owner: another session's auto-sync on the
  // same project counts its own notices and never writes this one.
  autoSync.inventory.noticesFile = ownedFile(
    storagePath(root, "graphSyncNotices"),
  );
  try {
    storagePath(root, "graphSyncNotices", true);
  } catch {
    // No folder: nothing is written, and nothing reads as current.
  }
  sweepOwnedFiles([
    storagePath(root, "graphSyncNotices"),
    storagePath(root, "graphSyncGroups"),
  ]);
  writeNotices(
    autoSync.inventory.noticesFile,
    Atomics.load(autoSync.inventory.counter, 0),
  );
  return { autoSync, jobs, second };
}

export async function stopProjectSync(sync: ProjectSync): Promise<void> {
  stopAutoSync(sync.autoSync);
  await Promise.all([closeSecondRun(sync.second), graphJobs.close(sync.jobs)]);
  const noticesFile = sync.autoSync.inventory.noticesFile;
  if (noticesFile) rmSync(noticesFile, { force: true });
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
            /fullPass|scoped|handedOver|isomorphic|index\.reuse|changedContexts|previousFiles|incompatible|go\.implements|typeInterfacePairs|derivedInputsHold|\.unchanged$/.test(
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
