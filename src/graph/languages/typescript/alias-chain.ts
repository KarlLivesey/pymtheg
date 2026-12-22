// SPDX-License-Identifier: MIT
import ts from "typescript";
import { bindingSpecifier } from "./symbols.js";

/**
 * A symbol and the aliases it resolves through, as the compiler resolves
 * them, plus at each binding the bound module's `export =` symbol (the
 * compiler's own step goes straight through it to the final target).
 */
export function aliasChain(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
): ts.Symbol[] {
  const chain: ts.Symbol[] = [];
  let current: ts.Symbol | undefined = symbol;
  for (let steps = 0; current && steps < 64; steps++) {
    chain.push(current);
    if (!(current.flags & ts.SymbolFlags.Alias)) break;
    const specifier = bindingSpecifier(current);
    const equals =
      specifier &&
      answered(() => checker.getSymbolAtLocation(specifier))?.exports?.get(
        "export=" as ts.__String,
      );
    if (equals && !chain.includes(equals))
      for (const alias of aliasChain(checker, equals))
        if (!chain.includes(alias)) chain.push(alias);
    const from: ts.Symbol = current;
    const next = answered(() => checker.getImmediateAliasedSymbol(from));
    if (!next || next === current || chain.includes(next)) break;
    current = next;
  }
  return chain;
}

/** A compiler exception is no answer; a stack overflow is the caller's (C-47). */
function answered<T>(ask: () => T): T | undefined {
  try {
    return ask();
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return undefined;
  }
}
