// SPDX-License-Identifier: MIT
/**
 * The JavaScript heap, in MiB, of the worker a graph command runs in (CLI
 * and MCP). Fixed, so whether an index finishes never depends on the
 * machine's default heap. A module's memory is bounded by its largest unit
 * (one program, one project's results as they are emitted), never by the
 * project's size, so this is sized for the largest unit measured: swc's
 * 11 MB checked-in bundle (evidence/graph-worker-heap).
 */
export const GRAPH_HEAP_MB = 8192;
