// SPDX-License-Identifier: MIT
// Studio's source-contract catalogues: capture for a project or selected
// import closures, a small cache of recent snapshots, bounded metadata pages
// and the source selections a plan review records.
import { analyseInWorker } from "../cli/coordinator.js";
import { loadConfig } from "../project/config.js";
import { staleSourcesAsync } from "../language/project.js";
import {
  sourceExpectations,
  type SourceCatalogue,
} from "../architecture/source-contracts.js";
import {
  sourceSelectionSchema,
  type SourceSelection,
} from "../shared/source-contracts.js";
import { hash, json } from "../shared/identity.js";
import { StudioError } from "./errors.js";
import type { ProjectView } from "./protocol.js";

type SourceEntry = SourceCatalogue["entries"][number];
type SourceMetadata = Omit<SourceEntry, "source" | "declaration">;
/** Catalogue entry without its source text and declaration, for bounded pages. */
export function sourceMetadata(entry: SourceEntry): SourceMetadata {
  const metadata: Partial<SourceEntry> = { ...entry };
  delete metadata.source;
  delete metadata.declaration;
  return metadata as SourceMetadata;
}

/** What the catalogues borrow from the Studio service that owns them. */
export interface SourceCatalogueHost {
  isClosed(): boolean;
  project(): Promise<ProjectView>;
  path(name: string): Promise<string>;
  /** Registers a cancellable capture so closing Studio aborts and awaits it. */
  trackTrial<T>(abort: AbortController, done: Promise<T>): Promise<T>;
}
export interface SourceCatalogues {
  catalogues: Map<
    string,
    {
      schema: "pymtheg.source-contracts/v1";
      snapshotId: string;
      entries: {
        id: string;
        symbolId: string;
        name: string;
        kind: "type" | "resource" | "op" | "rule" | "flow" | "machine";
        file: string;
        signature: string;
        declaration: string;
        declarationHash: string;
        sourceHash: string;
        source: string;
        start: number;
        end: number;
        modelStatus: "incomplete" | "checked" | "ambiguous";
        snapshotId: string;
        replacementHash?: string | undefined;
      }[];
      dependencies: { from: string; to: string; kind: string }[];
      incompleteFiles: string[];
      diagnostics: { file: string; code: string; message: string }[];
      meaning: string;
      history?:
        | {
            id: string;
            symbolId: string;
            name: string;
            kind: "type" | "resource" | "op" | "rule" | "flow" | "machine";
            file: string;
            signature: string;
            declaration: string;
            declarationHash: string;
            sourceHash: string;
            source: string;
            start: number;
            end: number;
            modelStatus: "incomplete" | "checked" | "ambiguous";
            snapshotId: string;
            replacementHash?: string | undefined;
          }[]
        | undefined;
      missingFiles?: string[] | undefined;
    }
  >;
  files: Map<string, { file: string; hash: string }[]>;
  key: { key: string; id: string } | null;
  readonly root: string;
  readonly host: SourceCatalogueHost;
}
export function createSourceCatalogues(
  root: string,
  host: SourceCatalogueHost,
): SourceCatalogues {
  return {
    catalogues: new Map<string, SourceCatalogue>(),
    files: new Map<string, { file: string; hash: string }[]>(),
    key: null,
    root,
    host,
  };
}
export function get(
  sources: SourceCatalogues,
  snapshotId: string,
): SourceCatalogue | undefined {
  return sources.catalogues.get(snapshotId);
}

