// SPDX-License-Identifier: MIT
// What the graph command wraps around module calls and store reads: C-48
// call announcements, cancellation checkpoints and progress.
import type { GraphExecutionOptions, GraphProgress } from "./commands.js";
import { languageRegistry, type LanguageRegistry } from "./registry.js";
import { awaitingModuleCall } from "./sections.js";
import type { ParseOutcome, SourceInput, ToolchainRequest } from "./types.js";

/** A property read through a store proxy that can be called as a method. */
export const isMethod = (
  value: unknown,
): value is (...args: unknown[]) => unknown => typeof value === "function";

export type ModuleCall = <T>(call: () => T | Promise<T>) => Promise<T>;

/**
 * A module's or a toolchain's call (C-48): "inside" while the call itself
 * runs, "awaiting" while a promise one returned is awaited.
 */
export function moduleCaller(
  signal: AbortSignal,
  onModuleCall: GraphExecutionOptions["onModuleCall"],
): ModuleCall {
  // Calls may overlap (indexer-overlap.ts): while any promise is awaited, a
  // call that ends leaves the thread awaiting, and the listener installed.
  let awaited = 0;
  let removeListener: (() => void) | undefined;
  const ended = () => onModuleCall?.(awaited > 0 ? "awaiting" : false);
  return async <T>(call: () => T | Promise<T>): Promise<T> => {
    onModuleCall?.(true);
    let pending: T | Promise<T>;
    try {
      signal.throwIfAborted();
      pending = call();
    } catch (error) {
      ended();
      throw error;
    }
    onModuleCall?.("awaiting");
    // C-50: a synchronous stretch the module runs while awaited
    // (`synchronousStretch`) is announced as inside the call again.
    if (awaited++ === 0) removeListener = awaitingModuleCall(onModuleCall);
    try {
      return await pending;
    } finally {
      if (--awaited === 0) removeListener?.();
      ended();
    }
  };
}

/**
 * The registry's modules with each phase call checked for cancellation,
 * announced (C-48) and reported as progress. The Rust analysis takes the
 * run's refresh mode, read when the analysis is called.
 */
export function trackedRegistry(
  registry: LanguageRegistry,
  signal: AbortSignal,
  inModule: ModuleCall,
  progress: GraphExecutionOptions["progress"],
  parseTotal: () => number,
  comparedFiles: () => number,
  rustRefresh: () => ToolchainRequest["rustRefresh"],
  pass: ToolchainRequest["pass"],
): LanguageRegistry {
  let parsed = 0;
  /**
   * What each analysis still running last reported, by module. When one
   * ends beside another, the other's is said again, so the latest progress
   * always names work that is still going on.
   */
  const analysing = new Map<string, GraphProgress>();
  const analysisProgress = (report: GraphProgress & { module: string }) => {
    analysing.set(report.module, report);
    progress?.(report);
  };
  const analysisEnded = (module: string) => {
    analysing.delete(module);
    const other = [...analysing.values()].at(-1);
    if (other) progress?.(other);
  };
  function linkProgress(
    module: string,
    phase: "check-links" | "resolve-links",
  ) {
    if (!progress) return;
    return (done: number, total: number) => {
      if (phase === "check-links")
        analysisProgress({ phase, module, done, total });
      else progress({ phase, module, done, total });
      signal.throwIfAborted();
    };
  }
  async function* parsedTogether(
    module: string,
    sources: readonly SourceInput[],
    batch: AsyncIterable<ParseOutcome>,
  ) {
    const outcomes = batch[Symbol.asyncIterator]();
    try {
      for (const source of sources) {
        const next = await inModule(() => outcomes.next());
        if (next.done) break;
        progress?.({
          phase: "parse",
          done: ++parsed,
          total: parseTotal(),
          path: source.path,
          module,
        });
        yield next.value;
        signal.throwIfAborted();
      }
    } finally {
      await outcomes.return?.();
    }
  }
  return languageRegistry(
    registry.modules.map((module) => ({
      ...module,
      ...(module.parse
        ? {
            parse: async (
              source: Parameters<NonNullable<typeof module.parse>>[0],
            ) => {
              signal.throwIfAborted();
              try {
                return await inModule(() => module.parse!(source));
              } finally {
                progress?.({
                  phase: "parse",
                  done: ++parsed,
                  total: parseTotal(),
                  path: source.path,
                  module: module.id,
                });
              }
            },
          }
        : {}),
      // Checked, announced and reported per file, as `parse` is.
      ...(module.parseMany
        ? {
            parseMany: (
              sources: Parameters<NonNullable<typeof module.parseMany>>[0],
            ) => {
              signal.throwIfAborted();
              const batch = module.parseMany!(sources, signal);
              return batch && parsedTogether(module.id, sources, batch);
            },
          }
        : {}),
      ...(module.analyze
        ? {
            analyze: async (
              context: Parameters<NonNullable<typeof module.analyze>>[0],
            ) => {
              signal.throwIfAborted();
              // A module that reads its files by path has none in `files`.
              const total =
                context.files.length || (context.input?.paths.length ?? 0);
              // A module with no files in this project reports nothing.
              const report = (done: number, path?: string) =>
                total &&
                analysisProgress({
                  phase: "analyze",
                  done,
                  total,
                  ...(path === undefined ? {} : { path }),
                  module: module.id,
                });
              report(0);
              // A module that reports per-file progress moves the count on.
              let analyzed = 0;
              const noted = context.notice;
              context = {
                ...context,
                progress: (path) => report(Math.min(++analyzed, total), path),
                linkProgress: linkProgress(module.id, "check-links"),
                // Said now too: a run that is ended gives no result.
                notice: (notice) => {
                  noted?.(notice);
                  analysisProgress({
                    phase: "notice",
                    done: 0,
                    total: 0,
                    path: notice.message,
                    module: module.id,
                  });
                },
              };
              if (context.toolchain && pass)
                context = {
                  ...context,
                  toolchain: { ...context.toolchain, pass },
                };
              const analysed = inModule(() => {
                const refresh = rustRefresh();
                // Source first with no toolchain record to clear (MCP's
                // runs) keeps the scoped path open.
                if (
                  module.id !== "rust" ||
                  !refresh ||
                  (!context.toolchain && refresh.mode === "source-first")
                )
                  return module.analyze!(context);
                if (context.toolchain)
                  return module.analyze!({
                    ...context,
                    toolchain: { ...context.toolchain, rustRefresh: refresh },
                  });
                // When trust or settings turn the route off, even an
                // edit eligible for scoped analysis must clear every
                // Rust toolchain record.
                const { previousFiles: _previous, ...full } = context;
                void _previous;
                return module.analyze!(full);
              });
              try {
                const result = await analysed;
                report(total);
                return result;
              } finally {
                analysisEnded(module.id);
              }
            },
          }
        : {}),
      ...(module.resolve
        ? {
            resolve: async (
              context: Parameters<NonNullable<typeof module.resolve>>[0],
            ) => {
              signal.throwIfAborted();
              // A resolver can read by page or use only links and symbols.
              // The comparison pass has already counted the project's files.
              const total = context.files.length || comparedFiles();
              const report = (done: number) =>
                total &&
                progress?.({
                  phase: "resolve",
                  done,
                  total,
                  module: module.id,
                });
              report(0);
              const links = context.resolutionFiles
                ? undefined
                : linkProgress(module.id, "resolve-links");
              const result = await inModule(() =>
                module.resolve!(context, links),
              );
              report(total);
              return result;
            },
          }
        : {}),
    })),
  );
}
