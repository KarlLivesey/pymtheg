// SPDX-License-Identifier: MIT
import { architectureLimits } from "../../src/architecture/limits";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { useChanged } from "./useChanged";
import { api, apiJson } from "./api";
import {
  folderInventory,
  withImportInventory,
} from "../../src/architecture/import-policy";
import {
  importPreviewSchema,
  importSourceSchema,
} from "../../src/architecture/schema";
import { decodeUtf8 } from "../../src/shared/text";
import { object } from "./ArchitectureViewData";
import { importAttachments } from "./importAttachments";

const emptyFilters = { include: "", exclude: "" };

const count = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const historyPreviewSchema = z.object({
  token: z.string(),
  revisions: count,
  activeDocuments: count,
  active: digest,
  contentHash: digest,
  verificationRuns: count,
  versions: count,
  codeLinks: count,
  hasDraft: z.boolean(),
  keepsCurrent: z.boolean(),
});

function newFolderPatterns(filters: typeof emptyFilters) {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const include = lines(filters.include);
  const exclude = lines(filters.exclude);
  const patterns = {
    ...(include.length ? { include } : {}),
    ...(exclude.length ? { exclude } : {}),
  };
  if (
    !importSourceSchema
      .pick({ include: true, exclude: true })
      .safeParse(patterns).success
  )
    throw Error(
      "Use at most 1,000 patterns per field and 4,096 characters per pattern.",
    );
  return patterns;
}

type PreviewStage = "files" | "attachments" | "history" | "documents";

