// SPDX-License-Identifier: MIT
/**
 * C-50: the memory a CLI graph worker shares with its coordinator (see
 * graph-worker.ts). Kept apart from the worker's protocol so the
 * coordinator, on the CLI's main thread, does not load the graph commands
 * and their language modules, which only the worker runs.
 */
/** Indexes into the shared control memory. */
export const CONTROL = { cancel: 0, section: 1 } as const;
export const controlLength = 2;
/** Section values: in the graph command itself, or inside a module's call. */
export const SECTION = { core: 0, module: 1 } as const;
