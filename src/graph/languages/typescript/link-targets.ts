// SPDX-License-Identifier: MIT
// The target facts a TypeScript link carries (module.ts \`resolve\`), read
// without loading the compiler: the resolver decides a link only from the
// symbols at these (file, key) places.
import type { GraphLink } from "../../types.js";
import type { TargetFact } from "./extract-context.js";

/** A link's recorded target facts. */
export const linkTargets = (link: GraphLink): readonly TargetFact[] =>
  (link.data as { targets?: TargetFact[] } | undefined)?.targets ?? [];

/** The files whose symbols the resolver reads for `links`. */
export function targetFiles(links: readonly GraphLink[]): Set<string> {
  const files = new Set<string>();
  for (const link of links)
    for (const target of linkTargets(link)) files.add(target.file);
  return files;
}
