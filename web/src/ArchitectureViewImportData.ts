// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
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
  const [historyPreview, setHistoryPreview] = useState<{
    token: string;
    revisions: number;
    documents: number;
    versions: number;
    codeLinks: number;
    hasDraft: boolean;
    keepsCurrent: boolean;
  } | null>(null);
  const [importPreview, setImportPreview] = useState<
    import("zod").infer<typeof importPreviewSchema> | null
  >(null);
  const [files, setFiles] = useState<File[]>([]);
  const [attachmentRead, setAttachmentRead] = useState<AbortController>();
  useEffect(() => () => attachmentRead?.abort(), [attachmentRead]);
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
  async function readAttachments(
    items: Parameters<typeof importAttachments>[0],
    onProgress: (percent: number) => void,
  ) {
    if (!items.length) return [];
    const controller = new AbortController();
    setAttachmentRead(controller);
    try {
      return await importAttachments(items, controller.signal, onProgress);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      setNotice("Preview cancelled. Your folder selection is unchanged.");
      return null;
    } finally {
      setAttachmentRead(undefined);
    }
  }
  async function importFiles(
    onProgress: (percent: number) => void,
    resolutions: import("zod").infer<
      typeof import("../../src/architecture/schema").importResolutionSchema
    >[] = [],
  ) {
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
          files.reduce((n, f) => n + f.size, 0) > 70 * 1024 * 1024
        )
          throw Error(
            "Select at most 4,096 files and 70 MiB of uploaded data.",
          );
        if (files.length > 1 && files.some((f) => f.size > 16 * 1024 * 1024))
          throw Error("Each architecture document must be at most 16 MiB.");
      }
      let documents = await Promise.all(
        selected.map(async ({ file, path }) => ({
          path,
          text: decodeUtf8(await file.arrayBuffer(), file.name),
        })),
      );
      if (folderMode && folderSelection?.kind === "ready") {
        const attachments = await readAttachments(
          folderSelection.attachments,
          onProgress,
        );
        if (!attachments) return;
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
      let history: unknown;
      if (
        !folderMode &&
        documents.length === 1 &&
        documents[0]!.path.toLowerCase().endsWith(".json")
      ) {
        try {
          const candidate: unknown = JSON.parse(
            documents[0]!.text.replace(/^\uFEFF/, ""),
          );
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
            history = candidate;
        } catch {
          /* Plain documents can include invalid JSON. */
        }
      }
      if (history) {
        const raw = await api("architecture/history-preview", history);
        if (
          !object(raw) ||
          typeof raw.token !== "string" ||
          typeof raw.revisions !== "number" ||
          typeof raw.documents !== "number" ||
          typeof raw.hasDraft !== "boolean" ||
          typeof raw.keepsCurrent !== "boolean"
        )
          throw Error("Invalid history preview");
        setHistoryPreview({
          token: raw.token,
          revisions: raw.revisions,
          documents: raw.documents,
          versions: typeof raw.versions === "number" ? raw.versions : 0,
          codeLinks: typeof raw.codeLinks === "number" ? raw.codeLinks : 0,
          hasDraft: raw.hasDraft,
          keepsCurrent: raw.keepsCurrent,
        });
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
      setImportPreview(
        importPreviewSchema.parse(
          await api("architecture/import-preview", {
            label,
            ...(bundle ? { bundle } : { documents }),
            source,
            mode: refreshSource ? "refresh" : "add",
            resolutions,
          }),
        ),
      );
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setError(String(e));
    } finally {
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
    cancelPreview: attachmentRead ? () => attachmentRead.abort() : undefined,
    importFiles,
    commitImport,
    commitHistory,
  };
}

export type ArchitectureImport = ReturnType<typeof useArchitectureImport>;
