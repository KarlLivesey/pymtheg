// SPDX-License-Identifier: MIT
// Reading many files in workers, for a function of the source alone: a
// module's parse (`LanguageModule.parseMany`) or its outline (`outlineMany`).
// Each worker loads the function once; files go out a few at a time per
// worker and the outcomes come back in the order the sources were given, so
// the indexer stores exactly what a call in this thread would.
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { startChildWorker } from "./child-worker.js";
import type { SourceInput, SourceOutcome, SourceSize } from "./types.js";
import { usableMemory } from "./usable-memory.js";
import { GRAPH_HEAP_MB } from "./worker-heap.js";

/** Files a worker parses at once is at most this many, so few wait unparsed. */
const IN_FLIGHT_PER_WORKER = 4;
/** A worker is worth starting only for this many files. */
const FILES_PER_WORKER = 32;
/**
 * Nor is a thread for less source text than this. Each warms up its own copy
 * of the parser's code (1.5 to 3 billion instructions), which on little text
 * is much of the work: a 2.4 MB project took as long in all with two threads
 * as with three, and 15% fewer instructions than with eight.
 */
const CHARACTERS_PER_THREAD = 1_250_000;
/** The most workers one batch starts: parsing is a small share past this. */
const MAX_WORKERS = 8;
/**
 * Source text sent and not yet taken by the caller is at most this many
 * characters (or one file), so neither the texts read ahead nor the outcomes
 * waiting for a slow file or caller grow with the project.
 */
const AHEAD_CHARACTERS = 16_000_000;
/**
 * A worker process is worth starting only for this many files, as many as an
 * analysis worker is (analysis-parallel.ts): a smaller project, analysed in
 * one process, would hold the most memory it ever does in these.
 */
const FILES_PER_PROCESS = 250;
/** Nor for less source text than this: about two seconds of parsing. */
const CHARACTERS_PER_PROCESS = 2_000_000;
/**
 * The least heap a worker process has, in MiB: 384 outlined a 14 MB script
 * and then an 11 MB one.
 */
const MIN_PROCESS_HEAP_MB = 512;

export type ParseRequest = { id: number; path: string; text: string };
export type ParseReply = { id: number } & SourceOutcome<unknown>;
export type ParseWorkerData = { entry: string; name: string };

/** The workers `files` files are worth, on this machine's CPUs. */
const workersFor = (files: number) =>
  Math.max(
    1,
    Math.min(
      MAX_WORKERS,
      Math.floor(availableParallelism() / 2),
      Math.ceil(files / FILES_PER_WORKER),
    ),
  );
/** Worker processes and the heap each may use, in MiB. */
export type Processes = { readonly count: number; readonly heapMb: number };
/**
 * The processes this source is worth, at least two, or undefined. Half of the
 * usable memory is shared between them: each one's share is its heap's cap, and
 * no more start than have MIN_PROCESS_HEAP_MB.
 */
export function processesFor(size: SourceSize): Processes | undefined {
  const freeMb = usableMemory() / 2 / (1024 * 1024);
  const count = Math.min(
    workersFor(size.files),
    Math.floor(size.files / FILES_PER_PROCESS),
    Math.floor(size.characters / CHARACTERS_PER_PROCESS),
    Math.floor(freeMb / MIN_PROCESS_HEAP_MB),
  );
  return count < 2
    ? undefined
    : { count, heapMb: Math.min(GRAPH_HEAP_MB, Math.floor(freeMb / count)) };
}

/**
 * The outcomes of `name` for each source from as many threads as their text
 * is worth, or undefined when that is one: this thread then parses them, with
 * no code to warm up twice and nothing to copy between threads.
 */
export function parseInThreads<T>(
  entry: URL,
  name: string,
  sources: readonly SourceInput[],
  signal: AbortSignal | undefined,
): AsyncGenerator<SourceOutcome<T>> | undefined {
  let characters = 0;
  for (const { text } of sources) characters += text.length;
  const threads = Math.min(
    workersFor(sources.length),
    Math.ceil(characters / CHARACTERS_PER_THREAD),
  );
  return threads < 2
    ? undefined
    : parseInWorkers(entry, name, sources, { signal, threads });
}

/** A worker as the pool uses it: a thread or a process. */
interface PoolWorker {
  /** Files sent and not yet answered. */
  busy: number;
  send(request: ParseRequest): void;
  stop(): unknown;
}
type Start = (
  data: ParseWorkerData,
  on: {
    message: (reply: ParseReply) => void;
    /** The worker ended, or could not run. */
    ended: (error: Error) => void;
  },
) => PoolWorker;

