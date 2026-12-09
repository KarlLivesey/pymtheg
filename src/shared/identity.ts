// SPDX-License-Identifier: MIT
import { createHash, hash as oneShot } from "node:crypto";
export { identity } from "./identity-values.js";
/** SHA-256 of a text, as hex. The one-shot form gives the same digest for
 * less work. */
export const hash = (s: string): string => oneShot("sha256", s, "hex");
/** SHA-256 of the parts, each followed by a NUL byte, as hex. */
export const hashParts = (...parts: (string | Uint8Array)[]): string =>
  hashPartsOf(parts);
/** `hashParts` of a list of any length: spreading a long list into a call
 * overflows the stack (a design folder of 60,000 files did). */
export const hashPartsOf = (parts: Iterable<string | Uint8Array>): string => {
  const digest = createHash("sha256");
  for (const part of parts) digest.update(part).update("\u0000");
  return digest.digest("hex");
};
/** `hashPartsOf` of each pair's two parts in turn (a folder's paths and
 * digests), fed as they come rather than flattened first. */
export const hashPairsOf = (
  pairs: Iterable<readonly [string, string]>,
): string => {
  const digest = createHash("sha256");
  for (const [a, b] of pairs)
    digest.update(a).update("\u0000").update(b).update("\u0000");
  return digest.digest("hex");
};
export const json = (v: unknown): string =>
  JSON.stringify(
    v,
    (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x),
    2,
  ) + "\n";
export interface Span {
  file: string;
  start: number;
  end: number;
}
export interface Finding {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  span: Span;
  related: Span[];
  path: string[];
}
export function finding(
  code: string,
  message: string,
  span: Span,
  severity: Finding["severity"] = "error",
  related: Span[] = [],
  path: string[] = [],
): Finding {
  const seen = new Set<string>();
  return {
    code,
    message,
    span,
    severity,
    related: related.filter((location) => {
      const key = JSON.stringify([location.file, location.start, location.end]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
    path,
  };
}
export function assertNever(x: never): never {
  throw new Error(`Unhandled variant ${String(x)}`);
}
