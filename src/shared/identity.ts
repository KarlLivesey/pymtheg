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
/** What a finding is about, as data: what a person reads is made of it
 * (reporting/explain-about.ts). The message is for agents and other tools and
 * is never taken apart for its names. */
export type FindingAbout =
  | {
      kind: "repeated-call";
      calls: string;
      /** How often it stands there with the same input. */
      places: number;
      /** It stands in a loop, which goes round so often at most, where that is
       * known. */
      loop?: { atMost?: number };
      /** What it is given and what it reads stay the same. */
      isSame: boolean;
    }
  | {
      kind: "broken-rule";
      rule: string;
      /** What happened before, the last one last, and whether no way there is
       * shorter. */
      events: string[];
      isShortest: boolean;
      /** What the rule speaks of, as it is then. */
      then: { name: string; value: string | boolean }[];
    }
  | {
      kind: "not-tried";
      name: string;
      /** The operation that works outside of the design, a kind of statement,
       * or the reason in words. */
      because:
        | { operation: string }
        | { statement: string }
        | { reason: string };
    };
export interface Finding {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  span: Span;
  related: Span[];
  path: string[];
  about?: FindingAbout;
}
export function finding(
  code: string,
  message: string,
  span: Span,
  severity: Finding["severity"] = "error",
  related: Span[] = [],
  path: string[] = [],
  about?: FindingAbout,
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
    ...(about && { about }),
  };
}
export function assertNever(x: never): never {
  throw new Error(`Unhandled variant ${String(x)}`);
}
