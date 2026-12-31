// SPDX-License-Identifier: MIT
// Questions the compiler gives up on after making five million types: types
// without an end, or nearly (TS2589). Each takes about ten seconds, and what
// it made, a gigabyte or more, stays with the checker for as long as that is
// kept. Found on a library whose published types meet those of its source.
// One that is as dear and has an answer is none of them.
import ts from "typescript";
import { watchMessage } from "./flow-limit.js";

/** The compiler's own limit for one expression, which nothing can set. It
 * gives up at a depth too, which costs nothing: only both together count. */
const COMPILER_GIVES_UP = 5_000_000;
/** Tests only: another limit, as reaching this one takes ten seconds. */
export const endlessTesting = { givesUp: COMPILER_GIVES_UP };
/** How many a file may ask: one can stand alone, with a second there are more
 * of its kind, and each would cost as much. */
const MOST_IN_A_FILE = 2;

/** How often any checker said that it gives up. */
let said = 0;
const KEY = "Type_instantiation_is_excessively_deep_and_possibly_infinite";
if (!watchMessage(KEY, () => void said++))
  throw Error(`The pinned TypeScript compiler has no message ${KEY}`);

/** Files left with such a question, in all programs so far. */
export const endlessTypes = { files: 0 };

export interface TypesAsked {
  /** Runs `ask` about `node`, and notes it where the compiler gave up. */
  readonly watch: <T>(node: ts.Node, ask: () => T) => T;
  /** Whether the type of a node is not asked for any more: it stands after
   * the last question that this file may ask in vain. */
  readonly isLeft: (node: ts.Node) => boolean;
  /** Whether the compiler gave up on any. */
  readonly any: () => boolean;
}
export function typesAsked(checker: ts.TypeChecker): TypesAsked {
  const { getInstantiationCount: made } = checker as unknown as {
    getInstantiationCount: () => number;
  };
  let givenUp = 0;
  let end = Infinity;
  return {
    watch(node, ask) {
      const [before, saidBefore] = [made(), said];
      try {
        return ask();
      } finally {
        if (said !== saidBefore && made() - before >= endlessTesting.givesUp) {
          if (++givenUp === 1) endlessTypes.files++;
          if (givenUp === MOST_IN_A_FILE) end = node.pos;
        }
      }
    },
    // A name alone is found by its scope: only these ask for a type.
    isLeft: (node) =>
      node.pos > end &&
      (ts.isCallOrNewExpression(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isTaggedTemplateExpression(node)),
    any: () => givenUp > 0,
  };
}
