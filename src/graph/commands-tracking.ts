// SPDX-License-Identifier: MIT
// What the graph command wraps around module calls and store reads: C-48
// call announcements, cancellation checkpoints and progress.
import type { GraphExecutionOptions } from "./commands.js";
import { languageRegistry, type LanguageRegistry } from "./registry.js";
import { awaitingModuleCall } from "./sections.js";
import type { ToolchainRequest } from "./types.js";

/** A property read through a store proxy that can be called as a method. */
export const isMethod = (
  value: unknown,
): value is (...args: unknown[]) => unknown => typeof value === "function";

export type ModuleCall = <T>(call: () => T | Promise<T>) => Promise<T>;

/**
 * A module's or a toolchain's call (C-48): "inside" while the call itself
 * runs, "awaiting" while the promise it returned is awaited.
 */
export function moduleCaller(
  signal: AbortSignal,
  onModuleCall: GraphExecutionOptions["onModuleCall"],
): ModuleCall {
  return async <T>(call: () => T | Promise<T>): Promise<T> => {
    onModuleCall?.(true);
    let pending: T | Promise<T>;
    try {
      signal.throwIfAborted();
      pending = call();
    } catch (error) {
      onModuleCall?.(false);
      throw error;
    }
    onModuleCall?.("awaiting");
    // C-50: a synchronous stretch the module runs while awaited
    // (`synchronousStretch`) is announced as inside the call again.
    const removeListener = awaitingModuleCall(onModuleCall);
    try {
      return await pending;
    } finally {
      removeListener();
      onModuleCall?.(false);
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
  parseTotal: number,
  comparedFiles: () => number,
  rustRefresh: () => ToolchainRequest["rustRefresh"],
): LanguageRegistry {
  let parsed = 0;
  function linkProgress(
    module: string,
    phase: "check-links" | "resolve-links",
  ) {
    if (!progress) return;
    return (done: number, total: number) => {
      progress({ phase, module, done, total });
      signal.throwIfAborted();
    };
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
                  total: parseTotal,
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
            parseMany: async function* (
              sources: Parameters<NonNullable<typeof module.parseMany>>[0],
            ) {
              signal.throwIfAborted();
              const outcomes = module.parseMany!(sources, signal)[
                Symbol.asyncIterator
              ]();
              try {
                for (const source of sources) {
                  const next = await inModule(() => outcomes.next());
                  if (next.done) break;
                  progress?.({
                    phase: "parse",
                    done: ++parsed,
                    total: parseTotal,
                    path: source.path,
                    module: module.id,
                  });
                  yield next.value;
                  signal.throwIfAborted();
                }
              } finally {
                await outcomes.return?.();
              }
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
                progress?.({
                  phase: "analyze",
                  done,
                  total,
                  ...(path === undefined ? {} : { path }),
                  module: module.id,
                });
              report(0);
              // A module that reports per-file progress moves the count on.
              let analyzed = 0;
              context = {
                ...context,
                progress: (path) => report(Math.min(++analyzed, total), path),
                linkProgress: linkProgress(module.id, "check-links"),
              };
              const result = await inModule(() => {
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
              report(total);
              return result;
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
