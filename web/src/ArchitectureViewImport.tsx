// SPDX-License-Identifier: MIT
import { Button } from "./ui/Button";
import { capacitySummary } from "../../src/architecture/import-policy";
import { useState } from "react";
import { identity as publicIdentity } from "../../src/shared/identity-values";
import type { importSourceSchema } from "../../src/architecture/schema";
import type {
  folderInventory,
  SkipReason,
} from "../../src/architecture/import-policy";
import { AnalysisList } from "./AnalysisList";
import { ImportConflicts } from "./ImportConflicts";
import { ImportPaths } from "./ImportPaths";
import type { ArchitectureImport } from "./ArchitectureViewImportData";
import { SaveButton } from "./SaveButton";

function count(value: number, label: string) {
  return `${value} ${label}${value === 1 ? "" : "s"}`;
}

const previewLabels = {
  files: "Reading files…",
  attachments: "Checking attachments…",
  history: "Checking history archive…",
  documents: "Checking documents…",
};

const skipLabels: Record<SkipReason, string> = {
  "unsupported-type": "Hidden file or unsupported format",
  excluded: "Excluded by a pattern",
  "too-large": "Over the document size limit",
  "outside-selection": "Outside the selected scope",
  "generated-private": "Generated or private folder",
  "symbolic-link": "Symbolic link",
  "special-file": "Special file",
};

function FolderSummary({
  inventory,
}: {
  inventory: ReturnType<typeof folderInventory>;
}) {
  // The saved inventory groups directories and limits its list of paths.
  // The browser's discovery report counts every skipped file.
  const { included, attachments, skipped, bytes } = inventory;
  const reasons = Object.entries(skipped.counts);
  const examples = skipped.paths.slice(0, 50);
  return (
    <>
      <p>
        {included.length.toLocaleString()}{" "}
        {included.length === 1 ? "document" : "documents"} selected ·{" "}
        {skipped.total.toLocaleString()}{" "}
        {skipped.total === 1 ? "file" : "files"} skipped
      </p>
      {attachments.length > 0 && (
        <p>
          Attachments ({attachments.length}) stay in the source folder. Only
          their paths, sizes and SHA-256 hashes will be saved.
        </p>
      )}
      <details>
        <summary>Review folder selection</summary>
        <p>
          {bytes.toLocaleString()} {bytes === 1 ? "byte" : "bytes"} of document
          content.
        </p>
        {reasons.length > 0 && (
          <ul aria-label="Skipped files by reason">
            {reasons.map(([reason, count]) => (
              <li key={reason}>
                {skipLabels[reason as SkipReason]} ({count.toLocaleString()})
              </li>
            ))}
          </ul>
        )}
        {skipped.total > examples.length && (
          <p>Showing the first {examples.length} skipped files.</p>
        )}
        {examples.length > 0 && (
          <ul aria-label="Skipped file paths">
            {examples.map(({ path, reason }) => (
              <li key={path}>
                {path} — {skipLabels[reason]}
              </li>
            ))}
          </ul>
        )}
      </details>
    </>
  );
}

