// SPDX-License-Identifier: MIT
import { agentLimits } from "./limits.js";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { findProjectRoot } from "../storage/local.js";
import type { LinkView } from "./links-view.js";
import type { WorkerInventory } from "./graph-worker.js";
import {
  hostOwnFiles,
  ownFilesHost,
  ownFilesWorkerExited,
  type OwnFilesMessage,
} from "./links-own-files.js";
import {
  jobChildGroups,
  killChildGroups,
  releaseJobChildGroups,
} from "../backends/child-groups.js";
export interface LinkJob {
  id: string;
  state: "running" | "complete" | "error" | "cancelled";
  /** The job is over: its worker returned to idle or ended. */
  exited: boolean;
  worker: Worker;
  done: Promise<void>;
  progress: unknown;
  view?: LinkView;
  error?: { code: string; message: string; action: string };
  listeners: Set<(value: unknown) => void>;
  /** The process groups the job's worker started (C-54), owned by this server. */
  childGroups: SharedArrayBuffer;
  /** How many checks of the design folder its worker made (tests). */
  designChecks?: number;
}
/** The messages links-worker.ts posts to this server. */
type LinkWorkerMessage =
  | { kind: "progress"; phase: string; action: string }
  | { kind: "result"; view: LinkView; designChecks: number }
  | { kind: "error"; error: NonNullable<LinkJob["error"]> }
  | OwnFilesMessage;
