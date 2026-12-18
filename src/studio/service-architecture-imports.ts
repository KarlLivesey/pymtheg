// SPDX-License-Identifier: MIT
// Architecture imports for Studio: previewed and direct document or bundle
// imports, and history archives, each committed through one write at a time.
import { previewCapacity } from "../architecture/capacity.js";
import { randomUUID } from "node:crypto";
import { sharedSourceLabel } from "../storage/paths.js";
import { errorMessage } from "../shared/error-message.js";
import { hash } from "../shared/identity.js";
import { preserveInventoryLocation } from "../architecture/import-policy.js";
import { bundleContentMatches } from "../architecture/manifest.js";
import {
  ArchitectureConflict,
  mergeArchitectureImport,
  sourceRegistry,
  type ImportSource,
} from "../architecture/import-merge.js";
import { removedRecordsInUse } from "../architecture/planning-integrity.js";
import {
  historySummary,
  type validateHistory,
} from "../architecture/history.js";
import type { ArchitectureView } from "../architecture/view.js";
import { newlyBrokenAuthoredLinks } from "../architecture/work.js";
import { historyInWorker } from "../architecture/runner.js";
import { importRuns } from "../mcp/run-history.js";
import { prepareDesign } from "./prepare-design.js";
import {
  importSourceSchema,
  importPreviewSchema,
  importResolutionSchema,
  documentSchema,
  nonCanonicalDocumentPath,
  bundleSchema,
  type ArchitectureDocument,
  type FrozenIndex,
} from "../architecture/schema.js";
import { StudioError } from "./errors.js";
import { invalidPlanIn } from "../architecture/plan-text.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";
import {
  checkStoredDocuments,
  commitStoreHistory,
  readStoreDocument,
  readStoreRowsView,
  saveStoreCheckpoint,
  type ArchitectureStore,
} from "../architecture/store.js";
export interface ArchitectureImports {
  preparedHistory: {
    token: string;
    archive: ReturnType<typeof validateHistory>;
    head: string | null;
  } | null;
  preparedImport: {
    preview: import("zod").infer<typeof importPreviewSchema>;
    documents: ArchitectureDocument[];
    index: import("../architecture/schema.js").ArchitectureIndex;
  } | null;
  readonly root: string;
  readonly architecture: ArchitectureAccess;
}
/** Why an import may not save: it would remove planning records that work
 * still uses (an active code link, or a live entry in the open version), as
 * an edit may not. Null when it removes none of them. */
export function importRemovesRecordsInUse(
  store: ArchitectureStore,
  head: ArchitectureView | null | undefined,
  index: FrozenIndex,
): string | null {
  const used = head ? removedRecordsInUse(store, head, index) : null;
  return used && used.replace("This edit", "This import");
}

