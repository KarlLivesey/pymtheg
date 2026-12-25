// SPDX-License-Identifier: MIT
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import type {
  AddedLink,
  LinkResolution,
  ProjectAnalysisContext,
} from "../../types.js";
import type { rustPhases } from "./index.js";

type Phases = typeof rustPhases;
type Phase = keyof Phases;
export type PhaseRequest<P extends Phase = Phase> = {
  [K in P]: { phase: K; context: Parameters<Phases[K]>[0] };
}[P] & {
  /** The context's lists arrive after the worker starts, in parts. */
  parts?: boolean;
  reportLinks?: boolean;
  /**
   * The result's `files` are sent back a page at a time before it, and the
   * result arrives without them.
   */
  pagedFiles?: true;
  /**
   * The result's decisions and added links are sent back grouped by the
   * file of the links they belong to, a page of files at a time before it,
   * and the result arrives without them.
   */
  pagedDecisions?: true;
  /** With `analyzeByTurn`: where files' own links arrive, and what wakes the
   * worker that waits for them. */
  own?: { port: MessagePort; arrived: Int32Array };
};
/** Decisions and added links of the links in one file. */
export interface DecisionGroup {
  file: string;
  resolutions: LinkResolution[];
  links: AddedLink[];
}
export type PhaseMessage =
  | { kind: "links"; done: number; total: number }
  | { kind: "done"; result: ReturnType<Phases[Phase]> }
  | { kind: "files"; files: unknown[] }
  | { kind: "decisions"; groups: DecisionGroup[] }
  /** Asks for the own links of the files from this place on. */
  | { kind: "own"; from: number }
  | { kind: "error"; message: string };
/**
 * Lists to append to the context's lists of the same names. A request's
 * input sent a part at a time is never held whole by the sending thread.
 */
export type PhasePart = Record<string, readonly unknown[]>;
export type PartMessage = { kind: "part"; part: PhasePart } | { kind: "end" };

/**
 * Own the CPU worker until it has exited, including on abort. With `parts`,
 * the request's context is sent without them and each part follows as it is
 * read, so the caller holds one part at a time.
 */
export async function runRustPhase<P extends Phase>(
  request: PhaseRequest<P>,
  signal: AbortSignal,
  parts?: AsyncIterable<PhasePart>,
  handlers?: {
    onFiles?: ((files: unknown[]) => void) | undefined;
    onDecisions?: ((groups: DecisionGroup[]) => void) | undefined;
    linkProgress?: ProjectAnalysisContext["linkProgress"];
    /** Files' own links as JSON text, a page of them from this place on. */
    ownLinks?: (from: number) => Promise<string[]>;
  },
): Promise<ReturnType<Phases[P]>> {
  signal.throwIfAborted();
  const own = handlers?.ownLinks && new MessageChannel();
  const arrived = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(new URL("./phase-worker.js", import.meta.url), {
    ...(own ? { transferList: [own.port2] } : {}),
    workerData: {
      ...request,
      ...(own ? { own: { port: own.port2, arrived } } : {}),
      parts: !!parts,
      reportLinks: !!handlers?.linkProgress,
    },
  });
  let abort!: () => void;
  try {
    const done = new Promise<ReturnType<Phases[P]>>((resolve, reject) => {
      // The rejection only settles the wait; the signal's own reason is
      // thrown below.
      abort = () => reject(new Error(`Rust ${request.phase} aborted`));
      worker.on("error", reject);
      worker.on("exit", (code) =>
        reject(Error(`Rust ${request.phase} worker exited (${code})`)),
      );
      worker.on("message", (message: PhaseMessage) => {
        if (message.kind === "done")
          resolve(message.result as ReturnType<Phases[P]>);
        else if (message.kind === "error") reject(Error(message.message));
        else {
          try {
            if (message.kind === "files") handlers?.onFiles?.(message.files);
            else if (message.kind === "decisions")
              handlers?.onDecisions?.(message.groups);
            else if (message.kind === "own")
              handlers!.ownLinks!(message.from).then((links) => {
                own!.port1.postMessage(links);
                Atomics.store(arrived, 0, 1);
                Atomics.notify(arrived, 0);
              }, reject);
            else if (!signal.aborted)
              handlers?.linkProgress?.(message.done, message.total);
          } catch (error) {
            reject(error instanceof Error ? error : Error(String(error)));
          }
        }
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    // A failure while parts are still being sent is reported by the send.
    done.catch(() => {});
    if (parts) {
      for await (const part of parts) {
        signal.throwIfAborted();
        worker.postMessage({ kind: "part", part } satisfies PartMessage);
      }
      worker.postMessage({ kind: "end" } satisfies PartMessage);
    }
    const result = await done.catch((error: unknown) => {
      signal.throwIfAborted();
      throw error;
    });
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
    own?.port1.close();
    await worker.terminate();
  }
}