/** A link worker kept between jobs, with the registry of the processes it starts. */
interface LinkWorker {
  worker: Worker;
  childGroups: SharedArrayBuffer;
  /** Settles when the thread exits. */
  exit: Promise<number>;
}
export interface LinkJobs {
  jobs: Map<string, LinkJob>;
  closed: boolean;
  root: string;
  launch: (data: unknown) => Worker;
  /** The idle worker the next job reuses: its modules and caches are already loaded. */
  idle: LinkWorker | null;
}
export function createLinkJobs(
  root: string,
  launch = (data: unknown) =>
    new Worker(new URL("./links-worker.js", import.meta.url), {
      workerData: data,
      stdout: true,
      stderr: true,
    }),
): LinkJobs {
  return {
    jobs: new Map<string, LinkJob>(),
    closed: false,
    root,
    launch,
    idle: null,
  };
}
function launchWorker(jobs: LinkJobs): LinkWorker {
  // C-54: a link job can index (the Go route runs `go`), so its worker
  // records its children in a registry this server kills.
  const childGroups = jobChildGroups();
  // Its design saves' files, registered with this server's watch
  // (links-own-files.ts), whichever job is running.
  const ownFiles = new SharedArrayBuffer(4);
  const own = ownFilesHost(ownFiles);
  const worker = jobs.launch({ childGroups, ownFiles });
  worker.stdout?.resume();
  worker.stderr?.resume();
  worker.on("message", (m: LinkWorkerMessage) => {
    if (m.kind === "own-files") hostOwnFiles(own, m);
  });
  const exit = new Promise<number>((resolve) =>
    worker.once("exit", (code) => {
      ownFilesWorkerExited(own);
      if (jobs.idle?.worker === worker) jobs.idle = null;
      // Whatever the worker left running, this server kills.
      releaseJobChildGroups(childGroups);
      resolve(code);
    }),
  );
  return { worker, childGroups, exit };
}
/** Ends a worker that will not be reused, and waits for it. */
async function retire(linkWorker: LinkWorker) {
  const ended = linkWorker.worker.terminate();
  killChildGroups(linkWorker.childGroups);
  await ended;
  await linkWorker.exit;
}
export function start(
  jobs: LinkJobs,
  action: string,
  input: Record<string, unknown>,
  /** Auto-sync: the tree as the live inventory holds it, which the job's
   * graph requests read in place of walking it (as graph jobs do). */
  inventory?: WorkerInventory,
  /** A read's: whether this server's watch vouches for the design folder,
   * asked once the job passes its checks, as it is dispatched. Vouched, the
   * job reads the store without checking the folder (`designLoaded`);
   * otherwise its worker checks it, as without a watch. */
  designVouched?: (root: string) => boolean,
) {
  if (jobs.closed)
    throw Object.assign(Error("Link session closed; reconnect."), {
      code: "session-closed",
    });
  if (activeId(jobs))
    throw Object.assign(
      Error(
        "A requirement-link job is running. Read or cancel it with link_result before starting another.",
      ),
      { code: "busy" },
    );
  if (findProjectRoot(jobs.root) !== jobs.root)
    throw Error(
      "Link boundary differs from the MCP launch root; launch at the project root or initialize this directory. Parent projects are never used implicitly.",
    );
  const linkWorker = jobs.idle ?? launchWorker(jobs);
  jobs.idle = null;
  const { worker, childGroups } = linkWorker;
  worker.ref();
  let settle!: () => void;
  const job: LinkJob = {
    id: randomUUID(),
    state: "running",
    exited: false,
    worker,
    done: new Promise((r) => {
      settle = r;
    }),
    progress: null,
    listeners: new Set(),
    childGroups,
  };
  const finish = (reuse: boolean) => {
    if (job.exited) return;
    job.exited = true;
    worker.off("message", onMessage);
    worker.off("error", onError);
    // Processes a finished job left behind are killed before the next job.
    killChildGroups(childGroups);
    if (reuse && !jobs.closed && !jobs.idle) {
      worker.unref();
      jobs.idle = linkWorker;
      settle();
    } else void retire(linkWorker).then(settle);
  };
  const onMessage = (m: LinkWorkerMessage) => {
    if (job.state !== "running" || m.kind === "own-files") return;
    if (m.kind === "progress") {
      job.progress = m;
      for (const f of job.listeners) f(m);
    } else if (m.kind === "result") {
      job.view = m.view;
      job.designChecks = m.designChecks;
      job.state = "complete";
      // The last progress was the worker's "starting"; say the job finished.
      job.progress = { kind: "progress", phase: "complete", action };
      finish(true);
    } else {
      job.error = m.error;
      job.state = "error";
      // A failed job may have left its thread in any state: start afresh.
      finish(false);
    }
  };
  const onError = (e: Error) => {
    job.state = "error";
    job.error = {
      code: "worker-error",
      message: e.message,
      action: "Inspect list/history before retrying a mutation.",
    };
    finish(false);
  };
  const onExit = (code: number) => {
    if (
      job.state === "running" ||
      (code !== 0 && job.state !== "cancelled" && !job.exited)
    ) {
      job.state = "error";
      job.error ??= {
        code: "worker-exit",
        message: `Link worker exited (${code}). A mutation may have committed.`,
        action: "Inspect list/history, then explicitly retry if needed.",
      };
    }
    finish(false);
  };
  worker.on("message", onMessage);
  worker.on("error", onError);
  void linkWorker.exit.then(onExit);
  worker.postMessage({
    action,
    input: {
      ...input,
      root: jobs.root,
      ...(designVouched?.(jobs.root) ? { designLoaded: true } : {}),
    },
    ...(inventory ? { inventory } : {}),
  });
  jobs.jobs.set(job.id, job);
  while (jobs.jobs.size > agentLimits.linkJobs)
    jobs.jobs.delete(jobs.jobs.keys().next().value!);
  return job;
}

export function activeId(jobs: LinkJobs) {
  return [...jobs.jobs.values()].find((j) => !j.exited)?.id ?? null;
}

export function get(jobs: LinkJobs, id: string) {
  const job = jobs.jobs.get(id);
  if (!job)
    throw Error(
      "Unknown or expired link job; results last for three jobs in this connection. Start a fresh read; reconcile a mutation with list/history.",
    );
  return job;
}

export async function cancel(jobs: LinkJobs, id: string) {
  const job = get(jobs, id);
  if (!job.exited) {
    job.state = "cancelled";
    // The link library takes no abort signal: the worker is terminated,
    // and the job's process groups are killed by this server (at once: a
    // worker reading a child's answer itself ends only once it has one).
    const ended = job.worker.terminate();
    killChildGroups(job.childGroups);
    await ended;
    await job.done;
  }
  killChildGroups(job.childGroups);
  return job;
}

export async function close(jobs: LinkJobs) {
  jobs.closed = true;
  await Promise.all([...jobs.jobs.keys()].map((id) => cancel(jobs, id)));
  jobs.jobs.clear();
  const idle = jobs.idle;
  jobs.idle = null;
  if (idle) await retire(idle);
}
