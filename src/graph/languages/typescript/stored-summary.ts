// SPDX-License-Identifier: MIT
// What a scoped analysis reads of other files' stored links, recorded in
// each result's data, so it can read every other record without its
// symbols and links (the module's `lightAnalysisInput`):
// - `linkPaths`: the module's files named by any string in the links, so
//   the files whose facts name an edited or failed file are known without
//   reading every link;
// - `compilerLimit` / `taintLimit`: whether a link records a compiler limit
//   or an exhausted taint budget (`complete`, `taintLimited`).
// Each is recorded only when present, so a failed result stays as stored.
// Under the test suite, every decision taken from the recorded data is
// also taken from the complete records, and a difference fails the run
// (`checkSummaries`).
import type { GraphFile, Json, ParseResult } from "../../types.js";

type Data = { [key: string]: Json };
const dataOf = (result: ParseResult) => (result.data ?? {}) as Data;

const reasonIn = (link: { data?: Json }, reason: string) => {
  const data = link.data as
    | { reason?: unknown; byProject?: Record<string, { reason?: unknown }> }
    | undefined;
  return (
    data?.reason === reason ||
    Object.values(data?.byProject ?? {}).some(
      (variant) => variant.reason === reason,
    )
  );
};

/** Whether a result's links record a compiler limit (links or data). */
export const compilerLimited = (result: ParseResult): boolean =>
  result.links.some(
    (link) =>
      (link.data as { reason?: unknown } | undefined)?.reason ===
      "compiler-limit",
  ) || dataOf(result).compilerLimit === true;

/** Whether a result's links record an exhausted taint budget (links or data). */
export const taintLimited = (result: ParseResult): boolean =>
  result.links.some((link) => reasonIn(link, "taint-budget-exhausted")) ||
  dataOf(result).taintLimit === true;

/** The module's files named by any string value of `links`, sorted. */
function namedPaths(links: Json, paths: ReadonlySet<string>): string[] {
  const named = new Set<string>();
  const visit = (value: Json) => {
    if (typeof value === "string") {
      if (paths.has(value)) named.add(value);
    } else if (Array.isArray(value)) for (const item of value) visit(item);
    else if (value && typeof value === "object")
      for (const item of Object.values(value)) visit(item);
  };
  visit(links);
  return [...named].sort();
}

/**
 * `result` with its summary recorded (any earlier one replaced), given the
 * paths of the module's files. The same object when nothing changes.
 */
export function summarized(
  result: ParseResult,
  paths: ReadonlySet<string>,
): ParseResult {
  const before = result.data as Data | undefined;
  const {
    linkPaths: _paths,
    compilerLimit: _compiler,
    taintLimit: _taint,
    ...rest
  } = before ?? {};
  void _paths;
  void _compiler;
  void _taint;
  const bare = { ...result, data: rest };
  const linkPaths = namedPaths(result.links as unknown as Json, paths);
  const summary: Data = {
    ...(linkPaths.length ? { linkPaths } : {}),
    ...(compilerLimited(bare) ? { compilerLimit: true } : {}),
    ...(taintLimited(bare) ? { taintLimit: true } : {}),
  };
  const data = { ...rest, ...summary };
  if (
    before === undefined &&
    !Object.keys(data).length &&
    !("data" in result && result.data !== undefined)
  )
    return result;
  const next =
    before === undefined && !Object.keys(summary).length
      ? result
      : { ...result, data };
  return JSON.stringify(next.data) === JSON.stringify(result.data)
    ? result
    : next;
}

/** Whether a record names `path`: by its recorded summary, or its links. */
export const names = (file: GraphFile, path: string): boolean =>
  ((dataOf(file.result).linkPaths as string[] | undefined) ?? []).includes(
    path,
  ) || JSON.stringify(file.result.links).includes(JSON.stringify(path));

/**
 * Under the test suite: every light record's recorded summary is what its
 * complete record gives, so each decision taken from it (a compiler or
 * taint limit, the files naming an edited or failed path) is the one the
 * complete records give. Throws on the first difference.
 */
export function checkSummaries(
  light: readonly GraphFile[],
  full: readonly GraphFile[],
  /** The module's files, as summaries name them. */
  paths: ReadonlySet<string>,
  /** The paths whose naming files a scoped analysis asks for. */
  asked: ReadonlySet<string>,
): void {
  const complete = new Map(full.map((file) => [file.path, file]));
  for (const file of light) {
    const whole = complete.get(file.path);
    if (!whole) continue;
    const recorded = dataOf(file.result);
    const expected = dataOf(summarized(whole.result, paths));
    for (const key of ["linkPaths", "compilerLimit", "taintLimit"])
      if (JSON.stringify(recorded[key]) !== JSON.stringify(expected[key]))
        throw Error(
          `The stored summary of ${file.path} differs in ${key} from its links`,
        );
    if (
      compilerLimited(file.result) !== compilerLimited(whole.result) ||
      taintLimited(file.result) !== taintLimited(whole.result)
    )
      throw Error(`A limit decision of ${file.path} differs from its links`);
    for (const path of asked)
      if (names(file, path) !== names(whole, path))
        throw Error(
          `Whether ${file.path} names ${path} differs from its links`,
        );
  }
}