async function readDocument(file: File, signal: AbortSignal) {
  const reader = new FileReader();
  const stop = () => reader.abort();
  signal.addEventListener("abort", stop);
  try {
    await new Promise<void>((resolve) => {
      reader.onloadend = () => resolve();
      reader.readAsArrayBuffer(file);
    });
    signal.throwIfAborted();
    if (reader.error) throw reader.error;
    if (!(reader.result instanceof ArrayBuffer))
      throw Error("Could not read " + file.name);
    return decodeUtf8(reader.result, file.name);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * The chosen import files or folder, its previews and the commits that save
 * them. A preview describes one choice of files and label.
 */
export function useArchitectureImport({
  label,
  sources,
  setBusy,
  setError,
  setNotice,
  load,
  refreshDraft,
}: {
  label: string;
  sources: import("zod").infer<typeof importSourceSchema>[];
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
  load: () => Promise<unknown>;
  refreshDraft: () => void;
}) {
  const [importing, setImporting] = useState(false);
  const [refreshSource, setRefreshSource] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [uploadId, setUploadId] = useState(() => crypto.randomUUID());
  const [historyPreview, setHistoryPreview] = useState<z.infer<
    typeof historyPreviewSchema
  > | null>(null);
  const [importPreview, setImportPreview] = useState<
    import("zod").infer<typeof importPreviewSchema> | null
  >(null);
  const [files, setFiles] = useState<File[]>([]);
  const [previewRead, setPreviewRead] = useState<AbortController>();
  const [stage, setStage] = useState<PreviewStage>("files");
  useEffect(() => () => previewRead?.abort(), [previewRead]);
  const [chooseFolder, setFolderMode] = useState(false);
  const [filters, setFilters] = useState(emptyFilters);
  const retained = sources.find((source) => source.id === refreshSource);
  const requiresFolder = Boolean(
    retained?.include || retained?.exclude || retained?.attach,
  );
  const folderMode = requiresFolder || chooseFolder;
  // Closing the form or switching modes discards the native file input.
  if (useChanged([importing, folderMode]) && files.length) setFiles([]);
  // A preview only applies to the selection and labels it was made with.
  if (
    useChanged([files, label, folderMode, refreshSource, sourceName, filters])
  ) {
    setImportPreview(null);
    setHistoryPreview(null);
  }
  const folderSelection = useMemo(() => {
    if (!folderMode || !files.length) return null;
    try {
      const root = files[0]!.webkitRelativePath.split("/")[0];
      if (
        !root ||
        files.some(
          (file) =>
            !file.webkitRelativePath.includes("/") ||
            file.webkitRelativePath.split("/")[0] !== root,
        )
      )
        throw Error("Choose one folder, or switch to individual files.");
      const candidates = files.map((file) => ({
        file,
        path: file.webkitRelativePath.split("/").slice(1).join("/"),
      }));
      const patterns = retained ? {} : newFolderPatterns(filters);
      const inventory = folderInventory(
          candidates.map(({ file, path }) => ({ path, bytes: file.size })),
          retained?.selection,
          {
            ...patterns,
            ...(retained?.include ? { include: retained.include } : {}),
            ...(retained?.exclude ? { exclude: retained.exclude } : {}),
            ...(retained?.attach ? { attach: retained.attach } : {}),
            attachLarge:
              retained?.kind === "folder" &&
              retained.selection !== "project-documents",
          },
        ),
        included = new Set(inventory.included),
        attached = new Set(inventory.attachments);
      return {
        kind: "ready" as const,
        root,
        patterns,
        inventory,
        selected: candidates.filter((item) => included.has(item.path)),
        attachments: candidates.filter((item) => attached.has(item.path)),
      };
    } catch (error) {
      return { kind: "error" as const, message: String(error) };
    }
  }, [files, folderMode, retained, filters]);
  async function importFiles(
    onProgress: (percent: number) => void,
    resolutions: import("zod").infer<
      typeof import("../../src/architecture/schema").importResolutionSchema
    >[] = [],
  ) {
    const controller = new AbortController();
    const { signal } = controller;
    setPreviewRead(controller);
    setStage("files");
    // Keep unresolved choices for retry, but discard any previous save token.
    if (!importPreview?.conflicts.length) setImportPreview(null);
    setHistoryPreview(null);
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (refreshSource && !retained)
        throw Error("Choose an existing source to refresh.");
      let selected = files.map((file) => ({ file, path: file.name }));
      if (folderMode) {
        if (folderSelection?.kind !== "ready")
          throw Error(folderSelection?.message ?? "Choose a folder first");
        selected = folderSelection.selected;
      } else {
        if (
          files.length > 4096 ||
          files.reduce((n, f) => n + f.size, 0) > architectureLimits.uploadBytes
        )
          throw Error(
            "Select at most 4,096 files and 140 MiB of uploaded data.",
          );
        if (files.length > 1 && files.some((f) => f.size > 16 * 1024 * 1024))
          throw Error("Each architecture document must be at most 16 MiB.");
      }
      let documents = await Promise.all(
        selected.map(async ({ file, path }) => ({
          path,
          text: await readDocument(file, signal),
        })),
      );
      if (folderMode && folderSelection?.kind === "ready") {
        if (folderSelection.attachments.length) setStage("attachments");
        const attachments = await importAttachments(
          folderSelection.attachments,
          signal,
          onProgress,
        );
        signal.throwIfAborted();
        documents = withImportInventory(
          documents,
          folderSelection.root,
          folderSelection.inventory.excluded,
          refreshSource || "upload:" + uploadId,
          folderSelection.inventory.excludedOmitted,
          attachments,
        );
      }
      let bundle: unknown;
      let historyJson: string | undefined;
      if (
        !folderMode &&
        documents.length === 1 &&
        documents[0]!.path.toLowerCase().endsWith(".json")
      ) {
        try {
          const json = documents[0]!.text.replace(/^\uFEFF/, "");
          const candidate: unknown = JSON.parse(json);
          if (
            object(candidate) &&
            [
              "pymtheg.architecture-bundle/v1",
              "pymtheg.architecture-bundle/v2",
              "pymtheg.architecture-bundle/v3",
            ].includes(String(candidate.schema))
          )
            bundle = candidate;
          if (
            object(candidate) &&
            [
              "pymtheg.architecture-history/v1",
              "pymtheg.architecture-history/v2",
              "pymtheg.architecture-history/v3",
              "pymtheg.architecture-history/v4",
            ].includes(String(candidate.schema))
          )
            historyJson = json;
        } catch {
          /* Plain documents can include invalid JSON. */
        }
      }
      if (historyJson) {
        setStage("history");
        // The whole archive is the request body. Avoid serializing it again.
        const raw = await apiJson(
          "architecture/history-preview",
          { body: historyJson },
          signal,
        );
        signal.throwIfAborted();
        const preview = historyPreviewSchema.safeParse(raw);
        if (!preview.success) throw Error("Invalid history preview");
        setHistoryPreview(preview.data);
        return;
      }
      // On refresh the registry keeps its patterns. Only new folders send them.
      const source = retained
        ? {
            id: retained.id,
            label: retained.label,
            kind: retained.kind,
            ...(retained.selection ? { selection: retained.selection } : {}),
          }
        : {
            id: "upload:" + uploadId,
            label:
              sourceName.trim() ||
              (folderMode
                ? folderSelection?.kind === "ready"
                  ? folderSelection.root
                  : "Folder"
                : files
                    .map((f) => f.name)
                    .join(", ")
                    .slice(0, 160)),
            kind: folderMode ? "folder" : "upload",
            ...(folderSelection?.kind === "ready"
              ? folderSelection.patterns
              : {}),
          };
      setStage("documents");
      const raw = await api(
        "architecture/import-preview",
        {
          label,
          ...(bundle ? { bundle } : { documents }),
          source,
          mode: refreshSource ? "refresh" : "add",
          resolutions,
        },
        signal,
      );
      signal.throwIfAborted();
      setImportPreview(importPreviewSchema.parse(raw));
    } catch (e) {
      if (signal.aborted) {
        setNotice("Preview cancelled. Your selection is unchanged.");
      } else {
        controller.abort();
        setError(String(e));
      }
    } finally {
      setPreviewRead(undefined);
      setBusy(false);
    }
  }
  async function commitImport() {
    if (!importPreview) return;
    setBusy(true);
    setError("");
    try {
      await api("architecture/import-commit", { token: importPreview.token });
      await load();
      setImporting(false);
      setUploadId(crypto.randomUUID());
      setSourceName("");
      setFilters(emptyFilters);
      setImportPreview(null);
      setNotice(
        "Architecture updated. Native planning work was retained; imported claims remain unverified.",
      );
    } catch (error) {
      setError(String(error));
      setImportPreview(null);
    } finally {
      setBusy(false);
    }
  }
  async function commitHistory() {
    if (!historyPreview) return;
    setBusy(true);
    setError("");
    try {
      await api("architecture/history-commit", { token: historyPreview.token });
      await load();
      setImporting(false);
      setHistoryPreview(null);
      refreshDraft();
      setNotice(
        "History imported. Revisions and original labels were retained. Any imported unfinished draft is available to recover below.",
      );
    } catch (error) {
      setError(String(error));
      setHistoryPreview(null);
    } finally {
      setBusy(false);
    }
  }
  return {
    importing,
    setImporting,
    refreshSource,
    setRefreshSource,
    requiresFolder,
    sourceName,
    setSourceName,
    historyPreview,
    importPreview,
    files,
    setFiles,
    folderMode,
    setFolderMode,
    filters,
    setFilters,
    folderSelection,
    previewStage: previewRead ? stage : undefined,
    cancelPreview: () => previewRead?.abort(),
    importFiles,
    commitImport,
    commitHistory,
  };
}

export type ArchitectureImport = ReturnType<typeof useArchitectureImport>;
