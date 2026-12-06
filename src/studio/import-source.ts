// SPDX-License-Identifier: MIT
// One import of a folder of design documents, or of a design exported from
// Studio, into a project's architecture history: `pymtheg
// import-architecture` and MCP `design_documents` both run it. A preview
// reads the store (or none) and writes nothing.
import { realpath, stat } from "node:fs/promises";
import type { z } from "zod";
import {
  mergeArchitectureImport,
  sourceRegistry,
} from "../architecture/import-merge.js";
import { withImportInventory } from "../architecture/import-policy.js";
import { prepareAndIndexInWorker } from "../architecture/runner.js";
import {
  bundleSchema,
  type importResolutionSchema,
} from "../architecture/schema.js";
import {
  readArchitectureFolder,
  readStoreDocument,
  readStoreIndex,
  saveStoreCheckpoint,
  type ArchitectureStore,
} from "../architecture/store.js";
import { newlyBrokenAuthoredLinks } from "../architecture/work.js";
import { projectDocumentation } from "../project/documents.js";
import { hash } from "../shared/identity.js";
import { readSourceBytes, SourceReadError } from "../shared/source-read.js";
import { architectureLimits } from "../architecture/limits.js";
import { externalSourceLabel, sharedSourceLabel } from "../storage/paths.js";

export interface ImportOptions {
  /** The revision's name; without one, an import that changes nothing
   * saves no revision. */
  name?: string | undefined;
  /** Refresh this retained source. */
  sourceId?: string | undefined;
  sourceName?: string | undefined;
  /** Add the folder as a separate source even where it overlaps one. */
  newSource?: boolean | undefined;
  resolutions?: z.infer<typeof importResolutionSchema>[] | undefined;
  preview?: boolean | undefined;
  allowBrokenLinks?: boolean | undefined;
}
/** What an import did, as the CLI prints it, and its exit code: 2 when it
 * stopped at conflicts or newly broken links. */
export interface ImportOutcome {
  summary: {
    committed: boolean;
    changes: { added: string[]; changed: string[]; removed: string[] };
    [key: string]: unknown;
  };
  exitCode: 0 | 2;
}
export type ArchitectureBundle = z.infer<typeof bundleSchema>;

/**
 * The architecture bundle a source file holds, or null for any other source.
 * The file is read as a regular file (its final link is not followed) and
 * bounded by the archive limit before it is parsed; a larger one is refused.
 */
