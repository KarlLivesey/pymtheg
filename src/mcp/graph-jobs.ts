// SPDX-License-Identifier: MIT
import type { WorkerInventory } from "./graph-worker.js";
import type { operationError } from "./operation-errors.js";
import { findProjectRoot } from "../storage/local.js";
import { Worker } from "node:worker_threads";
import { launchSyncProcess, type JobWorker } from "./graph-sync-process.js";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type { GraphRequest, GraphProgress } from "../graph/commands.js";
import { GRAPH_WORKER_LIMITS } from "../graph/worker-heap.js";
import type { GraphView } from "./graph-view.js";
import { agentLimits } from "./limits.js";
import { CONTROL, SECTION, controlLength } from "./graph-control.js";
import {
  jobChildGroups,
  killChildGroups,
  liveChildGroups,
  releaseJobChildGroups,
} from "../backends/child-groups.js";
import { type ProcessClock, systemClock } from "../backends/process.js";
import type { ChildProcess } from "node:child_process";
import {
  closeRustUpgrade,
  createRustUpgrade,
  upgradeAfter,
  type RustUpgrade,
} from "./rust-upgrade.js";

/**
 * C-54: how long a cancel waits for the worker's answer while a child
 * process group it started is live. The answer normally comes at once (the
 * worker is awaiting the child, so its event loop is free); the bound only
 * keeps a worker that will not answer from holding the cancel for ever. The
 * groups are killed either way.
 */
export const CANCEL_GRACE_MS = 30_000;
export interface GraphJob {
  id: string;
  command: GraphRequest["command"];
  state: "running" | "complete" | "error" | "cancelled";
  progress: GraphProgress | null;
  /** What the run said as it went on (little memory, say), each once: the
   * next progress does not take its place. */
  notices: string[];
  /** The job has finished: its worker answered, or exited. */
  exited: boolean;
  worker: JobWorker;
  done: Promise<void>;
  view?: GraphView;
  error?: string | ReturnType<typeof operationError>;
  listeners: Set<(p: GraphProgress) => void>;
  /** The worker's session counters after the job (C-48). */
  session?: { loads: number; runs: number; dropped: number };
  /** The worker's live heap after the job, after a full collection. */
  memory?: { liveBytes: number; heapBytes: number; stackSizeMb?: number };
  /**
   * Settles once the worker has reported `memory` after its answer, or
   * has exited without (graph-worker.ts collects after it answers).
   */
  rested: Promise<void>;
  /** The server ended the worker when the job finished: it kept more than its bound. */
  workerEnded?: boolean;
  /** The job's work counters and stage times (observations). */
  work?: { counts: Record<string, number>; stages: Record<string, unknown> };
  /** What the worker answered, if it answered (not set when it exited). */
  answer?: "result" | "cancelled" | "error";
  /** For a cancelled answer: the checkpoint (1-based, since the worker started) that acted on the cancel. */
  abortedAt?: number;
  /** Its worker is ended once it has answered and reported (`start`). */
  endWorker?: boolean;
}
/** The most notices a job keeps, and of each its first characters. */
const NOTICES = { count: 10, length: 1000 };
function keepNotice({ notices }: GraphJob, said = "") {
  const text = said.slice(0, NOTICES.length);
  if (text && !notices.includes(text) && notices.length < NOTICES.count)
    notices.push(text);
}
export interface GraphJobsOptions {
  /**
   * Starts a worker that shares `control` and records the process groups
   * it starts in `childGroups` (C-54; tests supply their own).
   */
  launch?: (
    control: SharedArrayBuffer,
    childGroups: SharedArrayBuffer,
  ) => JobWorker;
  /**
   * Runs the worker as a child process (graph-sync-process.ts), not a
   * thread: its memory goes back to the system when it ends (an ended
   * thread's heap pages stay in this process). It shares no memory, so a
   * cancel ends it, as a cancel inside a module's call ends a thread.
   */
  separateProcess?: boolean;
  /** The Node executable a separate process runs (tests name a missing one). */
  processExecPath?: string;
  /** The clock and bound of a cancel's grace (C-54; tests control them). */
  cancelClock?: ProcessClock;
  graceMs?: number;
  /** The clock idleness is measured with (tests control it). */
  clock?: () => number;
  /** A worker with no job for this long is ended, with its session. */
  idleMs?: number;
  /**
   * A worker whose live heap after a job exceeds this many bytes is ended
   * when the job finishes, with its session: the next job starts a new one.
   */
  restingBytes?: number;
  /**
   * Whether a worker that kept `memory` after a job is ended (default: its
   * live heap exceeds `restingBytes`). Auto-sync keeps its worker, and the
   * program it holds, unless the machine is short of memory.
   */
  retireAfter?: (memory: { liveBytes: number; heapBytes: number }) => boolean;
  /**
   * The code a new worker would run (the package version and build). A
   * worker started under another value is ended before the next job, so an
   * upgrade on disk is never served by old module code. Tests supply one.
   */
  codeVersion?: () => string;
  /** Starts the Rust toolchain upgrade process (tests supply their own). */
  launchUpgrade?: (root: string) => ChildProcess;
}
/**
 * The package version and a build id: the size and modification time of
 * the worker's own compiled entry. An upgrade or a rebuild changes it.
 */
