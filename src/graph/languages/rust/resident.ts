// SPDX-License-Identifier: MIT
// The scoped Rust analysis in a child process an index session keeps from
// one run to the next (C-45), where the session may keep a program
// (KeptState.programBytes: the sync child process only). The process keeps
// the decoded facts of every input file as the run's read gave them
// (resident-process.ts); the indexer says which paths changed since that
// read (AnalysisInput.since), and only their facts are read, sent and
// decoded. Anything it cannot confirm runs as before: a process whose read
// is not the one the indexer last confirmed is not kept, and one whose facts
// are above the session's bound is ended after its run. Its resolver setup,
// then its caches (stored links, labels), count against the bound beside
// the facts: what does not fit in the room the facts leave is dropped, and
// the process kept without it (resident-process.ts). A process, not a
// worker thread:
// a thread that ends leaves its heap pages in this process, where they
// would add to the next full pass's peak; a process that exits gives its
// memory back (as the sync process itself does, #1152).
import { fork, type ChildProcess } from "node:child_process";
import type { AnalysisInput, FactsSince } from "../../types.js";
import type { KeptState } from "../../session.js";
import type { ScopedRequest } from "./index-input.js";
import type { analyzeScopedOnly } from "./index-phases.js";
import { count } from "../../work.js";
import { GRAPH_HEAP_MB } from "../../worker-heap.js";
import {
  CHILD_GROUP_SLOTS,
  forgetChildGroup,
  killGroup,
  recordChildGroup,
} from "../../../backends/child-groups.js";

type Scoped = ReturnType<typeof analyzeScopedOnly>;
export interface ResidentRequest {
  /** The request, with the facts of the changed paths only. */
  context: ScopedRequest;
  /** Every input path, in path order. */
  paths: readonly string[];
  /** The process's kept facts stand for the paths not sent. */
  reuse: boolean;
  /**
   * The bytes its setup and caches may keep: the session's bound less the
   * facts'.
   */
  cacheRoom: number;
}
/** What a run left kept, as the process measured it. */
export type KeptSizes = {
  /** Its kept resolver setup's serialized bytes; 0 once dropped. */
  setupBytes: number;
  /** The setup was dropped: it did not fit in `cacheRoom`. */
  setupDropped: boolean;
  /** Its kept caches' serialized bytes; 0 once dropped. */
  cacheBytes: number;
  /** The caches were dropped: they did not fit in what the setup left. */
  dropped: boolean;
};
type Done = {
  kind: "done";
  result: Scoped;
  /**
   * Its measures since its last answer: the previous run's when that was
   * taken after its answer, and this run's when taken before this answer.
   */
  kept: KeptSizes[];
};
export type ResidentMessage = Done | { kind: "error"; message: string };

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

/**
 * Starts the kept process as the leader of its own process group, recorded
 * in this thread's C-54 registry like any other child: a cancel or this
 * process's exit kills the group (`killChildGroups`), and so does the MCP
 * host when this sync process dies (`killMirroredGroups`), however busy
 * the kept process is. It is forgotten once it has exited.
 */
function startResident(): Resident {
  const child = fork(new URL("./resident-process.js", import.meta.url), [], {
    serialization: "advanced",
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    execArgv: [`--max-old-space-size=${GRAPH_HEAP_MB}`],
    detached: true,
  });
  const pid = child.pid;
  const slot = pid === undefined ? -1 : recordChildGroup(pid);
  // Between runs a kept process never holds this one open (runResident
  // holds the channel while it waits).
  child.unref();
  child.channel?.unref();
  const exited = new Promise<unknown>((resolve) => {
    child.once("exit", (code) => {
      if (pid !== undefined && typeof slot === "number")
        forgetChildGroup(slot, pid);
      resolve(code);
    });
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
      if (
        pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      )
        killGroup(pid);
    },
  };
  if (slot === "full") {
    // Never run a child the owner could not kill, as runProcess refuses.
    resident[Symbol.dispose]();
    throw Error(
      `the child-process registry is full (${CHILD_GROUP_SLOTS} live process groups): the Rust analysis process was not kept`,
    );
  }
  return resident;
}

/**
 * Runs the scoped analysis in the session's kept process, reading only the
 * facts that changed since its kept read. Keeps the process for the next
 * run when its facts are within the session's bound, and its setup and
 * caches when they fit beside them.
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
  // it; this run sets it again or ends it, whatever fails below.
  const previous = kept.take(NAME, key) as Resident | undefined;
  let resident: Resident | undefined;
  try {
    const reusable =
      previous && !previous.ended && previous.token === since.previous;
    // One that cannot be used has exited before another starts.
    if (previous && !reusable) await endResident(previous);
    const current = (resident = reusable ? previous : startResident());
    const reuse = current.token !== undefined;
    const wanted = reuse
      ? input.paths.filter(
          (path) =>
            since.changed.has(path) ||
            current.dirty.has(path) ||
            !current.bytes.has(path),
        )
      : input.paths;
    count("analyze.rust.residentFactsRead", wanted.length);
    count("analyze.rust.residentFactsKept", input.paths.length - wanted.length);
    // Until this run's read is confirmed, the process's facts stand for none.
    current.token = undefined;
    const facts = await input.readFacts(wanted);
    const bytes = new Map<string, number>();
    for (const path of input.paths) {
      const old = current.bytes.get(path);
      if (old !== undefined) bytes.set(path, old);
    }
    for (const file of facts)
      bytes.set(file.path, Buffer.byteLength(file.result));
    let total = 0;
    for (const size of bytes.values()) total += size;
    count("analyze.rust.residentFactBytes", total);
    const { result, kept: measures } = await runResident(
      current,
      {
        context: { ...request, facts },
        paths: input.paths,
        reuse,
        cacheRoom: Math.max(0, kept.programBytes - total),
      },
      signal,
    );
    // A measure taken after a run's answer is counted with the next run's.
    for (const sizes of measures) {
      count("analyze.rust.residentSetupBytes", sizes.setupBytes);
      if (sizes.setupDropped) count("analyze.rust.residentSetupDropped");
      count("analyze.rust.residentCacheBytes", sizes.cacheBytes);
      if (sizes.dropped) count("analyze.rust.residentCacheDropped");
    }
    // After a full pass (the scoped analysis fell back) every file's record
    // is written again, so no kept fact would stand, and the process holds
    // that pass's heap: it is not kept.
    if (!result.scoped) count("analyze.rust.residentAfterFullPass");
    if (result.scoped && total <= kept.programBytes) {
      current.token = since.token;
      current.bytes = bytes;
      current.dirty = new Set();
      kept.set(NAME, key, current);
    } else {
      if (result.scoped) count("analyze.rust.residentOverBound");
      await endResident(current);
    }
    return result;
  } catch (error) {
    if (previous) await endResident(previous);
    if (resident) await endResident(resident);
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
): Promise<Done> {
  signal.throwIfAborted();
  const { child } = resident;
  // Held while a run waits on it, so this process waits for the answer.
  child.channel?.ref();
  return new Promise<Done>((resolve, reject) => {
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
      if (m.kind === "done") resolve(m);
      else reject(Error(m.message));
    };
    const exit = (code: number | null, signalName: string | null) => {
      settle();
      reject(
        Error(`Rust resident analysis process exited (${code ?? signalName})`),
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