export function createArchitectureImports(
  root: string,
  architecture: ArchitectureAccess,
): ArchitectureImports {
  return {
    preparedHistory: null,
    preparedImport: null,
    root,
    architecture,
  };
}
export async function previewArchitectureImport(
  imports: ArchitectureImports,
  label: string,
  raw: {
    documents?: unknown;
    bundle?: unknown;
    source?: unknown;
    mode?: unknown;
    resolutions?: unknown;
  },
  signal: AbortSignal,
) {
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      imports.preparedImport = null;
      imports.preparedHistory = null;
      if (!label.trim() || label.length > 160)
        throw new StudioError(
          400,
          "Choose a revision name of 1–160 characters",
        );
      const bundle =
        raw.bundle === undefined ? null : bundleSchema.parse(raw.bundle);
      const documents = bundle
        ? bundle.documents
        : documentSchema.array().min(1).max(4096).parse(raw.documents);
      const problem =
        nonCanonicalDocumentPath(documents.map((d) => d.path)) ??
        invalidPlanIn(documents);
      if (problem) throw new StudioError(400, problem);
      if (bundle && !bundleContentMatches(bundle))
        throw new StudioError(
          400,
          "Bundle content does not match its recorded checksum. Re-export older non-ASCII bundles from the originating locale.",
        );
      const source =
        raw.source === undefined
          ? {
              id: bundle
                ? "bundle:" + bundle.index.id
                : "upload:" +
                  hash(
                    documents
                      .map((d) => d.path)
                      .sort()
                      .join("\n"),
                  ),
              label: bundle?.revision?.label ?? "Uploaded documents",
              kind: bundle ? ("bundle" as const) : ("upload" as const),
            }
          : importSourceSchema.parse(raw.source);
      source.label = sharedSourceLabel(imports.root, source.label);
      const mode = raw.mode ?? "add";
      if (mode !== "add" && mode !== "refresh")
        throw new StudioError(400, "Choose add or refresh");
      const store = await architectureAccess.open(imports.architecture),
        head = store ? await readStoreRowsView(store) : undefined;
      const current = head
        ? head.documents.map((d) => readStoreDocument(store!, head.id, d.path))
        : [];
      if (
        mode === "refresh" &&
        !sourceRegistry(current).sources.some((s) => s.id === source.id)
      )
        throw new StudioError(400, "Choose an existing source to refresh");
      const merged = mergeArchitectureImport(
          current,
          preserveInventoryLocation(current, documents, source.id),
          source,
          mode,
          {
            collectConflicts: true,
            resolutions:
              raw.resolutions === undefined
                ? []
                : importResolutionSchema.array().parse(raw.resolutions),
          },
        ),
        prepared = await prepareDesign(current, merged.documents, owned, true),
        index = prepared.index;
      if (owned.aborted) throw new StudioError(409, "Import preview cancelled");
      const capacity = merged.conflicts.length
        ? null
        : await previewCapacity(
            imports.root,
            store,
            owned,
            (copy, inTransaction) =>
              saveStoreCheckpoint(
                copy,
                label,
                source.label,
                prepared.documents,
                index,
                head?.id ?? null,
                { skipUnchanged: mode === "refresh", inTransaction },
                owned,
              ),
          );
      const preview = importPreviewSchema.parse({
        capacity,
        token: randomUUID(),
        baseRevision: head?.id ?? null,
        label,
        source,
        mode,
        summary: merged.summary,
        conflicts: merged.conflicts,
        unresolvedLinks: index.edges.filter((e) => e.unresolved).length,
        newlyBrokenAuthoredLinks: newlyBrokenAuthoredLinks(
          head,
          index,
          prepared.documents,
        ),
        // Shown before commit; the commit refuses it.
        warnings: [
          ...index.warnings,
          ...(store ? [importRemovesRecordsInUse(store, head, index)] : []),
        ].filter((w): w is string => !!w),
      });
      imports.preparedImport =
        merged.conflicts.length || capacity?.blockedBy
          ? null
          : { preview, documents: prepared.documents, index };
      return preview;
    },
  );
}

export async function commitPreparedArchitectureImport(
  imports: ArchitectureImports,
  token: string,
  signal: AbortSignal,
) {
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      const plan = imports.preparedImport;
      if (!plan?.preview.capacity || plan.preview.token !== token)
        throw new StudioError(
          409,
          "This import preview is no longer available. Preview the files again.",
        );
      const store = (await architectureAccess.open(
        imports.architecture,
        true,
      ))!;
      if (owned.aborted) throw new StudioError(409, "Import cancelled");
      const head = await checkedHead(store);
      const inUse = importRemovesRecordsInUse(store, head, plan.index);
      if (inUse) throw new ArchitectureConflict(inUse);
      const result = await saveStoreCheckpoint(
        store,
        plan.preview.label,
        plan.preview.source.label,
        plan.documents,
        plan.index,
        plan.preview.baseRevision,
        {
          skipUnchanged: plan.preview.mode === "refresh",
          reserveBytes: plan.preview.capacity.retained.net,
        },
        owned,
      );
      imports.preparedImport = null;
      return result;
    },
  );
}

async function commitArchitectureImport(
  imports: ArchitectureImports,
  label: string,
  documents: ArchitectureDocument[],
  owned: AbortSignal,
  source: ImportSource,
  mode: "add" | "refresh",
) {
  if (owned.aborted) throw new StudioError(409, "Import cancelled");
  const problem =
    nonCanonicalDocumentPath(documents.map((d) => d.path)) ??
    invalidPlanIn(documents);
  if (problem) throw new StudioError(400, problem);
  const store = (await architectureAccess.open(imports.architecture, true))!,
    head = await readStoreRowsView(store),
    current = head
      ? head.documents.map((d) => readStoreDocument(store, head.id, d.path))
      : [];
  source = { ...source, label: sharedSourceLabel(imports.root, source.label) };
  const merged = mergeArchitectureImport(current, documents, source, mode),
    prepared = await prepareDesign(current, merged.documents, owned),
    index = prepared.index;
  if (owned.aborted) throw new StudioError(409, "Import cancelled");
  const inUse = importRemovesRecordsInUse(store, head, index);
  if (inUse) throw new ArchitectureConflict(inUse);
  return saveStoreCheckpoint(
    store,
    label,
    source.label,
    prepared.documents,
    index,
    head?.id ?? null,
    { skipUnchanged: mode === "refresh" },
    owned,
  );
}

