// SPDX-License-Identifier: MIT
/** Keep pairs in input order, including duplicates. Only the interpreter
 * knows when two keys are equal after decoding. */
export function mapInputEntries(
  raw: unknown,
  stringKeys: boolean,
): [unknown, unknown][] | undefined {
  if (Array.isArray(raw))
    return raw.every(
      (item): item is [unknown, unknown] =>
        Array.isArray(item) && item.length === 2,
    )
      ? raw
      : undefined;
  if (stringKeys && raw && typeof raw === "object") return Object.entries(raw);
  return undefined;
}
