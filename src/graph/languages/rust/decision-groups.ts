// SPDX-License-Identifier: MIT
// A resolution's decisions and added links grouped by the file of the links
// they belong to, so they can be handed over a page of files at a time.
import { compare } from "../../identity.js";
import type { AddedLink, LinkResolution } from "../../types.js";
import type { DecisionGroup } from "./phase-runner.js";

/** Files per decision message, and per emitted page. */
export const DECISION_PAGE = 256;

/**
 * Groups `resolutions` by the file of the link each decides (from `links`)
 * and `added` by their own file, in path order. A decision for a link not
 * in `links` is grouped under no file (""), so its check fails as the
 * whole check would.
 */
export function decisionGroups(
  links: readonly { id: string; file: string }[],
  resolutions: readonly LinkResolution[],
  added: readonly AddedLink[],
): DecisionGroup[] {
  const fileOf = new Map(links.map((link) => [link.id, link.file]));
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