export async function importArchitecture(
  imports: ArchitectureImports,
  label: string,
  documents: ArchitectureDocument[],
  signal: AbortSignal,
  options?: { source: ImportSource; mode: "add" | "refresh" },
) {
  const source = options?.source ?? {
    id:
      "upload:" +
      hash(
        documents
          .map((d) => d.path)
          .sort()
          .join("\n"),
      ),
    label: "Uploaded documents",
    kind: "upload" as const,
  };
  return architectureAccess.write(imports.architecture, signal, (owned) =>
    commitArchitectureImport(
      imports,
      label,
      documents,
      owned,
      source,
      options?.mode ?? "add",
    ),
  );
}

export async function importArchitectureBundle(
  imports: ArchitectureImports,
  label: string,
  raw: unknown,
  signal: AbortSignal,
) {
  const bundle = bundleSchema.parse(raw);
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      if (!bundleContentMatches(bundle))
        throw new StudioError(
          400,
          "Bundle content does not match its recorded identity",
        );
      return commitArchitectureImport(
        imports,
        label,
        bundle.documents,
        owned,
        {
          id: "bundle:" + bundle.index.id,
          label: bundle.revision?.label ?? "Imported architecture bundle",
          kind: "bundle",
        },
        "add",
      );
    },
  );
}

/** Where an import does not read the current documents to merge them,
 * verify their content here. A rows view can leave plan pages unread. */
async function checkedHead(store: ArchitectureStore | null) {
  if (!store) return null;
  const head = await readStoreRowsView(store);
  if (head?.nativeRows) checkStoredDocuments(store, head.id);
  return head;
}

export async function previewArchitectureHistory(
  imports: ArchitectureImports,
  raw: unknown,
  signal: AbortSignal,
) {
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      imports.preparedImport = null;
      imports.preparedHistory = null;
      let archive: Awaited<ReturnType<typeof historyInWorker>>;
      try {
        archive = await historyInWorker(raw, owned);
      } catch (error) {
        if (owned.aborted)
          throw new StudioError(
            409,
            "History preview cancelled. Nothing was imported.",
          );
        throw new StudioError(
          400,
          "History archive could not be validated. Nothing was imported. " +
            errorMessage(error),
        );
      }
      const store = await architectureAccess.open(imports.architecture),
        head = (await checkedHead(store))?.id ?? null;
      if (owned.aborted)
        throw new StudioError(409, "History preview cancelled");
      const token = randomUUID();
      imports.preparedHistory = { token, archive, head };
      const summary = historySummary(archive);
      return {
        token,
        revisions: summary.checkpoints,
        // Older clients receive the distinct texts across all revisions here.
        documents: archive.blobs.length,
        activeDocuments: summary.documents.length,
        active: summary.active,
        contentHash: summary.contentHash,
        verificationRuns: summary.verificationRuns,
        versions: summary.planVersions,
        // The import preview counts only active links.
        codeLinks: archive.design.codeLinks.filter((link) => !link.removed)
          .length,
        hasDraft: summary.hasDraft,
        keepsCurrent: head !== null,
      };
    },
  );
}

export async function commitArchitectureHistory(
  imports: ArchitectureImports,
  token: string,
  signal: AbortSignal,
) {
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      const prepared = imports.preparedHistory;
      if (!prepared || prepared.token !== token)
        throw new StudioError(
          409,
          "Preview this history archive again before importing.",
        );
      const store = (await architectureAccess.open(
        imports.architecture,
        true,
      ))!;
      if (owned.aborted) throw new StudioError(409, "History import cancelled");
      const result = await commitStoreHistory(
        store,
        prepared.archive,
        prepared.head,
        owned,
      );
      imports.preparedHistory = null;
      return {
        ...result,
        verificationRuns: importRuns(
          imports.root,
          prepared.archive.verification?.runs ?? [],
        ),
      };
    },
  );
}

export async function importArchitectureHistory(
  imports: ArchitectureImports,
  raw: unknown,
  signal: AbortSignal,
) {
  return architectureAccess.write(
    imports.architecture,
    signal,
    async (owned) => {
      if (owned.aborted) throw new StudioError(409, "History import cancelled");
      const store = (await architectureAccess.open(
        imports.architecture,
        true,
      ))!;
      if (owned.aborted) throw new StudioError(409, "History import cancelled");
      const archive = await historyInWorker(raw, owned);
      if (owned.aborted) throw new StudioError(409, "History import cancelled");
      // Kept verification runs merge as the design does, by every importer.
      return {
        ...(await commitStoreHistory(store, archive, undefined, owned)),
        verificationRuns: importRuns(
          imports.root,
          archive.verification?.runs ?? [],
        ),
      };
    },
  );
}

/** Forgets prepared previews, so a closed Studio commits nothing. */
export function clear(imports: ArchitectureImports): void {
  imports.preparedImport = null;
  imports.preparedHistory = null;
}