export function installedCodeVersion(): string {
  const entry = fileURLToPath(new URL("./graph-worker.js", import.meta.url));
  const manifest = fileURLToPath(
    new URL("../../package.json", import.meta.url),
  );
  const read = (path: string) => {
    try {
      const info = statSync(path);
      return `${info.size}:${info.mtimeMs}`;
    } catch {
      return "missing";
    }
  };
  let version = "unknown";
  try {
    version = String(
      (JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown })
        .version,
    );
  } catch {
    // No manifest: the build id alone.
  }
  return `${version}\u0000${read(entry)}`;
}
type WorkerMessage = {
  kind: string;
  id?: string;
  progress?: GraphProgress;
  view?: GraphView;
  message?: string;
  error?: ReturnType<typeof operationError>;
  session?: GraphJob["session"];
  work?: GraphJob["work"];
  memory?: GraphJob["memory"];
  /** On an answer: a `memory` message follows, once the worker has collected. */
  memoryFollows?: true;
  abortedAt?: number;
};
/**
 * The MCP server's graph jobs (C-48): one job at a time, run by one worker
 * that lives between jobs and keeps its index session (graph-worker.ts).
 *
 * Cancelling sets the shared cancel flag and then reads the worker's
 * section. In the graph command itself the worker acknowledges at its next
 * checkpoint and lives on. Inside a language module's call, or in a
 * synchronous stretch a module marks after an await (`synchronousStretch`),
 * it may pass no checkpoint for long, so it is terminated there, as before
 * C-48, and the next job starts a new worker, unless a toolchain process
 * group is live: then the cancel kills the groups and takes the grace path
 * (`cancel`), as it does while a module's promise is awaited; a terminated worker leaves the store as a
 * killed CLI run does (the next run repairs it). The worker sets its section
 * before it checks the flag, and the flag is set before the section is
 * read, so a cancellation is never missed by both.
 *
 * A worker with no job for `idleMs` (by `clock`) is ended when the next job
 * starts or when `releaseIfIdle()` runs; the server also arms a timer for it.
 */
/**
 * C-48: the live heap a worker may keep after a job (measured after a full
 * collection). On restic, cli/cli, Hono and helix it kept 77 to 132 MiB
 * after every job; a TypeScript program kept alive by a cache (C-40)
 * would be gigabytes. Ending the worker affects no answer, only the next
 * job's start-up.
 */
