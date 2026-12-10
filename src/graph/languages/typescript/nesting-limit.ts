// SPDX-License-Identifier: MIT
/**
 * A nesting limit counted by this module, so that a deeply nested file has
 * the same outcome on every run. The TypeScript parser, binder and checker
 * recurse on nesting; where the engine's stack runs out depends on how the
 * engine compiled the frames on the way, which varies from run to run, so
 * an outcome decided by running out of stack is not reproducible.
 *
 * Every parse of a file goes through `parseWithinLimit`: a syntax tree
 * deeper than `TREE_LIMIT`, walked without recursion straight after the
 * parse, fails the file before anything else reads it, and so does a parse
 * that runs out of stack. Both give one fixed reason, so the outcome is the
 * same whichever happens: the parser ran out of stack only past 250 nested
 * brackets, a tree deeper than 755, already past the limit.
 *
 * The limit leaves a margin under the capacity measured on the smallest
 * stack this index runs the compiler on (a process's main thread, default
 * size), in the interpreter and with optimized code alike: the binder and
 * checker read trees 806 deep and ran out of stack at 1,206 (a margin of
 * about 1.34 times under 806). It stays above
 * real bundled libraries (d3 and three.js builds nest 555 to 569 deep);
 * what passes it are stress tests of compilers.
 */
import type ts from "typescript";
import { compiler } from "./compiler.js";

/**
 * Depth of the syntax tree past which a file fails (see above). A parse
 * out of stack meets the limit only on the default stack or a larger one.
 */
export const TREE_LIMIT = 600;

/** The reason a file nested past the limit fails. */
export const NESTING_FAILURE = `This file nests its syntax past this index's nesting limit of ${TREE_LIMIT}, so its outcome is the same on every run`;

/** Whether a failure is the nesting limit's (a property of the file's text). */
export const isNestingFailure = (message: string) =>
  message === NESTING_FAILURE;

/** The engine ran out of stack (V8's own message for it). */
export const isStackLimit = (error: unknown) =>
  error instanceof RangeError &&
  error.message.includes("Maximum call stack size exceeded");

/** Thrown where a caller has no failure to record but its own error. */
export class NestingLimit extends Error {
  constructor() {
    super(NESTING_FAILURE);
  }
}

/**
 * The depth of `source`'s syntax tree, as the binder walks it (with the
 * JSDoc attached to nodes), walked with a stack of its own rather than by
 * recursion; counting stops past `TREE_LIMIT`.
 */
export function treeDepth(source: ts.SourceFile): number {
  let deepest = 0;
  const pending: [ts.Node, number][] = [[source, 1]];
  const add = (node: ts.Node, depth: number) => {
    pending.push([node, depth]);
  };
  while (pending.length) {
    const [node, depth] = pending.pop()!;
    if (depth > deepest) {
      deepest = depth;
      if (deepest > TREE_LIMIT) return deepest;
    }
    for (const doc of (node as { jsDoc?: readonly ts.Node[] }).jsDoc ?? [])
      add(doc, depth + 1);
    compiler().forEachChild(node, (child) => add(child, depth + 1));
  }
  return deepest;
}

/**
 * Parses `text`, or fails it with `NESTING_FAILURE` when its tree is
 * deeper than the limit or the parse runs out of stack. Anything else the
 * parser throws is thrown.
 */
export function parseWithinLimit(
  ...args: Parameters<typeof ts.createSourceFile>
): { source: ts.SourceFile } | { failure: string } {
  let source: ts.SourceFile;
  try {
    source = compiler().createSourceFile(...args);
  } catch (error) {
    if (isStackLimit(error)) return { failure: NESTING_FAILURE };
    throw error;
  }
  return treeDepth(source) > TREE_LIMIT
    ? { failure: NESTING_FAILURE }
    : { source };
}

/** As `parseWithinLimit`, throwing `NestingLimit` past the limit. */
export function parsedWithinLimit(
  ...args: Parameters<typeof ts.createSourceFile>
): ts.SourceFile {
  const parsed = parseWithinLimit(...args);
  if ("failure" in parsed) throw new NestingLimit();
  return parsed.source;
}
