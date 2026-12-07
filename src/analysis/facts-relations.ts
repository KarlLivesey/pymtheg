// SPDX-License-Identifier: MIT
/**
 * Relations between two integer values (`n <= c.max`), held as an integer
 * fact on their difference: the fact under `relationKey(x, y)` bounds
 * `x - y`. The key names each path's root binding (its `bindingId`), so a
 * relation recorded before a value was rebound (an assignment, a loop) no
 * longer matches and is never used. Joins, feasibility and assumptions treat
 * the fact like any other.
 */
import type { Fact, Facts } from "./facts-core.js";

const prefix = "\0relation";
const root = (path: string) => path.split(".")[0]!;
const binding = (env: Facts, path: string) =>
  env.get(root(path))?.bindingId ?? "";
const relationKey = (env: Facts, x: string, y: string) =>
  prefix + JSON.stringify([x, binding(env, x), y, binding(env, y)]);

/** `[x, y]` when `terms` (name → factor) are exactly `x - y`. */
export function unitDifference(
  terms: ReadonlyMap<string, bigint>,
): [string, string] | null {
  const variables = [...terms].filter(([, factor]) => factor !== 0n);
  if (variables.length !== 2) return null;
  const [[a, fa], [b, fb]] = variables as [[string, bigint], [string, bigint]];
  return fa === 1n && fb === -1n
    ? [a, b]
    : fa === -1n && fb === 1n
      ? [b, a]
      : null;
}

/** What is known of `x - y` from a recorded relation, or null. */
export function relationRange(
  env: Facts,
  x: string,
  y: string,
): { min: bigint | null; max: bigint | null } | null {
  const forward = env.get(relationKey(env, x, y));
  if (forward?.kind === "integer") return forward;
  const backward = env.get(relationKey(env, y, x));
  if (backward?.kind !== "integer") return null;
  return {
    min: backward.max === null ? null : -backward.max,
    max: backward.min === null ? null : -backward.min,
  };
}

/** Records that `x - y` lies in [`min`, `max`] (null: unbounded). */
export function relate(
  env: Facts,
  x: string,
  y: string,
  min: bigint | null,
  max: bigint | null,
): void {
  // One orientation per pair: `y - x` is stored as `-(x - y)`.
  if (y < x) {
    relate(env, y, x, max === null ? null : -max, min === null ? null : -min);
    return;
  }
  const old = relationRange(env, x, y);
  const low = old?.min ?? null,
    high = old?.max ?? null;
  const fact: Fact = {
    kind: "integer",
    min: low === null ? min : min === null || min < low ? low : min,
    max: high === null ? max : max === null || max > high ? high : max,
  };
  env.set(relationKey(env, x, y), fact);
}

/** Each current relation of `env`: its paths and the range of `x - y`. */
export function* relations(
  env: Facts,
): Generator<{ x: string; y: string; min: bigint | null; max: bigint | null }> {
  for (const [key, fact] of env) {
    if (!key.startsWith(prefix) || fact.kind !== "integer") continue;
    const [x, bx, y, by] = JSON.parse(key.slice(prefix.length)) as string[];
    if (binding(env, x!) === bx && binding(env, y!) === by)
      yield { x: x!, y: y!, min: fact.min, max: fact.max };
  }
}

/** `for i in n` over a Nat value `n`: `i < n`, and so `i` is also below
 * each value that `n` is recorded to be at most (a guard `xs.count >= n`
 * gives `i < xs.count`). */
export function relateBelow(env: Facts, i: string, n: string): void {
  const above: [string, bigint][] = [];
  for (const r of relations(env)) {
    // n - y <= max, so i - y <= max - 1.
    if (r.x === n && r.max !== null && r.y !== i) above.push([r.y, r.max]);
    // x - n >= min, so n - x <= -min.
    if (r.y === n && r.min !== null && r.x !== i) above.push([r.x, -r.min]);
  }
  relate(env, i, n, null, -1n);
  for (const [y, max] of above) relate(env, i, y, null, max - 1n);
}

const linearPrefix = "\0linear";
/** The key of a combination `Σ factor·value` of two or more values (not a
 * unit difference), normalised so its first value's factor is positive, and
 * the sign that normalised it. Keys name each path's binding, as relations do. */
function linearKey(
  env: Facts,
  terms: ReadonlyMap<string, bigint>,
): { key: string; sign: bigint } | null {
  const variables = [...terms]
    .filter(([, factor]) => factor !== 0n)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (variables.length < 2) return null;
  const sign = variables[0]![1] > 0n ? 1n : -1n;
  const parts = variables.map(([path, factor]) => [
    path,
    binding(env, path),
    String(sign * factor),
  ]);
  return { key: linearPrefix + JSON.stringify(parts), sign };
}
/** What is known of the combination `terms` (as `h + len - buf.count`). */
export function linearRange(
  env: Facts,
  terms: ReadonlyMap<string, bigint>,
): { min: bigint | null; max: bigint | null } | null {
  const at = linearKey(env, terms);
  const known = at && env.get(at.key);
  if (known?.kind !== "integer") return null;
  return at!.sign > 0n
    ? { min: known.min, max: known.max }
    : {
        min: known.max === null ? null : -known.max,
        max: known.min === null ? null : -known.min,
      };
}
/** Records that the combination `terms` lies in [`min`, `max`]: a guard or
 * precondition over a sum (`buf.count >= h + len`) is read back by any later
 * comparison of the same values. */
export function relateLinear(
  env: Facts,
  terms: ReadonlyMap<string, bigint>,
  min: bigint | null,
  max: bigint | null,
): void {
  const at = linearKey(env, terms);
  if (!at) return;
  const old = linearRange(env, terms);
  const low = old?.min ?? null,
    high = old?.max ?? null;
  const lo = low === null ? min : min === null || min < low ? low : min,
    hi = high === null ? max : max === null || max > high ? high : max;
  env.set(at.key, {
    kind: "integer",
    min: at.sign > 0n ? lo : hi === null ? null : -hi,
    max: at.sign > 0n ? hi : lo === null ? null : -lo,
  });
}
