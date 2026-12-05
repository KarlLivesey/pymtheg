// SPDX-License-Identifier: MIT
// One module's unscoped resolution, validated and written a page of files
// at a time: no step holds every link of the module.
import { referencedSymbols, resolutionFacts } from "./analysis.js";
import { filesAt, read } from "./indexer-common.js";
import type {
  AddedLink,
  GraphFile,
  GraphStorage,
  LinkResolution,
  ResolutionResult,
} from "./types.js";
import { count, stage } from "./work.js";

/** Files whose links are validated and written together. */
const WRITE_PAGE = 256;

/**
 * Validates and writes `result` for `paths` (the module's files) a page at
 * a time. Each page's stored links are read, decided by the result's
 * decisions for them and checked with `resolutionFacts`, exactly as the
 * whole module would be, and written. A decision or added link that names
 * no link or file of the module fails after the pages, with the message the
 * whole check gives. On any failure the caller writes the empty result, as
 * it does for a whole check, so the store ends as it would have.
 */
export async function validateAndWritePages(
  store: GraphStorage,
  module: string,
  paths: readonly string[],
  result: ResolutionResult,
  versionSource: (path: string) => boolean,
  batched: <T>(action: () => Promise<T>) => Promise<T>,
): Promise<void> {
  const decisions = new Map<string, LinkResolution>();
  for (const decision of result.resolutions) {
    if (decisions.has(decision.linkId))
      throw Error("Invalid, duplicate or foreign link resolution");
    decisions.set(decision.linkId, decision);
  }
  const addedByFile = new Map<string, AddedLink[]>();
  for (const added of result.links) {
    const list = addedByFile.get(added.file) ?? [];
    list.push(added);
    addedByFile.set(added.file, list);
  }
  let decided = 0;
  let added = 0;
  await batched(async () => {
    for (let start = 0; start < paths.length; start += WRITE_PAGE) {
      const page = paths.slice(start, start + WRITE_PAGE);
      const current = await stage(`resolve.${module}.validationInput`, () =>
        read(() => store.analysisLinksAt!(module, new Set(page))),
      );
      const resolutions: LinkResolution[] = [];
      for (const link of current) {
        const decision =
          link.origin === "parse" ? decisions.get(link.id) : undefined;
        if (decision) resolutions.push(decision);
      }
      const pageResult: ResolutionResult = {
        ...result,
        resolutions,
        links: page.flatMap((path) => addedByFile.get(path) ?? []),
      };
      decided += pageResult.resolutions.length;
      added += pageResult.links.length;
      const needed = new Map<string, GraphFile>();
      const wanted = [...new Set(pageResult.links.map((link) => link.file))];
      if (wanted.length)
        for (const file of await read(() => filesAt(store, wanted)))
          needed.set(file.path, file);
      const symbols = await stage(`resolve.${module}.validationInput`, () =>
        read(() =>
          store.symbolReferences!(referencedSymbols(pageResult) ?? new Set()),
        ),
      );
      const desired = await stage(`resolve.${module}.validate`, () =>
        resolutionFacts(
          store.projectId,
          module,
          pageResult,
          (path) => needed.get(path),
          symbols,
          current,
          versionSource,
        ),
      );
      count(`resolve.${module}.writePages`);
      await stage(`resolve.${module}.write`, () =>
        store.replaceAnalysis(module, pageResult, { current, desired }),
      );
    }
  });
  if (decided !== decisions.size)
    throw Error("Invalid, duplicate or foreign link resolution");
  if (added !== result.links.length)
    throw Error("Invalid or duplicate added link origin/key");
}