export const defaultRestingBytes = 512 * 1024 * 1024;
export interface GraphJobs {
  readonly jobs: Map<string, GraphJob>;
  closed: boolean;
  readonly launch: (
    control: SharedArrayBuffer,
    childGroups: SharedArrayBuffer,
  ) => JobWorker;
  readonly separateProcess: boolean;
  readonly cancelClock: ProcessClock;
  readonly graceMs: number;
  /** The process groups the current worker started, owned by this server. */
  childGroups: SharedArrayBuffer | undefined;
  readonly clock: () => number;
  readonly idleMs: number;
  readonly restingBytes: number;
  readonly retireAfter:
    | ((memory: { liveBytes: number; heapBytes: number }) => boolean)
    | undefined;
  readonly codeVersion: () => string;
  /** The code version the current worker was started under. */
  workerCode: string | undefined;
  worker: JobWorker | undefined;
  control: Int32Array | undefined;
  current: GraphJob | undefined;
  /**
   * The worker that answered and is collecting before its `memory`
   * message: the next job's request waits until it settles (the message,
   * or the worker's exit), so a worker it retires never takes a job.
   */
  resting: { worker: JobWorker; settled: Promise<void> } | undefined;
  /** The job waiting for `resting` to settle, not yet sent to a worker. */
  queued: GraphJob | undefined;
  finishedAt: number | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Workers started so far: a job that reuses the worker leaves it unchanged. */
  generation: number;
  readonly root: string;
  readonly settlers: WeakMap<GraphJob, () => void>;
  /** Settles a job's `rested`, and the resting worker's wait. */
  readonly resters: WeakMap<object, () => void>;
  /** The Rust route run after a source-first sync (rust-upgrade.ts). */
  readonly upgrade: RustUpgrade;
}
export function createGraphJobs(
  root: string,
  options: GraphJobsOptions = {},
): GraphJobs {
  return {
    jobs: new Map<string, GraphJob>(),
    closed: false,
    launch:
      options.launch ??
      (options.separateProcess
        ? () =>
            launchSyncProcess(root, {
              clock: options.cancelClock ?? systemClock,
              graceMs: options.graceMs ?? CANCEL_GRACE_MS,
              ...(options.processExecPath
                ? { execPath: options.processExecPath }
                : {}),
            })
        : undefined) ??
      ((control, childGroups) =>
        new Worker(new URL("./graph-worker-main.js", import.meta.url), {
          workerData: { control, childGroups },
          resourceLimits: GRAPH_WORKER_LIMITS,
          stdout: true,
          stderr: true,
        })),
    separateProcess: options.separateProcess ?? false,
    cancelClock: options.cancelClock ?? systemClock,
    graceMs: options.graceMs ?? CANCEL_GRACE_MS,
    childGroups: undefined,
    clock: options.clock ?? Date.now,
    idleMs: options.idleMs ?? 10 * 60_000,
    restingBytes: options.restingBytes ?? defaultRestingBytes,
    retireAfter: options.retireAfter,
    codeVersion: options.codeVersion ?? installedCodeVersion,
    workerCode: undefined,
    worker: undefined,
    control: undefined,
    current: undefined,
    resting: undefined,
    queued: undefined,
    finishedAt: undefined,
    timer: undefined,
    generation: 0,
    root,
    settlers: new WeakMap<GraphJob, () => void>(),
    resters: new WeakMap<object, () => void>(),
    upgrade: createRustUpgrade(root, options.launchUpgrade),
  };
}
export function activeId(jobs: GraphJobs) {
  return jobs.current && !jobs.current.exited ? jobs.current.id : null;
}

