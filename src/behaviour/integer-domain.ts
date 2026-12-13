// SPDX-License-Identifier: MIT
/** Studio and the flow engine can enumerate the same number of values as
 * Nat with a bound of 1000. Only the count needs to fit a JS number. */
export function integerDomain(
  type: "Int" | "Nat",
  range: { min: bigint | string; max: bigint | string } | undefined,
  bound: bigint | string | undefined,
) {
  if (!range && type === "Int") return;
  const min = range ? BigInt(range.min) : 0n;
  const limit = bound === undefined ? undefined : BigInt(bound);
  const max = range ? BigInt(range.max) : limit;
  if (max === undefined) return;
  const last = limit !== undefined && limit < max ? limit : max;
  const count = last - min + 1n;
  if (count > 1001n) return;
  return { min, length: count > 0n ? Number(count) : 0 };
}
