// SPDX-License-Identifier: MIT
/**
 * A symbol's code. Its range is its declaration, or, for an item a macro
 * makes, the name written in the call (where search and outlines point): the
 * code is then the whole call, for every item it names (`data.codeRange`).
 */
import type { GraphSymbol, SourceRange } from "./types.js";

export function codeRange({
  data,
  range,
}: Pick<GraphSymbol, "data" | "range">): SourceRange {
  const code = (data as { codeRange?: SourceRange } | null | undefined)
    ?.codeRange;
  return code ?? range;
}

/**
 * Whether a macro call makes the symbol. What the call is written in covers
 * its text, and has such symbols only while a toolchain gives them: a stored
 * fingerprint of that code must not count them.
 */
export const madeByCall = (symbol: Pick<GraphSymbol, "data" | "range">) =>
  codeRange(symbol) !== symbol.range;

/**
 * The lines to show of a symbol's code, at most `most` of them: from the
 * start of a call, or from the name's line when it lies further down.
 */
export function codeLines(
  symbol: Pick<GraphSymbol, "data" | "range">,
  lineAt: (offset: number) => number,
  most: number,
): { first: number; last: number } {
  const { start, end } = codeRange(symbol);
  const name = lineAt(symbol.range.start);
  const first = lineAt(start);
  return {
    first: name - first < most ? first : name,
    last: lineAt(Math.max(start, end - 1)),
  };
}