export function start(
  jobs: GraphJobs,
  request: Omit<GraphRequest, "root">,
  /** Auto-sync: the tree as the live inventory holds it, in place of a walk. */
  inventory?: WorkerInventory,
  /** End the worker once this job has answered and reported, whatever it
   * keeps: the next job starts a new one. */
  endWorker = false,
) {
  if (findProjectRoot(jobs.root) !== jobs.root)
    throw Error(
      "Graph boundary differs from the MCP launch root. Launch at the project root or initialize this directory before indexing; parent projects are never indexed implicitly.",
    );
  if (jobs.closed) throw Error("Graph session closed; reconnect.");
  if (activeId(jobs))
    // Retryable: the job ends, and the same request then starts.
    throw Object.assign(
      Error(
        "A graph job is running. Read or cancel its jobId with graph_result before starting another.",
      ),
      {
        code: "busy",
        retryable: true,
        action: `Wait for graph job ${activeId(jobs)} with graph_result (wait:true) or cancel it, then retry.`,
      },
    );
  releaseIfIdle(jobs);
  let settle!: () => void;
  let rested!: () => void;
  const job: GraphJob = {
    id: randomUUID(),
    command: request.command,
    state: "running",
    progress: null,
    notices: [],
    exited: false,
    // Until it is sent: the worker it waits for, if any (`cancel` ends or
    // flags that one; the job then finishes cancelled, unsent).
    worker: (jobs.resting?.worker ?? jobs.worker)!,
    done: new Promise((r) => {
      settle = r;
    }),
    rested: new Promise((r) => {
      rested = r;
    }),
    listeners: new Set(),
    ...(endWorker ? { endWorker } : {}),
  };
  jobs.settlers.set(job, settle);
  jobs.resters.set(job, rested);
  jobs.current = job;
  /** `held`: sent once the last job's worker has reported or exited. */
  const send = (held: boolean) => {
    if (jobs.queued === job) jobs.queued = undefined;
    if (job.exited) return;
    if (job.state === "cancelled" || jobs.closed) {
      job.state = "cancelled";
      finish(jobs, job);
      rested();
      return;
    }
    // A worker started under other code (an upgrade or rebuild on disk) is
    // ended; the job starts one with the code installed now.
    const code = jobs.codeVersion();
    if (jobs.worker && jobs.workerCode !== code) void retire(jobs);
    let worker: JobWorker;
    try {
      worker = jobs.worker ?? startWorker(jobs, code);
    } catch (error) {
      // A worker that cannot start: started now, the job is not taken and
      // `start` throws; held, the job fails with why.
      if (!held) {
        jobs.current = undefined;
        throw error;
      }
      job.state = "error";
      job.error = error instanceof Error ? error.message : String(error);
      finish(jobs, job);
      rested();
      return;
    }
    job.worker = worker;
    Atomics.store(jobs.control!, CONTROL.cancel, 0);
    worker.postMessage({
      kind: "request",
      id: job.id,
      request: { ...request, root: jobs.root, rustSourceFirst: true },
      ...(inventory ? { inventory } : {}),
    });
  };
  // The last job's worker is still collecting: this one is sent once it
  // has reported (and perhaps been retired) or has exited.
  if (jobs.resting) {
    jobs.queued = job;
    void jobs.resting.settled.then(() => send(true));
  } else send(false);
  jobs.jobs.set(job.id, job);
  while (jobs.jobs.size > agentLimits.graphJobs)
    jobs.jobs.delete(jobs.jobs.keys().next().value!);
  return job;
}

function finish(jobs: GraphJobs, job: GraphJob): void {
  if (job.exited) return;
  job.exited = true;
  if (jobs.current === job) jobs.current = undefined;
  jobs.finishedAt = jobs.clock();
  jobs.settlers.get(job)?.();
  if (jobs.timer) clearTimeout(jobs.timer);
  if (!jobs.closed && jobs.worker) {
    jobs.timer = setTimeout(() => releaseIfIdle(jobs), jobs.idleMs);
    jobs.timer.unref?.();
  }
}

