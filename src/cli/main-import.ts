// SPDX-License-Identifier: MIT
// `pymtheg import-architecture`: preview or retain a folder of design
// documents in a project's architecture history.
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  mergeArchitectureImport,
  sourceRegistry,
} from "../architecture/import-merge.js";
import { withImportInventory } from "../architecture/import-policy.js";
import { newlyBrokenAuthoredLinks } from "../architecture/work.js";
import { hash, identity, json } from "../shared/identity.js";
import { renderImportSummary } from "./import-summary.js";
import type { CliRun } from "./main-run.js";
export async function importArchitectureCommand(run: CliRun): Promise<void> {
  const { args, signal } = run;
  if (!args[1])
    throw Error(
      `Use ${identity.cli} import-architecture SOURCE_FOLDER --into PROJECT_FOLDER --name NAME`,
    );
  const importOptions = new Map<string, string>();
  let previewOnly = false,
    allowBrokenLinks = false,
    newSource = false;
  for (let i = 2; i < args.length; i++) {
    const key = args[i]!;
    if (key === "--allow-broken-links") {
      allowBrokenLinks = true;
      continue;
    }
    if (key === "--new-source") {
      newSource = true;
      continue;
    }
    if (key === "--preview") {
      if (previewOnly) throw Error("Duplicate --preview");
      previewOnly = true;
      continue;
    }
    if (
      ![
        "--into",
        "--name",
        "--source-id",
        "--source-name",
        "--resolutions",
        "--format",
      ].includes(key) ||
      importOptions.has(key) ||
      !args[i + 1] ||
      args[i + 1]!.startsWith("--")
    )
      throw Error("Invalid architecture import option " + key);
    importOptions.set(key, args[++i]!);
  }
  if (
    importOptions.has("--format") &&
    !["text", "json"].includes(importOptions.get("--format")!)
  )
    throw Error("Import format must be text or json");
  const writeImport = (value: Parameters<typeof renderImportSummary>[0]) =>
    process.stdout.write(
      importOptions.get("--format") === "text"
        ? renderImportSummary(value)
        : json(value),
    );
  const into = args.indexOf("--into"),
    named = args.indexOf("--name");
  if (into < 0 || !args[into + 1])
    throw Error("Choose the destination project with --into");
  // A design exported from Studio ("Export this revision") is restored as
  // the design it holds, as Studio's own import does, not kept as one file.
  const bundle = await architectureBundle(args[1]);
  if (bundle) {
    const label =
      named >= 0
        ? (args[named + 1] ?? "Imported architecture bundle")
        : (bundle.revision?.label ?? "Imported architecture bundle");
    if (previewOnly) {
      writeImport({
        committed: false,
        source: { kind: "bundle", label },
        changes: {
          added: bundle.documents.map((d) => d.path),
          changed: [],
          removed: [],
        },
      });
      return;
    }
    const studio = await import("../studio/service.js");
    const service = studio.createStudioService(resolve(args[into + 1]!));
    try {
      const index = await studio.importArchitectureBundle(
        service,
        label,
        bundle,
        signal,
      );
      writeImport({
        committed: true,
        revision: index.id,
        source: { kind: "bundle", label },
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
      });
    } finally {
      await studio.close(service);
    }
    return;
  }
  const {
    readArchitectureFolder,
    openArchitectureStore,
    closeArchitectureStore,
    readStoreIndex,
    readStoreDocument,
    saveStoreCheckpoint,
  } = await import("../architecture/store.js");
  const sourceRoot = await (await import("node:fs/promises")).realpath(args[1]),
    store = await openArchitectureStore(resolve(args[into + 1]!));
  try {
    const head = readStoreIndex(store),
      current = head
        ? head.documents.map((d) => readStoreDocument(store, head.id, d.path))
        : [];
    const selectedId = importOptions.get("--source-id"),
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
                  d.path ===
                  `.pymtheg-imports/${encodeURIComponent(s.id)}.json`,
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
                  value.source === sourceRoot
                );
              } catch {
                return false;
              }
            })
          : undefined);
    const loaded =
      existing?.selection === "project-documents"
        ? await (
            await import("../project/documents.js")
          ).projectDocumentation(sourceRoot, signal)
        : await readArchitectureFolder(sourceRoot, { signal });
    if (selectedId && newSource)
      throw Error(
        "Choose --source-id to refresh or --new-source to add; not both.",
      );
    if (!existing && !newSource) {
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
    const resolutions = importOptions.has("--resolutions")
      ? (await import("../architecture/schema.js")).importResolutionSchema
          .array()
          .parse(
            JSON.parse(
              await readFile(importOptions.get("--resolutions")!, "utf8"),
            ),
          )
      : [];
    const source = {
      id: existing?.id ?? "folder:" + hash(loaded.root),
      label:
        importOptions.get("--source-name") ?? existing?.label ?? loaded.root,
      kind: "folder" as const,
      ...(existing?.selection ? { selection: existing.selection } : {}),
    };
    const documents = withImportInventory(
      loaded.documents,
      loaded.root,
      loaded.excluded,
      source.id,
      loaded.excludedOmitted,
    );
    const merged = mergeArchitectureImport(
      current,
      documents,
      source,
      "refresh",
      { collectConflicts: true, resolutions },
    );
    const prepared = await (
      await import("../architecture/runner.js")
    ).prepareAndIndexInWorker(current, merged.documents, signal);
    const brokenLinks = newlyBrokenAuthoredLinks(
      head,
      prepared.index,
      prepared.documents,
    );
    if (
      previewOnly ||
      merged.conflicts.length ||
      (brokenLinks.length && !allowBrokenLinks)
    ) {
      writeImport({
        source,
        committed: false,
        ...(brokenLinks.length && !allowBrokenLinks
          ? {
              message:
                "Native planning links would break. Review this preview; use --allow-broken-links only to accept that change explicitly.",
            }
          : {}),
        changes: merged.summary,
        conflicts: merged.conflicts,
        warnings: prepared.index.warnings,
        ready:
          !merged.conflicts.length && (!brokenLinks.length || allowBrokenLinks),
        newlyBrokenAuthoredLinks: brokenLinks,
      });
      process.exitCode = merged.conflicts.length || brokenLinks.length ? 2 : 0;
    } else {
      const index = await saveStoreCheckpoint(
        store,
        named >= 0
          ? (args[named + 1] ?? "Imported architecture")
          : "Imported architecture",
        loaded.root,
        prepared.documents,
        prepared.index,
        head?.id ?? null,
        { skipUnchanged: named < 0 },
      );
      writeImport({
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
      });
      process.exitCode = brokenLinks.length ? 2 : 0;
    }
  } finally {
    closeArchitectureStore(store);
  }
}

/** The architecture bundle a source file holds, or null for any other source. */
async function architectureBundle(source: string) {
  if (!source.endsWith(".json") || !(await stat(source)).isFile()) return null;
  let value: unknown;
  try {
    value = JSON.parse(await readFile(source, "utf8"));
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
  const { bundleSchema } = await import("../architecture/schema.js");
  return bundleSchema.parse(value);
}
