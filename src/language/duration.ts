// SPDX-License-Identifier: MIT
// Times as a design writes them: `30min`. No Node API, as Studio reads it too.
const unitMs: Record<string, bigint> = {
  ms: 1n,
  s: 1000n,
  min: 60_000n,
  h: 3_600_000n,
  d: 86_400_000n,
};
/** A duration in the largest unit that divides it, as written in source. */
export function formatDuration(ms: bigint): string {
  for (const [unit, size] of Object.entries(unitMs).reverse())
    if (ms !== 0n && size > 1n && ms % size === 0n)
      return `${ms / size}${unit}`;
  return `${ms}ms`;
}
/** Milliseconds of a duration token such as `30min`. */
export function durationMs(text: string): bigint {
  const [, digits, unit] = /^([0-9]+)([a-z]+)$/.exec(text)!;
  return BigInt(digits!) * unitMs[unit!]!;
}