function startWorker(jobs: GraphJobs, code: string): JobWorker {
  const control = new Int32Array(
    new SharedArrayBuffer(controlLength * Int32Array.BYTES_PER_ELEMENT),
  );
  // The worker's own registry; a server that exits kills it (C-54).
  const childGroups = jobChildGroups();
  const worker = jobs.launch(control.buffer, childGroups);
  jobs.childGroups = childGroups;
  jobs.generation++;
  jobs.worker = worker;
  jobs.workerCode = code;
  jobs.control = control;
  // Only parentPort messages enter the protocol; module logging must not corrupt stdio.
  worker.stdout?.resume();
  worker.stderr?.resume();
  worker.on("message", (m: WorkerMessage) => {
    if (m.kind === "memory") {
      // After an answer: the worker's live heap once it has collected.
      const answered = m.id === undefined ? undefined : jobs.jobs.get(m.id);
      if (answered && answered.worker === worker && m.memory) {
        answered.memory = m.memory;
        // A worker that keeps more than its bound between jobs is ended
        // now, not when it has been idle: only the next job's start-up is
        // lost. No job has been sent to it since (`resting`).
        if (
          jobs.worker === worker &&
          (answered.endWorker ||
            (jobs.retireAfter
              ? jobs.retireAfter(m.memory)
              : m.memory.liveBytes > jobs.restingBytes))
        ) {
          answered.workerEnded = true;
          void retire(jobs);
        }
        jobs.resters.get(answered)?.();
      }
      settleResting(jobs, worker);
      return;
    }
    const job = jobs.current;
    if (!job || job.worker !== worker || m.id !== job.id) return;
    if (m.kind === "progress") {
      const progress = m.progress!;
      if (progress.phase === "notice") keepNotice(job, progress.path);
      else job.progress = progress;
      for (const listener of job.listeners) listener(progress);
      return;
    }
    job.answer =
      m.kind === "result"
        ? "result"
        : m.kind === "cancelled"
          ? "cancelled"
          : "error";
    if (m.abortedAt !== undefined) job.abortedAt = m.abortedAt;
    if (m.kind === "result") {
      // A structured clone of the worker's record: plain data, no methods.
      if (m.view) job.view = m.view;
      if (job.state === "running") job.state = "complete";
    } else if (m.kind === "cancelled") job.state = "cancelled";
    else {
      job.error = m.error ?? m.message ?? "Graph worker failed";
      if (job.state === "running") job.state = "error";
    }
    if (m.session) job.session = m.session;
    if (m.work) job.work = m.work;
    // The worker collects after it answers, and reports its memory then.
    if (m.memoryFollows) rest(jobs, worker);
    else jobs.resters.get(job)?.();
    finish(jobs, job);
    if (m.kind === "result")
      upgradeAfter(
        jobs.upgrade,
        (job.view?.summary as { toolchain?: { rust?: { state?: unknown } } })
          ?.toolchain?.rust?.state,
        job.command === "index",
      );
  });
  // A worker's error is followed by its exit, which settles the job: an
  // answer it posted first can still arrive between the two (it answers
  // before it collects), and stands. A job held behind it was never sent
  // to it and goes to the next worker.
  let failure: string | undefined;
  worker.on("error", (e: Error) => {
    failure ??= e.message;
  });
  worker.on("exit", (code) => {
    // Whatever the worker left running, this server kills (C-54).
    releaseJobChildGroups(childGroups);
    // Its answered jobs report no memory now; a queued job goes to a new
    // worker, whose report is its own.
    for (const answered of jobs.jobs.values())
      if (answered.worker === worker && answered !== jobs.queued)
        jobs.resters.get(answered)?.();
    settleResting(jobs, worker);
    if (jobs.worker === worker) {
      jobs.worker = undefined;
      jobs.control = undefined;
      jobs.childGroups = undefined;
    }
    const job = jobs.current;
    if (job && job.worker === worker && job !== jobs.queued) {
      if (job.state === "running") {
        job.state = "error";
        job.error ??=
          failure ??
          `The graph worker ended (code ${code}) with work still open and has no answer. Run the request again: an index takes over what this one left.`;
      }
      finish(jobs, job);
    }
  });
  return worker;
}

/** `worker` answered and collects: the next job waits for its report. */
function rest(jobs: GraphJobs, worker: JobWorker): void {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => (settle = resolve));
  const resting = { worker, settled };
  jobs.resters.set(resting, settle);
  jobs.resting = resting;
}

