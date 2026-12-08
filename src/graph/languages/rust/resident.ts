// SPDX-License-Identifier: MIT
// The scoped Rust analysis in a child process an index session keeps from
// one run to the next (C-45), where the session may keep a program
// (KeptState.programBytes: the sync child process only). The process keeps
// the decoded facts of every input file as the run's read gave them
// (resident-process.ts); the indexer says which paths changed since that
// read (AnalysisInput.since), and only their facts are read, sent and
// decoded. Anything it cannot confirm runs as before: a process whose read
// is not the one the indexer last confirmed is not kept, and one above the
// session's bound is ended after its run. A process, not a worker thread:
// a thread that ends leaves its heap pages in this process, where they
// would add to the next full pass's peak; a process that exits gives its
// memory back (as the sync process itself does, #1152).
import { fork, type ChildProcess } from "node:child_process";
import type { AnalysisInput, FactsSince } from "../../types.js";
import type { KeptState } from "../../session.js";
import type { ScopedRequest } from "./index-input.js";
import type { rustPhases } from "./index-phases.js";
import { count } from "../../work.js";
import { GRAPH_HEAP_MB } from "../../worker-heap.js";

type Scoped = ReturnType<typeof rustPhases.analyzeScoped>;
export interface ResidentRequest {
  /** The request, with the facts of the changed paths only. */
  context: ScopedRequest;
  /** Every input path, in path order. */
  paths: readonly string[];
  /** The process's kept facts stand for the paths not sent. */
  reuse: boolean;
}
export type ResidentMessage =
  | { kind: "done"; result: Scoped }
  | { kind: "error"; message: string };

/** A kept process, the read its facts are from, and their stored bytes. */
interface Resident {
  child: ChildProcess;
  token: string | undefined;
  bytes: Map<string, number>;
  /** Paths changed since its facts were read, in runs that did not use it. */
  dirty: Set<string>;
  ended: boolean;
  /** Settles once the process has exited and its memory is gone. */
  exited: Promise<unknown>;
  [Symbol.dispose](): void;
}

/**
 * Ends the process and waits until it has exited: a run that goes on (a
 * full pass, the results' writes) must not hold its memory beside its own.
 * The session's release, which cannot wait, ends it the same way.
 */
async function endResident(resident: Resident): Promise<void> {
  // Held while this waits, so this process waits for the exit.
  resident.child.ref();
  resident[Symbol.dispose]();
  await resident.exited;
}

const NAME = "resident-analysis";

function startResident(): Resident {
  const child = fork(new URL("./resident-process.js", import.meta.url), [], {
    serialization: "advanced",
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    execArgv: [`--max-old-space-size=${GRAPH_HEAP_MB}`],
  });
  // Between runs a kept process never holds this one open (runResident
  // holds the channel while it waits).
  child.unref();
  child.channel?.unref();
  const exited = new Promise<unknown>((resolve) => {
    child.once("exit", resolve);
    // A process that never started sends no exit.
    child.once("error", () => {
      if (child.pid === undefined) resolve(undefined);
    });
  });
  const resident: Resident = {
    child,
    token: undefined,
    bytes: new Map(),
    dirty: new Set(),
    ended: false,
    exited,
    [Symbol.dispose]() {
      if (resident.ended) return;
      resident.ended = true;
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    },
  };
  return resident;
}

/**
 * Runs the scoped analysis in the session's kept process, reading only the
 * facts that changed since its kept read. Keeps the process for the next
 * run when its facts are within the session's bound.
 */