/** Chooses documents or a folder to import and reviews the preview. */
export function ArchitectureViewImport({
  imports,
  sources,
  label,
  onLabel: setLabel,
  busy,
  setError,
  onCancel,
}: {
  imports: ArchitectureImport;
  sources: import("zod").infer<typeof importSourceSchema>[];
  label: string;
  onLabel: (label: string) => void;
  busy: boolean;
  setError: (message: string) => void;
  /** Closes it; what was chosen is not kept. */
  onCancel: () => void;
}) {
  const {
    refreshSource,
    setRefreshSource,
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
    importFiles,
    commitImport,
    commitHistory,
  } = imports;
  const [percent, setPercent] = useState(0);
  return (
    <section className="architecture-import document-import">
      <h2>Bring the existing design with you</h2>
      <p>
        Select a catalogue and any supporting Markdown, JSON or text documents.
        Imported documents keep all their fields. Existing revisions remain
        available. Importing checks nothing: a record keeps the state that it
        gives itself.
      </p>
      <label>
        Import action
        {/* Opened from the header, wherever the page is scrolled: the form
            takes focus, which brings it into view. */}
        <select
          autoFocus
          aria-label="Import action"
          disabled={busy}
          value={refreshSource}
          onChange={(e) => setRefreshSource(e.target.value)}
        >
          <option value="">
            Add documents (keep existing sources and plans)
          </option>
          {sources.map((source) => (
            <option key={source.id} value={source.id}>
              Refresh {source.label}
            </option>
          ))}
        </select>
      </label>
      <p>
        Refreshing replaces or removes only that source’s documents. Local plans
        and other sources stay. Review the exact changes before saving.
      </p>
      {!refreshSource && (
        <label>
          Source name
          <input
            className="text-input"
            value={sourceName}
            disabled={busy}
            maxLength={160}
            placeholder="For example: Storage architecture"
            onChange={(e) => setSourceName(e.target.value)}
          />
        </label>
      )}
      <label>
        Revision name
        <input
          className="text-input"
          value={label}
          disabled={busy}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={folderMode}
          disabled={busy || imports.requiresFolder}
          onChange={(e) => {
            setFolderMode(e.target.checked);
            setError("");
          }}
        />{" "}
        Choose a folder
        {imports.requiresFolder && " (required for saved file patterns)"}
      </label>
      {folderMode && !refreshSource && (
        <details>
          <summary>
            Filter folder files
            {(filters.include.trim() || filters.exclude.trim()) &&
              " (filters applied)"}
          </summary>
          <p>
            Enter one relative path or pattern per line, such as docs/** or
            **/*.md. Leave Include blank for all supported documents. Exclude
            wins. Saving the import keeps these filters for refresh.
          </p>
          {(["include", "exclude"] as const).map((field) => (
            <label key={field}>
              {field === "include" ? "Include patterns" : "Exclude patterns"}
              <textarea
                rows={2}
                spellCheck={false}
                disabled={busy}
                value={filters[field]}
                onChange={(event) => {
                  setFilters({ ...filters, [field]: event.target.value });
                  setError("");
                }}
              />
            </label>
          ))}
        </details>
      )}
      <label>
        {folderMode ? "Architecture folder" : "Architecture files"}
        <input
          key={folderMode ? "folder" : "files"}
          type="file"
          disabled={busy}
          multiple
          {...(folderMode
            ? { webkitdirectory: "" }
            : {
                accept: `.json,.md,.txt,.svg,.dot,.html,${publicIdentity.extension}`,
              })}
          ref={(input) => {
            if (!input) return;
            // Picking the same paths can replace the File objects but fire
            // only cancel. Dismissing the picker keeps the original objects.
            const syncSelection = () => {
              const selected = Array.from(input.files ?? []);
              if (
                selected.length === files.length &&
                selected.every((file, index) => file === files[index])
              )
                return;
              setFiles(selected);
              setError("");
            };
            input.addEventListener("change", syncSelection);
            input.addEventListener("cancel", syncSelection);
            return () => {
              input.removeEventListener("change", syncSelection);
              input.removeEventListener("cancel", syncSelection);
            };
          }}
        />
      </label>
      {folderMode && folderSelection?.kind === "error" ? (
        <p role="alert">{folderSelection.message}</p>
      ) : folderMode && folderSelection?.kind === "ready" ? (
        <FolderSummary inventory={folderSelection.inventory} />
      ) : (
        <p>
          {files.length} {files.length === 1 ? "file" : "files"} selected
        </p>
      )}
      <button
        className="button primary"
        disabled={
          !files.length ||
          busy ||
          (folderMode &&
            (folderSelection?.kind !== "ready" ||
              (!folderSelection.selected.length &&
                !folderSelection.attachments.length)))
        }
        onClick={() => void importFiles(setPercent)}
      >
        {imports.previewStage
          ? previewLabels[imports.previewStage]
          : "Preview import"}
      </button>
      {imports.previewStage && (
        <button className="button secondary" onClick={imports.cancelPreview}>
          Cancel preview
        </button>
      )}
      {imports.previewStage === "attachments" && (
        <p>
          <progress
            aria-label="Attachment bytes checked"
            value={percent}
            max={100}
          />{" "}
          {percent}% of attachment bytes checked
        </p>
      )}
      {historyPreview && (
        <section aria-label="History import preview">
          <h3>Review history archive</h3>
          <p>
            {count(historyPreview.revisions, "named revision")} ·{" "}
            {count(historyPreview.activeDocuments, "active document")} ·{" "}
            {count(historyPreview.versions, "plan version")} ·{" "}
            {count(historyPreview.codeLinks, "active code link")} ·{" "}
            {count(historyPreview.verificationRuns, "saved verification run")} ·{" "}
            {historyPreview.hasDraft
              ? "unfinished draft included"
              : "no unfinished draft"}
          </p>
          <details>
            <summary>Archive checkpoint and document hash</summary>
            <p>
              Active checkpoint <code>{historyPreview.active}</code>
            </p>
            <p>
              Document set hash <code>{historyPreview.contentHash}</code>
            </p>
          </details>
          <p>
            {historyPreview.keepsCurrent
              ? "Your current architecture stays active. Archived revisions become available in history."
              : "The archive’s current revision becomes active."}{" "}
            Conflicting revision metadata or recovery text will stop the import
            without discarding either version.
          </p>
          <SaveButton
            look="primary"
            disabled={busy}
            onClick={() => void commitHistory()}
          >
            Import reviewed history
          </SaveButton>
        </section>
      )}
      {importPreview && (
        <section aria-label="Import preview">
          <h3>Review before saving</h3>
          {importPreview.capacity &&
            capacitySummary(importPreview.capacity).map((line) => (
              <p key={line}>{line}</p>
            ))}
          {importPreview.conflicts.length > 0 && (
            <ImportConflicts
              key={importPreview.token}
              conflicts={importPreview.conflicts}
              busy={busy}
              onReview={(choices) => void importFiles(setPercent, choices)}
            />
          )}
          <p>
            {importPreview.summary.added.length} added ·{" "}
            {importPreview.summary.changed.length} changed ·{" "}
            {importPreview.summary.removed.length} removed ·{" "}
            {importPreview.summary.keptNative.length} native documents retained
          </p>
          <p>
            {importPreview.unresolvedLinks} unresolved links in the resulting
            architecture. Existing revisions stay available.
          </p>
          {importPreview.warnings.length > 0 && (
            <section aria-label="Import identity warnings">
              <h4>Identity and coverage notices</h4>
              <AnalysisList
                label="Import notices"
                rows={importPreview.warnings}
              >
                {(warning, i) => <p key={i}>{warning}</p>}
              </AnalysisList>
            </section>
          )}
          {importPreview.newlyBrokenAuthoredLinks.length > 0 && (
            <div role="alert">
              <h4>New broken links in your plans</h4>
              <ul>
                {importPreview.newlyBrokenAuthoredLinks.map((link, i) => (
                  <li key={i}>
                    {link.name}: {link.target}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(
            [
              ["Added", importPreview.summary.added],
              ["Changed", importPreview.summary.changed],
              ["Removed from this source", importPreview.summary.removed],
              ["Native work retained", importPreview.summary.keptNative],
              ["Local edits retained", importPreview.summary.keptLocal],
              [
                "Shared source documents retained",
                importPreview.summary.keptShared,
              ],
              [
                "Existing documents adopted by source",
                importPreview.summary.adopted,
              ],
            ] as const
          ).map(
            ([title, paths]) =>
              paths.length > 0 && (
                <ImportPaths
                  key={importPreview.token + title}
                  title={title}
                  paths={paths}
                />
              ),
          )}
          <SaveButton
            look="primary"
            disabled={
              busy ||
              importPreview.conflicts.length > 0 ||
              !!importPreview.capacity?.blockedBy
            }
            onClick={() => void commitImport()}
          >
            Save reviewed import
          </SaveButton>
        </section>
      )}
      <Button disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
    </section>
  );
}
