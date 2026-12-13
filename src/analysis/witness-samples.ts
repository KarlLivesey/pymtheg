// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { signedIntegerLiteral } from "../shared/integer-literal.js";
import type { Fact } from "./facts.js";

/** Keep the first two distinct literal keys from resolved lookups. Integer
 * input strings preserve the exact value, including for negative keys. */
export function noteLookupKey(
  lookups: Map<string, Set<string | boolean>>,
  name: string,
  expr: Expr,
) {
  const keys = lookups.get(name) ?? new Set<string | boolean>();
  if (keys.size === 2) return;
  const key =
    signedIntegerLiteral(expr)?.toString() ??
    (expr.kind === "literal" ? expr.value : null);
  if (typeof key !== "string" && typeof key !== "boolean") return;
  keys.add(key);
  lookups.set(name, keys);
}

/** The ordinary search may already succeed. Only generate these pairs if
 * it misses and the known size permits two entries. */
export function* mapPairs(
  keys: ReadonlySet<string | boolean>,
  values: unknown[],
  size: Fact | undefined,
) {
  if (
    size?.kind === "integer" &&
    ((size.min !== null && size.min > 2n) ||
      (size.max !== null && size.max < 2n) ||
      size.excluded?.includes(2n))
  )
    return;
  const [first, second] = keys;
  for (const a of values)
    for (const b of values)
      yield [
        [first, a],
        [second, b],
      ];
}

/** A map's value can be constrained independently of its key. */
export interface MapValueHints {
  owner: string;
  guards: Set<bigint>;
  targets: Set<bigint>;
  strings: Set<string>;
}

// Brackets cannot occur in a parameter name. This term is local to sampling.
export const valueSlot = (name: string) => name + "[]";

export function mapBinding(values: Map<string, MapValueHints>, owner: string) {
  const slot = valueSlot(owner);
  if (!values.has(slot))
    values.set(slot, {
      owner,
      guards: new Set(),
      targets: new Set(),
      strings: new Set(),
    });
  return {
    inputs: new Set([slot]),
    linear: { constant: 0n, terms: new Map([[slot, 1n]]) },
  };
}

const abs = (n: bigint) => (n < 0n ? -n : n);
export const numericOrder = (a: bigint, b: bigint) =>
  abs(a) === abs(b) ? (a < b ? -1 : a > b ? 1 : 0) : abs(a) < abs(b) ? -1 : 1;

/** Zero is already sampled. When both a guard and the call constrain a
 * value, reserve a sample for each before trying other boundaries. */
export function mapValueNumbers(
  hints: MapValueHints | undefined,
  contract: Set<bigint>,
) {
  const targets = [...(hints?.targets.size ? hints.targets : contract)].sort(
    numericOrder,
  );
  const guards = [...(hints?.guards ?? [])].sort(numericOrder);
  const guard = guards.find((n) => n !== 0n);
  const outside = (n: bigint) => n + (n > 0n ? 1n : -1n);
  const samples = targets.flatMap((n) =>
    n === 0n ? [-1n, 1n] : [n, outside(n)],
  );
  if (guard === undefined) return samples;
  if (!hints?.targets.size)
    return [guard, outside(guard), ...guards, ...samples];
  const target = targets[0]!;
  const other = target === 0n ? (guard > 0n ? -1n : 1n) : outside(target);
  return [guard, other, ...samples, ...guards];
}