/** The resting worker has reported, or exited: the queued job may go. */
function settleResting(jobs: GraphJobs, worker: JobWorker): void {
  const resting = jobs.resting;
  if (!resting || resting.worker !== worker) return;
  jobs.resting = undefined;
  jobs.resters.get(resting)?.();
}

/** Ends the worker, and with it its session. */
async function retire(jobs: GraphJobs): Promise<void> {
  const worker = jobs.worker;
  if (!worker) return;
  jobs.worker = undefined;
  jobs.control = undefined;
  await worker.terminate();
}

/** Ends a worker that has had no job for `idleMs`, with its session. */
export function releaseIfIdle(jobs: GraphJobs): boolean {
  if (
    jobs.worker &&
    !activeId(jobs) &&
    jobs.finishedAt !== undefined &&
    jobs.clock() - jobs.finishedAt >= jobs.idleMs
  ) {
    void retire(jobs);
    return true;
  }
  return false;
}

export function get(jobs: GraphJobs, id: string) {
  const job = jobs.jobs.get(id);
  if (!job)
    throw Error(
      "Unknown or expired graph job. Start code_graph again; jobs last only for this connection.",
    );
  return job;
}

export async function cancel(jobs: GraphJobs, id: string) {
  const job = get(jobs, id);
  if (!job.exited) {
    job.state = "cancelled";
    // A separate process shares no flag to read: it is ended.
    const control =
      job.worker === jobs.worker && !jobs.separateProcess
        ? jobs.control
        : undefined;
    const groups = job.worker === jobs.worker ? jobs.childGroups : undefined;
    if (control) {
      Atomics.store(control, CONTROL.cancel, 1);
      // Wakes a worker waiting on the flag (tests do).
      Atomics.notify(control, CONTROL.cancel);
      // C-54: the job's children are killed at once, by this server, and
      // the worker is asked to abort through its signal, which unwinds
      // the command and lets the toolchain route remove its folder.
      const live = groups ? liveChildGroups(groups).length : 0;
      const section = Atomics.load(control, CONTROL.section);
      job.worker.postMessage({ kind: "abort" });
      if (groups) killChildGroups(groups);
      if (live || section === SECTION.awaiting) {
        // The worker awaits its children, or a promise a module returned.
        // The abort reaches a module that honours the signal at its next
        // await (it may still be running synchronous code between awaits:
        // Go's analysis with the toolchain route), and the worker answers.
        // A worker that does not answer in time is ended when the grace
        // ends.
        let timer: unknown;
        await Promise.race([
          job.done,
          new Promise<void>((resolve) => {
            timer = jobs.cancelClock.schedule(resolve, jobs.graceMs);
          }),
        ]);
        jobs.cancelClock.cancel(timer);
        if (!job.exited) await retire(jobs);
      } else if (section === SECTION.module)
        // Inside a module call there may be no checkpoint for long.
        await retire(jobs);
    } else await job.worker.terminate();
    await job.done;
    if (groups) killChildGroups(groups);
  }
  return job;
}

export async function close(jobs: GraphJobs) {
  jobs.closed = true;
  if (jobs.timer) clearTimeout(jobs.timer);
  const job = jobs.current;
  if (job && !job.exited) job.state = "cancelled";
  // Together, not one after the other: the upgrade's index holds auto-sync
  // (C-62), so it may wait for this worker's write to end before it exits.
  // An ended worker leaves the store as a killed run does (the next run
  // repairs it); the upgrade stops on SIGTERM in its own way.
  await Promise.all([closeRustUpgrade(jobs.upgrade), retire(jobs)]);
  if (job) await job.done;
  // A worker already being ended (idle) may exit after the records go: each
  // job dropped here is settled now, and reports no memory.
  for (const dropped of jobs.jobs.values()) {
    if (!dropped.exited) {
      dropped.state = "cancelled";
      finish(jobs, dropped);
    }
    jobs.resters.get(dropped)?.();
  }
  jobs.jobs.clear();
}
