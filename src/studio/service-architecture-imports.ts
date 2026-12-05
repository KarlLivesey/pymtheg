// SPDX-License-Identifier: MIT
// Architecture imports for Studio: previewed and direct document or bundle
// imports, and history archives, each committed through one write at a time.
import { randomUUID } from "node:crypto";
import { sharedSourceLabel } from "../storage/paths.js";
import { errorMessage } from "../shared/error-message.js";
import { hash } from "../shared/identity.js";
import { decodeObservation } from "../implementation/storage.js";
import { preserveInventoryLocation } from "../architecture/import-policy.js";
import { bundleContentMatches } from "../architecture/manifest.js";
import {
  mergeArchitectureImport,
  sourceRegistry,
  type ImportSource,
} from "../architecture/import-merge.js";
import type { validateHistory } from "../architecture/history.js";
import { newlyBrokenAuthoredLinks } from "../architecture/work.js";
import {
  historyInWorker,
  prepareAndIndexInWorker,
} from "../architecture/runner.js";
import {
  importSourceSchema,
  importPreviewSchema,
  importResolutionSchema,
  documentSchema,
  bundleSchema,
  type ArchitectureDocument,
} from "../architecture/schema.js";
import { StudioError } from "./errors.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";
import * as architectureAccess from "./service-architecture-access.js";
import {
  commitStoreHistory,
  readStoreDocument,
  readStoreIndexAsync,
  saveStoreCheckpoint,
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
      if (bundle) {
        try {
          decodeObservation(bundle.documents);
        } catch {
          throw new StudioError(
            400,
            "Bundle contains an invalid code version. Nothing was imported; re-export a healthy version.",
          );
        }
      }
      const documents = bundle
        ? bundle.documents
        : documentSchema.array().min(1).max(4096).parse(raw.documents);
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
        head = store ? await readStoreIndexAsync(store) : undefined;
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
        prepared = await prepareAndIndexInWorker(
          current,
          merged.documents,
          owned,
        ),
        index = prepared.index;
      if (owned.aborted) throw new StudioError(409, "Import preview cancelled");
      const preview = importPreviewSchema.parse({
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
        warnings: index.warnings,
      });
      imports.preparedImport = merged.conflicts.length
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
      if (!plan || plan.preview.token !== token)
        throw new StudioError(
          409,
          "This import preview is no longer available. Preview the files again.",
        );
      const store = (await architectureAccess.open(
        imports.architecture,
        true,
      ))!;
      if (owned.aborted) throw new StudioError(409, "Import cancelled");
      const result = await saveStoreCheckpoint(
        store,
        plan.preview.label,
        plan.preview.source.label,
        plan.documents,
        plan.index,
        plan.preview.baseRevision,
        { skipUnchanged: plan.preview.mode === "refresh" },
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
  const store = (await architectureAccess.open(imports.architecture, true))!,
    head = await readStoreIndexAsync(store),
    current = head
      ? head.documents.map((d) => readStoreDocument(store, head.id, d.path))
      : [];
  source = { ...source, label: sharedSourceLabel(imports.root, source.label) };
  const merged = mergeArchitectureImport(current, documents, source, mode),
    prepared = await prepareAndIndexInWorker(current, merged.documents, owned),
    index = prepared.index;
  if (owned.aborted) throw new StudioError(409, "Import cancelled");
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
  try {
    decodeObservation(bundle.documents);
  } catch {
    throw new StudioError(
      400,
      "Bundle contains an invalid code version. Nothing was imported; re-export a healthy version.",
    );
  }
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
        head =
          (store ? await readStoreIndexAsync(store) : undefined)?.id ?? null;
      if (owned.aborted)
        throw new StudioError(409, "History preview cancelled");
      const token = randomUUID();
      imports.preparedHistory = { token, archive, head };
      return {
        token,
        revisions: archive.revisions.length,
        documents: archive.blobs.length,
        hasDraft: !!archive.draft,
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
      return result;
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
      return commitStoreHistory(store, archive, undefined, owned);
    },
  );
}

/** Forgets prepared previews, so a closed Studio commits nothing. */
export function clear(imports: ArchitectureImports): void {
  imports.preparedImport = null;
  imports.preparedHistory = null;
}