export async function architectureBundle(
  source: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<ArchitectureBundle | null> {
  if (!source.endsWith(".json")) return null;
  const real = await realpath(source);
  if (!(await stat(real)).isFile()) return null;
  let bytes: Buffer;
  try {
    bytes = await readSourceBytes(
      real,
      signal,
      architectureLimits.archiveBytes,
    );
  } catch (error) {
    if (error instanceof SourceReadError && error.kind === "too-large")
      throw Error(
        "This .json file exceeds the 64 MiB archive limit; nothing was imported.",
        { cause: error },
      );
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("schema" in value) ||
    typeof value.schema !== "string" ||
    !value.schema.startsWith("pymtheg.architecture-bundle/")
  )
    return null;
  return bundleSchema.parse(value);
}

/** A bundle's preview: it is restored as the design it holds. */
export function bundlePreview(
  bundle: ArchitectureBundle,
  options: ImportOptions,
): ImportOutcome {
  return {
    summary: {
      committed: false,
      source: { kind: "bundle", label: bundleLabel(bundle, options) },
      changes: {
        added: bundle.documents.map((d) => d.path),
        changed: [],
        removed: [],
      },
    },
    exitCode: 0,
  };
}
export const bundleLabel = (
  bundle: ArchitectureBundle,
  options: ImportOptions,
) => options.name ?? bundle.revision?.label ?? "Imported architecture bundle";

/** What importing a bundle saved, from the index it produced. */
export function bundleOutcome(
  bundle: ArchitectureBundle,
  options: ImportOptions,
  index: {
    id: string;
    documents: unknown[];
    entities: unknown[];
    edges: unknown[];
    warnings: string[];
  },
): ImportOutcome {
  return {
    summary: {
      committed: true,
      revision: index.id,
      source: { kind: "bundle", label: bundleLabel(bundle, options) },
      documents: index.documents.length,
      entities: index.entities.length,
      edges: index.edges.length,
      sourceStatus: "imported_unverified",
      changes: {
        added: bundle.documents.map((d) => d.path),
        changed: [],
        removed: [],
      },
      warnings: index.warnings,
    },
    exitCode: 0,
  };
}

/**
 * Imports (or previews) a folder of design documents. A folder imported
 * before is refreshed as the same source; one overlapping a retained source
 * must name it (`sourceId`) or be added as a new one (`newSource`). Merge
 * conflicts and newly broken planning links stop the import with a preview.
 * `store` is null for a preview of a project with no history yet. The
 * design text is committed to Git, so the folder is recorded relative to
 * the project, or as external with no path, never by its machine path.
 */
export async function importArchitectureFolder(
  projectRoot: string,
  store: ArchitectureStore | null,
  folder: string,
  options: ImportOptions,
  signal: AbortSignal,
): Promise<ImportOutcome> {
  if (!store && !options.preview)
    throw Error("An import that saves needs the project's store.");
  const sourceRoot = await realpath(folder),
    project = await realpath(projectRoot),
    shared = (path: string) => sharedSourceLabel(project, path),
    sharedRoot = shared(sourceRoot),
    // Inventories from imports before this rule record the machine path.
    sameFolder = (recorded: unknown) =>
      recorded === sourceRoot ||
      (sharedRoot !== externalSourceLabel && recorded === sharedRoot);
  const head = store ? readStoreIndex(store) : null,
    current =
      store && head
        ? head.documents.map((d) => readStoreDocument(store, head.id, d.path))
        : [];
  const selectedId = options.sourceId,
    registry = sourceRegistry(current),
    existing =
      registry.sources.find(
        (s) => s.id === (selectedId ?? "folder:" + hash(sourceRoot)),
      ) ??
      (!selectedId
        ? registry.sources.find((s) => {
            if (s.kind !== "folder") return false;
            const inventory = current.find(
              (d) =>
                d.path === `.pymtheg-imports/${encodeURIComponent(s.id)}.json`,
            );
            if (!inventory) return false;
            try {
              const value: unknown = JSON.parse(inventory.text);
              return (
                !!value &&
                typeof value === "object" &&
                "schema" in value &&
                value.schema === "pymtheg.import/v1" &&
                "source" in value &&
                sameFolder(value.source)
              );
            } catch {
              return false;
            }
          })
        : undefined);
  const loaded =
    existing?.selection === "project-documents"
      ? await projectDocumentation(sourceRoot, signal)
      : await readArchitectureFolder(sourceRoot, { signal });
  if (selectedId && options.newSource)
    throw Error(
      "Choose --source-id to refresh or --new-source to add; not both.",
    );
  if (!existing && !options.newSource) {
    const paths = new Set(loaded.documents.map((d) => d.path));
    const candidates = registry.sources.filter(
      (s) =>
        s.kind === "folder" &&
        s.documents.some((d) => paths.has(d.sourcePath ?? d.path)),
    );
    if (candidates.length)
      throw Error(
        "This folder overlaps retained sources and may have moved. Refresh with --source-id " +
          candidates.map((s) => s.id + " (" + s.label + ")").join(", ") +
          ", or use --new-source to deliberately add a separate source.",
      );
  }
  if (selectedId && !existing)
    throw Error(
      "No retained source has ID " +
        selectedId +
        ". Run an import preview to see source IDs.",
    );
  const source = {
    id: existing?.id ?? "folder:" + hash(loaded.root),
    label: shared(options.sourceName ?? existing?.label ?? loaded.root),
    kind: "folder" as const,
    ...(existing?.selection ? { selection: existing.selection } : {}),
  };
  const documents = withImportInventory(
    loaded.documents,
    shared(loaded.root),
    loaded.excluded,
    source.id,
    loaded.excludedOmitted,
  );
  const merged = mergeArchitectureImport(
    current,
    documents,
    source,
    "refresh",
    { collectConflicts: true, resolutions: options.resolutions ?? [] },
  );
  const prepared = await prepareAndIndexInWorker(
    current,
    merged.documents,
    signal,
  );
  const brokenLinks = newlyBrokenAuthoredLinks(
    head,
    prepared.index,
    prepared.documents,
  );
  const allowBroken = options.allowBrokenLinks ?? false;
  if (
    options.preview ||
    !store ||
    merged.conflicts.length ||
    (brokenLinks.length && !allowBroken)
  )
    return {
      summary: {
        source,
        committed: false,
        ...(brokenLinks.length && !allowBroken
          ? {
              message:
                "Native planning links would break. Review this preview; use --allow-broken-links only to accept that change explicitly.",
            }
          : {}),
        changes: merged.summary,
        conflicts: merged.conflicts,
        warnings: prepared.index.warnings,
        ready: !merged.conflicts.length && (!brokenLinks.length || allowBroken),
        newlyBrokenAuthoredLinks: brokenLinks,
      },
      exitCode: merged.conflicts.length || brokenLinks.length ? 2 : 0,
    };
  const index = await saveStoreCheckpoint(
    store,
    options.name ?? "Imported architecture",
    loaded.root,
    prepared.documents,
    prepared.index,
    head?.id ?? null,
    { skipUnchanged: options.name === undefined },
    signal,
  );
  return {
    summary: {
      committed: index.id !== head?.id,
      unchanged: index.id === head?.id,
      revision: index.id,
      newlyBrokenAuthoredLinks: brokenLinks,
      documents: index.documents.length,
      entities: index.entities.length,
      edges: index.edges.length,
      sourceStatus: "imported_unverified",
      changes: merged.summary,
      excluded: loaded.excluded,
      excludedOmitted: loaded.excludedOmitted,
      warnings: index.warnings,
      measurements: index.measurements,
    },
    exitCode: brokenLinks.length ? 2 : 0,
  };
}
