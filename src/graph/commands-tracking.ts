// SPDX-License-Identifier: MIT
// What the graph command wraps around module calls and store reads: C-48
// call announcements, cancellation checkpoints and progress.
import type { GraphExecutionOptions } from "./commands.js";
import { LanguageRegistry } from "./registry.js";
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
  rustRefresh: () => ToolchainRequest["rustRefresh"],
): LanguageRegistry {
  let parsed = 0;
  return new LanguageRegistry(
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
      ...(module.analyze
        ? {
            analyze: async (
              context: Parameters<NonNullable<typeof module.analyze>>[0],
            ) => {
              signal.throwIfAborted();
              progress?.({
                phase: "analyze",
                done: 0,
                total: context.files.length,
                module: module.id,
              });
              const result = await inModule(() => {
                const refresh = rustRefresh();
                if (module.id !== "rust" || !refresh)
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
              progress?.({
                phase: "analyze",
                done: context.files.length,
                total: context.files.length,
                module: module.id,
              });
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
              progress?.({
                phase: "resolve",
                done: 0,
                total: context.files.length,
                module: module.id,
              });
              const result = await inModule(() => module.resolve!(context));
              progress?.({
                phase: "resolve",
                done: context.files.length,
                total: context.files.length,
                module: module.id,
              });
              return result;
            },
          }
        : {}),
    })),
  );
}

/**
 * C-48 review: every store read of a query is a checkpoint, so a cancel
 * during query evaluation is acted on at the next read.
 */
export function checkpointedStore<T extends object>(
  reading: T,
  signal: AbortSignal,
): T {
  return new Proxy(reading, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (!isMethod(value)) return value;
      return (...args: unknown[]) => {
        signal.throwIfAborted();
        return value.apply(target, args);
      };
    },
  });
}
