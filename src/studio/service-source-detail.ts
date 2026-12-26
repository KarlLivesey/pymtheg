// SPDX-License-Identifier: MIT
// One source contract's current text beside the version a plan recorded, with
// replacement candidates and the dependencies that changed since review.
import { architectureHead } from "../architecture/access.js";
import {
  sourceExpectations,
  sourceExpectationHash,
  sourceReplacementCandidates,
  sourceDependencyPaths,
  type SourceCatalogue,
} from "../architecture/source-contracts.js";
import { planItemSchema } from "../architecture/schema.js";
import {
  sourceContractsPath,
  sourceCatalogueSchema,
} from "../shared/source-contracts.js";
import { textPage } from "../shared/text-pages.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import { architectureRecord } from "./service-architecture-queries.js";
import {
  sourceMetadata,
  type SourceCatalogues,
} from "./service-source-catalogue.js";
import * as sourceCatalogues from "./service-source-catalogue.js";
import * as architectureAccess from "../architecture/access.js";
import {
  readStoreDocument,
  readStoreRevisionView,
} from "../architecture/store.js";

export async function sourceContractDetail(
  sources: SourceCatalogues,
  architecture: ArchitectureAccess,
  options: {
    id: string;
    snapshotId: string;
    revision?: string | undefined;
    planId?: string | undefined;
    expectations?: Record<string, string> | undefined;
    sourceHashes?: Record<string, string> | undefined;
  },
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const current = sourceCatalogues.get(sources, options.snapshotId);
  if (!current)
    throw new StudioError(
      409,
      "Source choices expired. Refresh checked components.",
    );
  let revision = options.revision;
  let expectations = options.expectations,
    sourceHashes = options.sourceHashes;
  if (options.planId) {
    revision ??= (await architectureHead(architecture)) ?? undefined;
    if (!revision)
      throw new StudioError(
        404,
        "No saved plan is available for this comparison.",
      );
    const record = await architectureRecord(
      architecture,
      revision,
      options.planId,
    );
    const plan = planItemSchema.safeParse(record.data);
    if (!plan.success)
      throw new StudioError(
        400,
        "Choose a planning record for the source comparison.",
      );
    expectations =
      plan.data.sourceRoots?.[options.id]?.expectations ??
      plan.data.sourceExpectations;
    sourceHashes =
      plan.data.sourceRoots?.[options.id]?.hashes ?? plan.data.sourceHashes;
  }
  const hasComparison =
    !!expectations && Object.hasOwn(expectations, options.id);
  let recorded: SourceCatalogue | undefined;
  if (revision) {
    // Only whether the revision holds the catalogue: its documents as a
    // side lists them, nothing indexed.
    const store = await architectureAccess.open(architecture);
    const view = store
      ? await readStoreRevisionView(store, revision)
      : undefined;
    if (view?.documents.some((d) => d.path === sourceContractsPath))
      recorded = sourceCatalogueSchema.parse(
        JSON.parse(
          readStoreDocument(store!, view.id, sourceContractsPath).text,
        ),
      );
  }
  const preview = (entry: SourceCatalogue["entries"][number] | undefined) => {
    if (!entry) return null;
    const page = textPage(entry.source, 0, 16384);
    return {
      ...sourceMetadata(entry),
      source: page.text,
      sourceTruncated: page.nextOffset !== null,
    };
  };
  const live = new Map(current.entries.map((e) => [e.id, e]));
  const selectedScope = new Set([
    options.id,
    ...Object.keys(sourceExpectations(current, [options.id])),
  ]);
  const previous = [
    ...(recorded?.history ?? []),
    ...(recorded?.entries ?? []),
  ].find(
    (e) =>
      e.id === options.id &&
      (!expectations?.[e.id] ||
        sourceExpectationHash(e) === expectations[e.id]) &&
      (!sourceHashes?.[e.id] || sourceHashes[e.id] === e.sourceHash),
  );
  const replacements =
    !live.has(options.id) && previous
      ? sourceReplacementCandidates(previous, current)
      : [];
  const changedDependencies = hasComparison
    ? Object.entries(expectations ?? {})
        .filter(
          ([id, expected]) =>
            selectedScope.has(id) &&
            (!live.has(id) ||
              sourceExpectationHash(live.get(id)!) !== expected),
        )
        .map(([id]) => id)
    : null;
  const dependencyPaths = await sourceDependencyPaths(
    current,
    options.id,
    changedDependencies ?? [],
    signal,
  );
  const selectedFiles = new Set(
    [...selectedScope].map((id) => id.slice(7, id.lastIndexOf("#"))),
  );
  return {
    snapshotId: current.snapshotId,
    current: preview(live.get(options.id)),
    replacements: replacements.slice(0, 10),
    replacementCount: replacements.length,
    replacementScope:
      "Suggestions cover this captured source catalogue only. They do not establish identity; compare source and dependencies before replacing a link.",
    recorded: preview(previous),
    recordedAtReview:
      !!previous && sourceHashes?.[options.id] === previous.sourceHash,
    changedDependencies,
    dependencyPaths,
    comparisonPlanId: options.planId ?? null,
    comparisonReason: hasComparison
      ? null
      : options.planId
        ? "This plan has no recorded expectation for this source target."
        : "No plan baseline was selected. This is a source view, not a no-change result.",
    complete:
      !!live.get(options.id) &&
      live.get(options.id)!.modelStatus === "checked" &&
      [...selectedScope].every(
        (id) => live.get(id)?.modelStatus === "checked",
      ) &&
      !current.diagnostics.some(
        (d) =>
          d.code !== "scope" && (d.file === "." || selectedFiles.has(d.file)),
      ) &&
      !current.incompleteFiles.some((file) => selectedFiles.has(file)),
    meaning: current.meaning,
  };
}