export async function residentScoped(
  kept: KeptState & { programBytes: number },
  key: string,
  input: AnalysisInput & { since: FactsSince },
  request: Omit<ScopedRequest, "facts">,
  signal: AbortSignal = new AbortController().signal,
): Promise<Scoped> {
  const since = input.since;
  // Taken (KeptState.take): from here the session holds no reference to
  // it; this run sets it again or ends it.
  const previous = kept.take(NAME, key) as Resident | undefined;
  const reusable =
    previous && !previous.ended && previous.token === since.previous;
  // One that cannot be used has exited before another starts.
  if (previous && !reusable) await endResident(previous);
  const resident = reusable ? previous : startResident();
  const reuse = resident.token !== undefined;
  const wanted = reuse
    ? input.paths.filter(
        (path) =>
          since.changed.has(path) ||
          resident.dirty.has(path) ||
          !resident.bytes.has(path),
      )
    : input.paths;
  count("analyze.rust.residentFactsRead", wanted.length);
  count("analyze.rust.residentFactsKept", input.paths.length - wanted.length);
  const facts = await input.readFacts(wanted);
  const bytes = new Map<string, number>();
  for (const path of input.paths) {
    const old = resident.bytes.get(path);
    if (old !== undefined) bytes.set(path, old);
  }
  for (const file of facts)
    bytes.set(file.path, Buffer.byteLength(file.result));
  // Until this run's read is confirmed, the process's facts stand for none.
  resident.token = undefined;
  try {
    const result = await runResident(
      resident,
      { context: { ...request, facts }, paths: input.paths, reuse },
      signal,
    );
    let total = 0;
    for (const size of bytes.values()) total += size;
    // After a full pass (the scoped analysis fell back) every file's record
    // is written again, so no kept fact would stand, and the process holds
    // that pass's heap: it is not kept.
    if (!result.scoped) count("analyze.rust.residentAfterFullPass");
    if (result.scoped && total <= kept.programBytes) {
      resident.token = since.token;
      resident.bytes = bytes;
      resident.dirty = new Set();
      kept.set(NAME, key, resident);
    } else {
      if (result.scoped) count("analyze.rust.residentOverBound");
      await endResident(resident);
    }
    return result;
  } catch (error) {
    await endResident(resident);
    signal.throwIfAborted();
    throw error;
  }
}

/**
 * A run that analyses without the kept process and holds no other copy of
 * the facts (the moved-facts path) keeps it: what this run's read changed
 * is added to what the process must read again.
 */
export async function carryResident(
  kept: KeptState,
  key: string,
  since: FactsSince,
): Promise<void> {
  const resident = kept.take(NAME, key) as Resident | undefined;
  if (!resident) return;
  if (resident.ended || resident.token !== since.previous) {
    await endResident(resident);
    return;
  }
  for (const path of since.changed) resident.dirty.add(path);
  resident.token = since.token;
  kept.set(NAME, key, resident);
}

/**
 * Ends the kept process before a pass that reads every file anew (a full
 * pass): keeping it would hold a second copy of the facts at that pass's
 * peak.
 */
export async function dropResident(
  kept: KeptState | undefined,
  key: string,
): Promise<void> {
  const resident = kept?.take(NAME, key) as Resident | undefined;
  if (resident) await endResident(resident);
}

function runResident(
  resident: Resident,
  request: ResidentRequest,
  signal: AbortSignal,
): Promise<Scoped> {
  signal.throwIfAborted();
  const { child } = resident;
  // Held while a run waits on it, so this process waits for the answer.
  child.channel?.ref();
  return new Promise<Scoped>((resolve, reject) => {
    const settle = () => {
      child.off("message", message);
      child.off("error", fail);
      child.off("exit", exit);
      signal.removeEventListener("abort", abort);
      child.channel?.unref();
    };
    const fail = (error: Error) => {
      settle();
      reject(error);
    };
    const message = (m: ResidentMessage) => {
      settle();
      if (m.kind === "done") resolve(m.result);
      else reject(Error(m.message));
    };
    const exit = (code: number | null, signalName: string | null) => {
      settle();
      reject(
        Error(
          `Rust resident analysis process exited (${code ?? signalName})`,
        ),
      );
    };
    const abort = () => {
      settle();
      // Busy in synchronous analysis: only ending the process stops it.
      resident[Symbol.dispose]();
      reject(Error("Rust analyzeScoped aborted"));
    };
    child.on("message", message);
    child.on("error", fail);
    child.on("exit", exit);
    signal.addEventListener("abort", abort, { once: true });
    try {
      child.send({ kind: "run", request } satisfies {
        kind: "run";
        request: ResidentRequest;
      });
    } catch (error) {
      fail(error instanceof Error ? error : Error(String(error)));
    }
  });
}
