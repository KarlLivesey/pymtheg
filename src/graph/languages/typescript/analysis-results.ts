// SPDX-License-Identifier: MIT
// The analysis's result shapes and link rewrites: failures, assumptions,
// taint-budget limits, the neutral-program comparison and the failed-file
// digest.
import { contentHash } from "../../index.js";
import type {
  Diagnostic,
  Json,
  LibraryTarget,
  LinkDraft,
  ParseResult,
} from "../../types.js";
import type { TargetFact } from "./extract.js";
import { libraryKey } from "./library.js";
import { UNKNOWN_CAUSE } from "./taint.js";
import { MODULE_VERSION } from "./analysis-common.js";

/**
 * `data.assumes`: the assumptions a link's facts rest on, as a sorted array
 * of unique names (absent when there are none). `bundler-require`: a free
 * `require`/`module` in an ES module read as the loader. `no-unseen-declarations`:
 * the link's project contains a file the parser could not fully read, and
 * the facts hold provided that unread text declares nothing that changes them.
 */
export function assume(data: { [key: string]: Json }, ...names: string[]) {
  const all = new Set<string>([
    ...((Array.isArray(data.assumes) ? data.assumes : []) as string[]),
    ...names,
  ]);
  if (all.size) data.assumes = [...all].sort();
}

/** A link's comparable outcome: its target set and reason. */
export const outcomeOf = (link: LinkDraft): string => {
  const data = (link.data ?? {}) as {
    targets?: TargetFact[];
    libraryFacts?: LibraryTarget[];
    reason?: string;
  };
  const targets = (data.targets ?? [])
    .map((target) => `${target.file}\0${target.key}`)
    .sort();
  return JSON.stringify([
    targets,
    data.libraryFacts?.map(libraryKey).sort(),
    data.reason ?? null,
  ]);
};
export const siteOf = (link: LinkDraft) =>
  `${link.kind}\0${link.range.start}\0${link.range.end}`;

/**
 * Indexes of the links in `normal` whose outcome is not reproduced at the
 * same site in the neutral analysis (or there is none). Structural
 * `contains` links come from the parse alone and are not compared.
 */
export function differing(
  normal: ParseResult,
  neutral: ParseResult,
): Set<number> {
  const outcomes = new Map<string, Set<string>>();
  if (neutral.status !== "failed")
    for (const link of neutral.links) {
      const site = siteOf(link);
      const known = outcomes.get(site) ?? new Set<string>();
      known.add(outcomeOf(link));
      outcomes.set(site, known);
    }
  const marks = new Set<number>();
  normal.links.forEach((link, index) => {
    if (link.kind === "contains") return;
    if (!outcomes.get(siteOf(link))?.has(outcomeOf(link))) marks.add(index);
  });
  return marks;
}

/**
 * A file extracted with a checker whose taint walk stopped at its budget
 * (taint.ts): which links depend on a failed file is unknown, so every link
 * that could have a target is unresolved with `taint-budget-exhausted` and
 * keeps no target or library fact. Structural `contains` links and links
 * already failed (`invalid-code`) are unchanged.
 */
export function withoutTaint(result: ParseResult): ParseResult {
  if (result.status === "failed") return result;
  return {
    ...result,
    links: result.links.map((link) => {
      const data = { ...((link.data ?? {}) as { [key: string]: Json }) };
      if (link.kind === "contains" || data.reason === "invalid-code")
        return link;
      delete data.targets;
      delete data.libraryFacts;
      delete data.mergedGlobal;
      data.reason = "taint-budget-exhausted";
      return { ...link, data };
    }),
  };
}

/**
 * C-52: a link whose failed-file causes include a declaration the taint walk
 * could not read (UNKNOWN_CAUSE, taint.ts) is unknown when that is its only
 * cause: unresolved with `taint-budget-exhausted`, no target and no cause.
 * With real failed files among its causes it stays `invalid-code` with
 * those.
 */
export function withoutUnknownCauses(result: ParseResult): ParseResult {
  if (result.status === "failed") return result;
  let changed = false;
  const links = result.links.map((link) => {
    const data = link.data as { [key: string]: Json } | undefined;
    const cause = data?.cause as
      | { file?: string; files?: string[]; via?: string }
      | undefined;
    if (!cause) return link;
    const files = cause.files ?? (cause.file ? [cause.file] : []);
    if (!files.includes(UNKNOWN_CAUSE)) return link;
    changed = true;
    const known = files.filter((file) => file !== UNKNOWN_CAUSE);
    const next = { ...data };
    if (!known.length) {
      delete next.cause;
      delete next.targets;
      delete next.libraryFacts;
      next.reason = "taint-budget-exhausted";
    } else
      next.cause = {
        ...(known.length === 1 ? { file: known[0]! } : { files: known }),
        ...(cause.via ? { via: cause.via } : {}),
      };
    return { ...link, data: next };
  });
  return changed ? { ...result, links } : result;
}

/** Flags the links that rest on the bundler assumption. */
export function labelled(
  result: ParseResult,
  assumed: ReadonlySet<number>,
): ParseResult {
  const links = result.links.map((link, index) => {
    if (!assumed.has(index)) return link;
    const data = { ...((link.data ?? {}) as { [key: string]: Json }) };
    assume(data, "bundler-require");
    return { ...link, data };
  });
  return { ...result, links };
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
/** The engine ran out of stack (a `RangeError` about the call stack). */
export const isStackLimit = (error: unknown) =>
  error instanceof RangeError && /call stack/i.test(error.message);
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
