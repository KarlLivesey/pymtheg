// SPDX-License-Identifier: MIT
/** Go version strings: module graph pruning and semantic version order. */

/** A `go` directive of 1.`minor` or later. */
function atLeast(go: string | undefined, minor: number): boolean {
  const match = /^1\.(\d+)(?:\.\d+)?(?:rc\d+|beta\d+)?$|^(\d+)\./.exec(
    go ?? "",
  );
  if (!match) return false;
  if (match[2] !== undefined) return Number(match[2]) > 1;
  return Number(match[1]) >= minor;
}

/** A `go` directive of 1.17 or later (module graph pruning). */
export const prunedGraph = (go: string | undefined) => atLeast(go, 17);

/** A `go` directive of 1.14 or later (vendor mode by default, with vendor/modules.txt). */
export const vendorsByDefault = (go: string | undefined) => atLeast(go, 14);

/** Semantic version parts, or undefined when not a `vMAJOR.MINOR.PATCH[-pre][+build]` version. */
export function parseVersion(
  version: string,
): { numbers: number[]; pre: string } | undefined {
  const match =
    /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      version,
    );
  if (!match) return undefined;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ?? "",
  };
}
/** Semantic version order (pre-releases before their release; build metadata ignored). */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)!;
  const right = parseVersion(b)!;
  for (let index = 0; index < 3; index++)
    if (left.numbers[index] !== right.numbers[index])
      return left.numbers[index]! - right.numbers[index]!;
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const leftParts = left.pre.split(".");
  const rightParts = right.pre.split(".");
  for (
    let index = 0;
    index < Math.max(leftParts.length, rightParts.length);
    index++
  ) {
    const x = leftParts[index];
    const y = rightParts[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn && Number(x) !== Number(y)) return Number(x) - Number(y);
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
