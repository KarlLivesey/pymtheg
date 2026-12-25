// SPDX-License-Identifier: MIT
// A worker process of an analysis (analysis-worker.ts) that can go from one
// caller to the next: from comparing an edit (scoped-workers.ts) to the full
// analysis after it (analysis-parallel.ts), which then does not start it nor
// parse the sources again.
import { startChildWorker, type ChildWorker } from "../../child-worker.js";
// Types only: the worker module runs only in a worker process.
import type { WorkerMessage } from "./analysis-worker.js";

interface Listener {
  message(message: WorkerMessage): void;
  exit(code: number | null, signal: NodeJS.Signals | null): void;
}
export interface StartedWorker {
  readonly child: ChildWorker;
  /** Its heap, in MiB. */
  readonly heap: number;
  /** Who hears it now; undefined: nobody has it. */
  listener: Listener | undefined;
  /** Whether it was sent the sources. */
  fed: boolean;
  /** Its memory, as it last said. */
  rss: number;
  ended: boolean;
  /** How long it took until it had its first model, in milliseconds. */
  readyAfter: number;
}

export function startWorker(
  root: string | undefined,
  heap: number,
): StartedWorker {
  const started = performance.now();
  const worker: StartedWorker = {
    child: startChildWorker(
      new URL("./analysis-worker.js", import.meta.url),
      [root ?? ""],
      heap,
      {
        message(message) {
          const said = message as WorkerMessage;
          if (said.kind === "ready")
            worker.readyAfter ||= performance.now() - started;
          if ("rss" in said) worker.rss = said.rss;
          worker.listener?.message(said);
        },
        exit(code, signal) {
          worker.ended = true;
          worker.listener?.exit(code, signal);
        },
      },
    ),
    heap,
    listener: undefined,
    fed: false,
    rss: 0,
    ended: false,
    readyAfter: 0,
  };
  return worker;
}

/** How long one that did something else may take until it is ready again: a
 * minute, and ten times what it took when it was new. A call inside the
 * compiler cannot be left: one that has no end ends here. */
export const readyAgainWithin = ({ readyAfter }: StartedWorker): number =>
  Math.max(60_000, 10 * readyAfter);

/** Takes one that still runs out of `started`, if there is any. */
export function takeWorker(
  started: StartedWorker[],
): StartedWorker | undefined {
  for (;;) {
    const worker = started.shift();
    if (!worker?.ended) return worker;
  }
}

/** Ends those nobody has taken. */
export function endWorkers(started: StartedWorker[]): void {
  for (const { child } of started.splice(0)) child.kill();
}
