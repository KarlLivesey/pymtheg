// SPDX-License-Identifier: MIT
// A Rust analysis worker kept by an index session (an MCP server, Studio):
// it keeps the decoded input records between runs, so a run sends only the
// facts of the paths that may have changed since its last read
// (`AnalysisInput.changed`) and no run decodes or clones the whole project.
// The session disposes the worker when it stops keeping it.
import { Worker } from "node:worker_threads";
import type { AnalysisInput, FactsText } from "../../types.js";
import type { KeptState } from "../../session.js";
import { count } from "../../work.js";
import type { RustAnalysisInput, ScopedRequest } from "./index-input.js";
import type { rustPhases } from "./index-phases.js";

type Phase = "analyze" | "analyzeScoped";
type Output<P extends Phase> = ReturnType<(typeof rustPhases)[P]>;
/** One request: the paths to forget, the facts to (re)read, the phase. */
export type ResidentRequest = {
  id: number;
  removed: string[];
  facts: FactsText[];
} & (
  | { phase: "analyze"; context: RustAnalysisInput }
  | { phase: "analyzeScoped"; context: ScopedRequest }
);
export type ResidentReply =
  | { id: number; kind: "done"; result: Output<Phase> }
  | { id: number; kind: "error"; message: string };

/** The kept worker: the paths it holds, as of its last completed request. */
type Resident = {
  worker: Worker;
  paths: ReadonlySet<string>;
  next: number;
  [Symbol.dispose](): void;
};
const NAME = "resident-worker";

function startResident(): Resident {
  const worker = new Worker(new URL("./resident-thread.js", import.meta.url));
  // A kept worker does not keep the process alive between runs.
  worker.unref();
  return {
    worker,
    paths: new Set(),
    next: 0,
    [Symbol.dispose]: () => void worker.terminate(),
  };
}

/**
 * Runs `phase` in the session's resident worker (started if none is kept,
 * or if what changed is not known), sending only the facts that may differ
 * from what it holds. `version` keys the kept worker to this module build.
 */
export async function runResident<P extends Phase>(
  kept: KeptState,
  version: string,
  input: AnalysisInput,
  phase: P,
  context: P extends "analyze" ? RustAnalysisInput : ScopedRequest,
  signal: AbortSignal,
): Promise<Output<P>> {
  signal.throwIfAborted();
  const previous = kept.get(NAME, version) as Resident | undefined;
  const reuse = previous && input.changed;
  if (previous && !reuse) previous[Symbol.dispose]();
  const resident = reuse ? previous : startResident();
  const paths = new Set(input.paths);
  const wanted = reuse
    ? input.paths.filter(
        (path) => input.changed!.has(path) || !resident.paths.has(path),
      )
    : input.paths;
  const removed = [...resident.paths].filter((path) => !paths.has(path));
  const facts = await input.readFacts(wanted);
  count("analyze.rust.residentFacts", facts.length);
  if (reuse) count("analyze.rust.residentReused");
  const id = resident.next++;
  const { files: _files, facts: _facts, ...rest } = context;
  void _files;
  void _facts;
  const request = {
    id,
    removed,
    facts,
    phase,
    context: { ...rest, files: [] },
  } as ResidentRequest;
  const { worker } = resident;
  let settle:
    | { resolve: (result: Output<P>) => void; reject: (error: Error) => void }
    | undefined;
  const onMessage = (reply: ResidentReply) => {
    if (reply.id !== id) return;
    if (reply.kind === "done") settle?.resolve(reply.result as Output<P>);
    else settle?.reject(Error(reply.message));
  };
  const onError = (error: Error) => settle?.reject(error);
  const onExit = (code: number) =>
    settle?.reject(Error(`Rust ${phase} worker exited (${code})`));
  const onAbort = () => settle?.reject(Error(`Rust ${phase} aborted`));
  try {
    const result = await new Promise<Output<P>>((resolve, reject) => {
      settle = { resolve, reject };
      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);
      signal.addEventListener("abort", onAbort, { once: true });
      worker.postMessage(request);
    });
    signal.throwIfAborted();
    // Kept for the next run (if this one completes) with what it now holds.
    resident.paths = paths;
    kept.set(NAME, version, resident);
    return result;
  } catch (error) {
    // A failed or cancelled request leaves the worker in an unknown state.
    resident[Symbol.dispose]();
    signal.throwIfAborted();
    throw error;
  } finally {
    worker.off("message", onMessage);
    worker.off("error", onError);
    worker.off("exit", onExit);
    signal.removeEventListener("abort", onAbort);
  }
}
