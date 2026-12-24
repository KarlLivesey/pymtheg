// SPDX-License-Identifier: MIT
// The analysis's result shapes: failures, assumptions and the failed-file
// digest.
import { contentHash } from "../../identity.js";
import type { Diagnostic, Json, ParseResult } from "../../types.js";
import { MODULE_VERSION } from "./analysis-common.js";

/**
 * `data.assumes`: the assumptions a link's facts rest on, as a sorted array
 * of unique names (absent when there are none). `bundler-require`: a free
 * `require`/`module` in an ES module read as the loader. `no-unseen-declarations`:
 * the link's project contains a file the parser could not fully read, and
 * the facts hold provided that unread text declares nothing that changes them.
 * `no-callers-in-unread-files` comes with the link's decision
 * (handed-join.ts).
 */
export function assume(data: { [key: string]: Json }, ...names: string[]) {
  const all = new Set<string>([
    ...((Array.isArray(data.assumes) ? data.assumes : []) as string[]),
    ...names,
  ]);
  if (all.size) data.assumes = [...all].sort();
}

/**
 * One digest of the module's failed files and their content (path and
 * hash, sorted), recorded on every result so that an unchanged re-index can
 * recognise them; none when no file failed. A digest, not the map: every
 * result is stored on its own, and a map of N failed files in each of M
 * results is N x M in the store (microsoft/TypeScript: 12,473 failed files
 * in 27,190 results, about 52 GB as JSON).
 */
export const failedDigest = (
  entries: readonly (readonly [string, string])[],
): string | undefined =>
  entries.length
    ? contentHash(
        Buffer.from(
          JSON.stringify(
            [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
          ),
          "utf8",
        ),
      )
    : undefined;

/** A file that cannot be read: failed, with its syntax errors, no facts. */
export const invalidResult = (
  failure: { diagnostics: Diagnostic[] },
  failedFilesDigest: string | undefined,
): ParseResult => ({
  status: "failed",
  diagnostics: failure.diagnostics.map((item) => ({ ...item })),
  symbols: [],
  links: [],
  data: {
    analyzer: MODULE_VERSION,
    invalid: true,
    ...(failedFilesDigest ? { failedFilesDigest } : {}),
  },
});

export const failed = (message: string): ParseResult => ({
  status: "failed",
  diagnostics: [{ message }],
  symbols: [],
  links: [],
});
/**
 * A failure that says nothing about the file's content: an exception inside
 * this module, or a compiler limit that depends on the environment (stack
 * size, how often the checker overflowed in the project). It is reported as
 * the module's own fault, never as invalid code, and is marked
 * `failureKind: "transient"` so that a core with content-failure caching
 * retries it on the next index instead of caching it (the core without that
 * field re-reads every failed file anyway).
 */
export const operationalFailure = (message: string): ParseResult => {
  const result: ParseResult & { failureKind: "transient" } = {
    status: "failed",
    failureKind: "transient",
    diagnostics: [{ message }],
    symbols: [],
    links: [],
  };
  return result;
};
/** The diagnostic for an unexpected exception while extracting one file. */
/** Why a result's symbol keys would be refused by the core, if they would. */
export function invalidKeys(result: ParseResult): string | undefined {
  const keys = new Set<string>();
  for (const symbol of result.symbols) {
    if (!symbol.key) return "An extracted symbol has no key";
    if (keys.has(symbol.key))
      return `Two extracted symbols share the key ${JSON.stringify(symbol.key)}`;
    keys.add(symbol.key);
  }
  for (const link of result.links)
    if (link.sourceKey !== null && !keys.has(link.sourceKey))
      return `An extracted link names the missing source key ${JSON.stringify(link.sourceKey)}`;
  return undefined;
}
export function internalErrorMessage(path: string, error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Internal error in the TypeScript module while reading ${path} (a defect in pymtheg, not a problem in this file; it is retried on the next index): ${detail}`;
}
