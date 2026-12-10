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
 * Set, so how deep the compilers it runs can recurse never moves with a
 * runtime's default. 4 is Node's default for a worker today: a TypeScript
 * syntax tree measured 4,750 to 5,070 deep fits in it, about 8 times the
 * module's nesting limit of 600 (nesting-limit.ts). A larger stack is not
 * free: where a thread's whole stack is committed when it starts (Windows),
 * each worker would hold the difference.
 */
export const GRAPH_STACK_MB = 4;

/** The resource limits of a graph command's worker thread. */
export const GRAPH_WORKER_LIMITS = {
  maxOldGenerationSizeMb: GRAPH_HEAP_MB,
  stackSizeMb: GRAPH_STACK_MB,
};