export async function capture(
  sources: SourceCatalogues,
  signal: AbortSignal,
  file?: string,
  selection?: { project: ProjectView; additionalFiles: string[] },
): Promise<SourceCatalogue> {
  if (sources.host.isClosed()) throw new StudioError(503, "Studio is closing");
  const abort = new AbortController();
  const combined = AbortSignal.any([signal, abort.signal]);
  const work = (async (): Promise<SourceCatalogue> => {
    const project = selection?.project ?? (await sources.host.project());
    combined.throwIfAborted();
    const scopeFile =
      file ??
      (project.files.length > 2048 ? project.files[0]?.path : undefined);
    const key = hash(
      json({
        files: project.files.map((f) => [f.path, f.hash]),
        config: project.configHash,
        scopeFile,
        additionalFiles: selection?.additionalFiles,
      }),
    );
    const previous =
      sources.key?.key === key
        ? sources.catalogues.get(sources.key.id)
        : undefined;
    const knownHashes = new Map(
      project.files.map((source) => [source.path, source.hash]),
    );
    if (
      previous &&
      sources.files.has(previous.snapshotId) &&
      previous.entries.every(
        (entry) => knownHashes.get(entry.file) === entry.sourceHash,
      ) &&
      (!scopeFile || !!knownHashes.get(scopeFile)) &&
      !(
        await staleSourcesAsync(
          sources.files.get(previous.snapshotId)!,
          combined,
        )
      ).length
    )
      return previous;
    const entry = scopeFile ?? project.files[0]?.path;
    if (!entry) {
      const empty: SourceCatalogue = {
        schema: "pymtheg.source-contracts/v1",
        snapshotId: hash("empty source catalogue"),
        entries: [],
        dependencies: [],
        incompleteFiles: [],
        diagnostics: (project.inventoryWarnings ?? []).map((message) => ({
          file: ".",
          code: "L003",
          message,
        })),
        meaning:
          "No readable source is available. This is not a verification result.",
      };
      sources.catalogues.set(empty.snapshotId, empty);
      sources.key = { key, id: empty.snapshotId };
      return empty;
    }
    const checked = await analyseInWorker({
      file: await sources.host.path(entry),
      signal: combined,
      workerData: {
        root: sources.root,
        projectWide: !scopeFile,
        sourcePolicy: project.config.sources,
        sourceContracts: true,
        additionalEntries: await Promise.all(
          (selection?.additionalFiles ?? []).map((path) =>
            sources.host.path(path),
          ),
        ),
      },
    });
    combined.throwIfAborted();
    if (!checked.ir)
      throw new StudioError(
        409,
        checked.report.diagnostics[0]?.message ??
          "Source catalogue could not be checked",
      );
    const catalogue = checked.sourceCatalogue;
    if (!catalogue)
      throw new StudioError(500, "Source worker returned no catalogue");
    combined.throwIfAborted();
    if ((await loadConfig(sources.root)).hash !== project.configHash)
      throw new StudioError(
        409,
        "Project configuration changed during source capture. Refresh the source choices.",
      );
    if ((await staleSourcesAsync(checked.ir.snapshot.sources, combined)).length)
      throw new StudioError(
        409,
        "Source changed during catalogue capture. Refresh the source choices.",
      );
    catalogue.diagnostics.push(
      ...(project.inventoryWarnings ?? []).map((message) => ({
        file: ".",
        code: "L003",
        message,
      })),
    );
    if (scopeFile)
      catalogue.diagnostics.push({
        file: scopeFile,
        code: "scope",
        message: selection?.additionalFiles.length
          ? `Source choices cover ${selection.additionalFiles.length + 1} selected source files and their shared import closure.`
          : `Source choices cover ${scopeFile} and its imports. Choose another source file for other components.`,
      });
    if (Buffer.byteLength(json(catalogue)) > 32 * 1024 * 1024)
      throw new StudioError(
        413,
        "Source catalogue exceeds 32 MiB; select a smaller source file or narrow the project sources.",
      );
    sources.catalogues.set(catalogue.snapshotId, catalogue);
    sources.files.set(
      catalogue.snapshotId,
      checked.ir.snapshot.sources.map((source) => ({
        file: source.file,
        hash: source.hash,
      })),
    );
    while (sources.files.size > 3)
      sources.files.delete(sources.files.keys().next().value!);
    while (sources.catalogues.size > 3)
      sources.catalogues.delete(sources.catalogues.keys().next().value!);
    sources.key = { key, id: catalogue.snapshotId };
    return catalogue;
  })();
  return sources.host.trackTrial(abort, work);
}

