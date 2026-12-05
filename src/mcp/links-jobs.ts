// SPDX-License-Identifier: MIT
import { agentLimits } from "./limits.js";
import { Worker } from "node:worker_threads";
import { randomUUID } from "node:crypto";
import { findProjectRoot } from "../storage/local.js";
import type { LinkView } from "./links-view.js";
import {
  jobChildGroups,
  killChildGroups,
  releaseJobChildGroups,
} from "../backends/child-groups.js";
export interface LinkJob {
  id: string;
  state: "running" | "complete" | "error" | "cancelled";
  exited: boolean;
  worker: Worker;
  done: Promise<void>;
  progress: unknown;
  view?: LinkView;
  error?: { code: string; message: string; action: string };
  listeners: Set<(value: unknown) => void>;
  /** The process groups the job's worker started (C-54), owned by this server. */
  childGroups: SharedArrayBuffer;
}
/** The messages links-worker.ts posts to this server. */
type LinkWorkerMessage =
  | { kind: "progress"; phase: string; action: string }
  | { kind: "result"; view: LinkView }
  | { kind: "error"; error: NonNullable<LinkJob["error"]> };
export interface LinkJobs {
  jobs: Map<string, LinkJob>;
  closed: boolean;
  root: string;
  launch: (data: unknown) => Worker;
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
  };
}
export function start(
  jobs: LinkJobs,
  action: string,
  input: Record<string, unknown>,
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
  // C-54: a link job can index (the Go route runs `go`), so its worker
  // records its children in a registry this server kills.
  const childGroups = jobChildGroups();
  const worker = jobs.launch({
    action,
    input: { ...input, root: jobs.root },
    childGroups,
  });
  worker.stdout?.resume();
  worker.stderr?.resume();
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
  worker.on("message", (m: LinkWorkerMessage) => {
    if (job.state !== "running") return;
    if (m.kind === "progress") {
      job.progress = m;
      for (const f of job.listeners) f(m);
    } else if (m.kind === "result") {
      job.view = m.view;
      job.state = "complete";
      // The last progress was the worker's "starting"; say the job finished.
      job.progress = { kind: "progress", phase: "complete", action };
    } else {
      job.error = m.error;
      job.state = "error";
    }
  });
  worker.on("error", (e: Error) => {
    job.state = "error";
    job.error = {
      code: "worker-error",
      message: e.message,
      action: "Inspect list/history before retrying a mutation.",
    };
  });
  worker.on("exit", (code) => {
    job.exited = true;
    if (job.state === "running" || (code !== 0 && job.state !== "cancelled")) {
      job.state = "error";
      job.error ??= {
        code: "worker-exit",
        message: `Link worker exited (${code}). A mutation may have committed.`,
        action: "Inspect list/history, then explicitly retry if needed.",
      };
    }
    // Whatever the worker left running, this server kills.
    releaseJobChildGroups(childGroups);
    settle();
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
    // and the job's process groups are killed by this server.
    await job.worker.terminate();
    await job.done;
  }
  killChildGroups(job.childGroups);
  return job;
}

export async function close(jobs: LinkJobs) {
  jobs.closed = true;
  await Promise.all([...jobs.jobs.keys()].map((id) => cancel(jobs, id)));
  jobs.jobs.clear();
}
