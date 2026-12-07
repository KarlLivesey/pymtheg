// SPDX-License-Identifier: MIT
/** Code-unit ordering for identities and wire formats; independent of host locale. */
export const compareText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * JSON with every object's keys sorted (recursively; array order kept), so
 * two key orders of one value give the same text: for structural equality
 * and content hashes.
 */
export const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => compareText(a, b)),
        )
      : v,
  );