export async function page(
  sources: SourceCatalogues,
  options: {
    snapshotId?: string;
    file?: string;
    query?: string;
    offset?: number;
    limit?: number;
    targets?: string[] | undefined;
  },
  signal: AbortSignal,
) {
  const offset = options.offset ?? 0,
    limit = options.limit ?? 20;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new StudioError(
      400,
      "Choose a nonnegative offset and a page of 1–100 source contracts",
    );
  if (offset && !options.snapshotId)
    throw new StudioError(
      400,
      "Continue source-contract pages with their snapshotId",
    );
  const catalogue = options.snapshotId
    ? sources.catalogues.get(options.snapshotId)
    : options.targets?.length
      ? await captureSelection(sources, signal, options.targets)
      : await capture(sources, signal, options.file);
  if (!catalogue)
    throw new StudioError(
      409,
      "This source catalogue has expired; refresh its first page",
    );
  const query = (options.query ?? "").toLowerCase();
  if (query.length > 256)
    throw new StudioError(400, "Source query exceeds 256 characters");
  const matches = catalogue.entries.filter((e) =>
    (e.name + " " + e.file + " " + e.id).toLowerCase().includes(query),
  );
  const items = [];
  let bytes = 0;
  for (const entry of matches.slice(offset, offset + limit)) {
    const metadata = sourceMetadata(entry);
    const size = Buffer.byteLength(json(metadata));
    if (bytes + size > 96 * 1024) break;
    items.push(metadata);
    bytes += size;
  }
  if (offset < matches.length && !items.length)
    throw new StudioError(
      413,
      "This source contract metadata exceeds the page budget; inspect its source directly",
    );
  return {
    snapshotId: catalogue.snapshotId,
    meaning: catalogue.meaning,
    total: matches.length,
    offset,
    items,
    complete:
      catalogue.diagnostics.length === 0 &&
      catalogue.entries.every((e) => e.modelStatus === "checked"),
    nextOffset:
      offset + items.length < matches.length ? offset + items.length : null,
    notices: catalogue.diagnostics.slice(0, 20).map((d) => ({
      ...d,
      message:
        d.message.length > 1000 ? d.message.slice(0, 1000) + "…" : d.message,
    })),
    noticeCount: catalogue.diagnostics.length,
    incompleteFiles: catalogue.incompleteFiles.slice(0, 20),
    incompleteFileCount: catalogue.incompleteFiles.length,
  };
}

export function selection(
  sources: SourceCatalogues,
  snapshotId: string,
  targets: string[],
): SourceSelection {
  const catalogue = sources.catalogues.get(snapshotId);
  if (!catalogue)
    throw new StudioError(
      409,
      "The source choices expired. Refresh the components to select the current source.",
    );
  const entries = new Map(catalogue.entries.map((entry) => [entry.id, entry]));
  if (
    targets.some(
      (id) => !entries.has(id) || entries.get(id)!.modelStatus === "ambiguous",
    )
  )
    throw new StudioError(
      409,
      "A selected source component is missing or ambiguous. Remove its link or find a replacement before reviewing. Existing historical links can be saved without a new source review.",
    );
  const expectations = sourceExpectations(catalogue, targets);
  return sourceSelectionSchema.parse({
    schema: "pymtheg.source-selection/v1",
    targets,
    expectations,
    textHashes: Object.fromEntries(
      Object.keys(expectations).map((id) => [
        id,
        hash(entries.get(id)!.source),
      ]),
    ),
  });
}

/** Large projects check the selected import closures, never an arbitrary first file. */
export async function captureSelection(
  sources: SourceCatalogues,
  signal: AbortSignal,
  targets: readonly string[],
): Promise<SourceCatalogue> {
  const project = await sources.host.project();
  const files = [
    ...new Set(targets.map((id) => id.slice(7, id.lastIndexOf("#")))),
  ].sort();
  const known = new Set(project.files.map((f) => f.path));
  if (project.files.length <= 2048 && files.every((file) => known.has(file)))
    return capture(sources, signal);
  if (files.length > 500)
    throw new StudioError(
      413,
      "A source review supports up to 500 linked roots; split this plan into smaller components.",
    );
  const available: string[] = [];
  for (const file of files) {
    signal.throwIfAborted();
    if (!known.has(file)) {
      try {
        await sources.host.path(file);
      } catch (error) {
        if (error instanceof StudioError && error.status === 404) continue;
        throw error;
      }
    }
    available.push(file);
  }
  let result = available.length
    ? await capture(sources, signal, available[0], {
        project,
        additionalFiles: available.slice(1),
      })
    : null;
  result ??= {
    schema: "pymtheg.source-contracts/v1",
    snapshotId: hash("missing source targets:" + JSON.stringify(files)),
    entries: [],
    dependencies: [],
    diagnostics: (project.inventoryWarnings ?? []).map((message) => ({
      file: ".",
      code: "L003",
      message,
    })),
    incompleteFiles: [],
    meaning: "No selected source target is currently available.",
  };
  sources.catalogues.set(result.snapshotId, result);
  while (sources.catalogues.size > 3)
    sources.catalogues.delete(sources.catalogues.keys().next().value!);
  return result;
}

export function clear(sources: SourceCatalogues): void {
  sources.catalogues.clear();
  sources.files.clear();
  sources.key = null;
}
