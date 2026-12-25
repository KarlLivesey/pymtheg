// SPDX-License-Identifier: MIT
// Large analyses of different languages running at the same time. No module
// reads another's results, so each starts when its own input is ready; what
// each reports and stores still waits for its turn in the registry's order
// (`analyzeModule`), so a run's rows and report are those of one analysis
// after the other.
import { analyzeModule, type AnalysisRun } from "./indexer-analyze.js";
import { heldModuleSize } from "./indexer-staging.js";
import type { LanguageModule } from "./types.js";
import { usableMemory } from "./usable-memory.js";
import { count } from "./work.js";
import { GRAPH_HEAP_MB } from "./worker-heap.js";

/** A module with fewer files to analyse is done too soon to be worth it. */
const MIN_FILES = 250;
const HEAP_BYTES = GRAPH_HEAP_MB * 1024 * 1024;

/**
 * What this process may use, or, in tests only, room for so many graph heaps,
 * and under a limit of so many if one follows (`8:1`), with no floor on the
 * files: a small project then overlaps, or not, on any machine. A heap is less
 * on a small one (worker-heap.ts).
 */
function limits(): { minFiles: number; available: number } {
  const test = process.env.PYMTHEG_TEST_OVERLAP_HEAPS;
  if (process.env.PYMTHEG_TEST !== "1" || !test)
    return { minFiles: MIN_FILES, available: usableMemory() };
  const [free = 0, limit = 0] = test
    .split(":")
    .map((heaps) => Number(heaps) * HEAP_BYTES);
  return {
    minFiles: 1,
    available: usableMemory({ free: [free], limits: [{ limit, used: 0 }] }),
  };
}

/** The analyses of one run that overlap, and those started. */
export interface Overlap {
  readonly run: AnalysisRun;
  readonly modules: ReadonlySet<LanguageModule>;
  readonly reservedMemory: number;
  /** Ends the analyses still running when the run itself fails. */
  readonly stop: AbortController;
  readonly signal: AbortSignal;
  readonly started: Map<
    LanguageModule,
    {
      takeTurn: () => void;
      refuse: (reason: unknown) => void;
      done: Promise<void>;
    }
  >;
}

/**
 * The analyses of this run that may overlap, if any: at least two modules
 * that analyse apart from this thread (`analyzesApart`), each over many
 * files, with no earlier analysis to reuse (so an edit's run is as before)
 * and no toolchain route (whose tools' memory has no bound here). The memory
 * available must hold a full graph heap for each: the most one analysis, or
 * one TypeScript worker alone, may use. Otherwise they run one at a time.
 */
export function openOverlap(
  run: AnalysisRun,
  modules: readonly LanguageModule[],
): Overlap | undefined {
  const { signal, toolchains } = run.options;
  const { minFiles, available } = limits();
  // Without a signal a module may analyse in this thread.
  if (!signal) return;
  const large = modules.filter(
    (module) =>
      module.analyzesApart &&
      !run.reusing.has(module.id) &&
      !toolchains?.[module.id] &&
      heldModuleSize(run.staging, module.id).files >= minFiles,
  );
  if (large.length < 2) return;
  if (available < large.length * HEAP_BYTES) {
    count("index.overlap.memory");
    return;
  }
  count("index.overlap.modules", large.length);
  const stop = new AbortController();
  const either = AbortSignal.any([signal, stop.signal]);
  // The command's own check also reads a cancel its thread has not been
  // told of yet (graph-worker.ts), so it is asked first.
  const check = either.throwIfAborted.bind(either);
  either.throwIfAborted = () => {
    signal.throwIfAborted();
    check();
  };
  return {
    run: { ...run, options: { ...run.options, signal: either } },
    modules: new Set(large),
    reservedMemory: (large.length - 1) * HEAP_BYTES,
    stop,
    signal: either,
    started: new Map(),
  };
}

/** Starts the overlapping analyses `which` picks and that have not started. */
export function startAnalyses(
  overlap: Overlap,
  which: (module: LanguageModule) => boolean = () => true,
): void {
  for (const module of overlap.modules) {
    if (overlap.started.has(module) || !which(module)) continue;
    let takeTurn!: () => void;
    let refuse!: (reason: unknown) => void;
    const turn = new Promise<void>((resolve, reject) => {
      takeTurn = resolve;
      refuse = reject;
    });
    const done = analyzeModule(overlap.run, module, {
      turn,
      reservedMemory: overlap.reservedMemory,
    });
    // Each failure is thrown where the run takes the module's turn; these
    // only keep one that comes earlier from counting as unhandled.
    done.catch(() => {});
    turn.catch(() => {});
    overlap.started.set(module, { takeTurn, refuse, done });
  }
}

/** `module`'s turn: its results are stored once it has them. */
export async function finishAnalysis(
  overlap: Overlap,
  module: LanguageModule,
): Promise<void> {
  startAnalyses(overlap);
  const started = overlap.started.get(module)!;
  started.takeTurn();
  await started.done;
}

/**
 * Ends every analysis not finished, and waits until each has let go of its
 * worker, its processes and the staging. Does nothing after a whole run.
 */
export async function closeOverlap(overlap: Overlap): Promise<void> {
  overlap.stop.abort(Error("The index run ended"));
  for (const { refuse } of overlap.started.values())
    refuse(overlap.signal.reason);
  await Promise.allSettled(
    [...overlap.started.values()].map(({ done }) => done),
  );
}
