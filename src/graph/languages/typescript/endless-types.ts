// SPDX-License-Identifier: MIT
// Questions the compiler gives up on after making five million types: types
// without an end, or nearly (TS2589). Each takes about ten seconds, and what
// it made, a gigabyte or more, stays with the checker for as long as that is
// kept. Found on a library whose published types meet those of its source.
import ts from "typescript";

/** The compiler's own limit for one question, which nothing can set. */
const COMPILER_GIVES_UP = 5_000_000;
/** Tests only: another limit, as reaching this one takes ten seconds. */
export const endlessTesting = { givesUp: COMPILER_GIVES_UP };
/** How many a file may ask: one can stand alone, with a second there are more
 * of its kind, and each would cost as much. */
const MOST_IN_A_FILE = 2;

/** Files left with such a question, in all programs so far. */
export const endlessTypes = { files: 0 };

export interface TypesAsked {
  /** Runs `ask`, and notes it where the compiler gave up on it. */
  readonly watch: <T>(ask: () => T) => T;
  /** Whether no more is asked about the types of a node in this file. */
  readonly isLeft: (node: ts.Node) => boolean;
  /** Whether the compiler gave up on any. */
  readonly any: () => boolean;
}
export function typesAsked(checker: ts.TypeChecker): TypesAsked {
  const { getInstantiationCount: made } = checker as unknown as {
    getInstantiationCount: () => number;
  };
  let givenUp = 0;
  return {
    watch(ask) {
      const before = made();
      try {
        return ask();
      } finally {
        if (made() - before >= endlessTesting.givesUp && ++givenUp === 1)
          endlessTypes.files++;
      }
    },
    // A name alone is found by its scope: only these ask for a type.
    isLeft: (node) =>
      givenUp >= MOST_IN_A_FILE &&
      (ts.isCallOrNewExpression(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isTaggedTemplateExpression(node)),
    any: () => givenUp > 0,
  };
}
