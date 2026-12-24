// SPDX-License-Identifier: MIT
// A resolution's decisions and added links grouped by the file of the links
// they belong to, so they can be handed over a page of files at a time.
import { compare, parsedLinkIds } from "../../identity.js";
import type { AnalyzedFile, ResolutionResult } from "../../types.js";
import type { DecisionGroup } from "./phase-runner.js";

/** Files per decision message, and per emitted page. */
export const DECISION_PAGE = 256;

export type ParsedLink = { id: string; file: string };

/** The parsed links of analysed files, as the store knows them. */
export function* linksOf(
  projectId: string,
  files: readonly AnalyzedFile[],
): Generator<ParsedLink> {
  for (const { path, result } of files) {
    const id = parsedLinkIds(projectId, "rust", path);
    for (let at = 0; at < result.links.length; at++)
      yield { id: id(at), file: path };
  }
}

export function* pagesOf<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let start = 0; start < items.length; start += size)
    yield items.slice(start, start + size);
}

/** What a resolution whose decisions were handed over by file still says. */
export const withoutDecisions = <T extends ResolutionResult>(whole: T): T => ({
  ...whole,
  resolutions: [],
  links: [],
});

/**
 * Groups `resolutions` by the file of the link each decides (from `links`)
 * and the added `links` by their own file, in path order. A decision for a link not
 * in `links` is grouped under no file (""), so its check fails as the
 * whole check would.
 */
export function decisionGroups(
  links: Iterable<ParsedLink>,
  { resolutions, links: added }: ResolutionResult,
): DecisionGroup[] {
  const fileOf = new Map<string, string>();
  for (const link of links) fileOf.set(link.id, link.file);
  const groups = new Map<string, DecisionGroup>();
  const group = (file: string) => {
    let found = groups.get(file);
    if (!found) {
      found = { file, resolutions: [], links: [] };
      groups.set(file, found);
    }
    return found;
  };
  for (const decision of resolutions)
    group(fileOf.get(decision.linkId) ?? "").resolutions.push(decision);
  for (const link of added) group(link.file).links.push(link);
  return [...groups.values()].sort((a, b) => compare(a.file, b.file));
}