const startThread: Start = (workerData, on) => {
  const worker = new Worker(new URL("./parse-worker.js", import.meta.url), {
    workerData,
  });
  worker.on("message", on.message);
  worker.on("error", on.ended);
  worker.on("exit", (code) =>
    on.ended(Error(`A parse worker exited with code ${code}`)),
  );
  return {
    busy: 0,
    send: (request) => worker.postMessage(request),
    stop: () => worker.terminate(),
  };
};
/** A process gives its memory back when it ends, where a thread's heap pages
 * stay with this process: for work whose phase is not the run's largest. */
const startProcess =
  (heapMb: number): Start =>
  ({ entry, name }, on) => {
    const child = startChildWorker(
      new URL("./parse-worker.js", import.meta.url),
      [entry, name],
      heapMb,
      {
        message: (message) => on.message(message as ParseReply),
        exit: (code, signal) =>
          on.ended(Error(`A parse worker ended (${signal ?? `code ${code}`})`)),
      },
    );
    return {
      busy: 0,
      send: (request) => child.send(request),
      stop: () => child.kill(),
    };
  };

/**
 * The outcomes of `name` exported by the module at `entry`, for each source
 * in order. Sources are read as workers can take them. Stops (and ends every
 * worker) when `signal` aborts or the caller stops iterating. A thread that
 * fails throws. When a process ends early, each source sent and not answered
 * has an error and no more are sent: the caller keeps the rest, one of them
 * perhaps already read from `sources`.
 */
export async function* parseInWorkers<T>(
  entry: URL,
  name: string,
  sources: Iterable<SourceInput>,
  options: { signal?: AbortSignal | undefined } & (
    | { threads: number }
    | { processes: Processes }
  ),
): AsyncGenerator<SourceOutcome<T>> {
  const { signal } = options;
  const inProcesses = "processes" in options;
  const [start, count] = inProcesses
    ? [startProcess(options.processes.heapMb), options.processes.count]
    : [startThread, options.threads];
  const remaining = sources[Symbol.iterator]();
  /** The next source, read but not yet sent. */
  let upcoming = remaining.next();
  /** Outcomes that arrived before their turn, by source index. */
  const arrived = new Map<number, SourceOutcome<T>>();
  /** The length of each text sent and not yet taken by the caller. */
  const ahead = new Map<number, number>();
  let aheadCharacters = 0;
  let sent = 0;
  let failure: Error | undefined;
  /** Wakes the consumer when an outcome arrives or a worker fails. */
  let wake: (() => void) | undefined;
  const notify = () => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  const fail = (error: Error) => {
    failure ??= error;
    notify();
  };
  const workers: PoolWorker[] = [];
  /** Sends what fits, each file to the least busy worker: neighbouring large
   * files (a folder of bundles) then never wait for one another in one. */
  const send = () => {
    while (!upcoming.done && !(failure && inProcesses)) {
      const worker = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
      if (worker.busy >= IN_FLIGHT_PER_WORKER) return;
      const { path, text } = upcoming.value;
      if (ahead.size && aheadCharacters + text.length > AHEAD_CHARACTERS)
        return;
      ahead.set(sent, text.length);
      aheadCharacters += text.length;
      worker.busy++;
      worker.send({ id: sent++, path, text });
      upcoming = remaining.next();
    }
  };
  const onAbort = () =>
    fail(signal!.reason instanceof Error ? signal!.reason : Error("aborted"));
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    signal?.throwIfAborted();
    for (let i = 0; i < count; i++) {
      const worker = start(
        { entry: entry.href, name },
        {
          message: ({ id, ...outcome }) => {
            arrived.set(id, outcome as SourceOutcome<T>);
            worker.busy--;
            try {
              send();
            } catch (error) {
              fail(error as Error);
            }
            notify();
          },
          ended: fail,
        },
      );
      workers.push(worker);
    }
    send();
    for (let next = 0; next < sent; next++) {
      while (!arrived.has(next)) {
        if (failure && (!inProcesses || signal?.aborted)) throw failure;
        if (failure) arrived.set(next, { error: failure.message });
        else await new Promise<void>((resolve) => (wake = resolve));
      }
      const outcome = arrived.get(next)!;
      arrived.delete(next);
      yield outcome;
      // Taken: the room it leaves may let any worker have more.
      aheadCharacters -= ahead.get(next)!;
      ahead.delete(next);
      send();
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await Promise.all(workers.map((worker) => worker.stop()));
  }
}
