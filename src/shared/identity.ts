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
/** What a finding is about, as data, by its code: what a person reads is made
 * of it (reporting/explain-about.ts). It holds only what the finder knows, each
 * part true wherever it is given; what is not known is left out. The message is
 * for agents and other tools and is never taken apart for its names. */
interface AboutByCode {
  W001: {
    kind: "repeated-call";
    calls: string;
    /** In how many places the flow writes it in the same words. */
    places: number;
    /** One of them stands in a loop, and is reached in every round of it. */
    loop?: { eachRound: boolean };
    /** The most times that all the places together can ask in one run, where
     * loops make it more than one for each. */
    atMost?: number;
    /** It is given the same and answers the same, each time. */
    isSame: boolean;
  };
  B010: {
    kind: "broken-rule";
    rule: string;
    /** No way there has fewer steps. The steps are the finding's path. */
    isShortest: boolean;
    /** What the rule speaks of, as it is then and as the design writes it. */
    then: { name: string; value: string | boolean }[];
  };
  B018:
    | {
        kind: "not-tried";
        name: string;
        /** The operation that works outside of the design, or the reason in
         * words. */
        because: { operation: string } | { reason: string };
      }
    | {
        kind: "stops-at";
        name: string;
        /** The kind of statement that cannot be tried out. */
        statement: string;
      };
}
export type FindingAbout = AboutByCode[keyof AboutByCode];
/** What a finding of this code can be about: nothing for a code without. */
type AboutFor<C extends string> = C extends keyof AboutByCode
  ? AboutByCode[C]
  : never;
export interface Finding {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  span: Span;
  related: Span[];
  path: string[];
  about?: FindingAbout;
}
export function finding<C extends string>(
  code: C,
  message: string,
  span: Span,
  severity: Finding["severity"] = "error",
  related: Span[] = [],
  path: string[] = [],
  about?: AboutFor<C>,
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
