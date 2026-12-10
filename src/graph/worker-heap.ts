// SPDX-License-Identifier: MIT
import { totalmem } from "node:os";
/**
 * The JavaScript heap, in MiB, of the worker a graph command runs in (CLI
 * and MCP). Fixed, so whether an index finishes never depends on the
 * machine's default heap. A module's memory is bounded by its largest unit
 * (one program, one project's results as they are emitted), never by the
 * project's size, so this is sized for the largest unit measured: swc's
 * 11 MB checked-in bundle.
 */
export const GRAPH_HEAP_MB = Math.min(
  8192,
  // A machine with less memory keeps a quarter for the system: it runs
  // the same analysis more slowly rather than swapping.
  Math.floor((totalmem() * 3) / 4 / (1024 * 1024)),
);

/**
 * The stack, in MiB, of the worker a graph command runs in (CLI and MCP).
 * Fixed, so how deep the compilers it runs can recurse never depends on a
 * default: a TypeScript syntax tree measured over 16,000 deep fits, far
 * past the module's own nesting limit (nesting-limit.ts).
 */
export const GRAPH_STACK_MB = 16;

/** The resource limits of a graph command's worker thread. */
export const GRAPH_WORKER_LIMITS = {
  maxOldGenerationSizeMb: GRAPH_HEAP_MB,
  stackSizeMb: GRAPH_STACK_MB,
};
