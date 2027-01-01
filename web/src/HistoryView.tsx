// SPDX-License-Identifier: MIT
// The History analysis view: earlier runs with their own snapshots, and the
// shareable evidence report export.
import { useCallback, useMemo, useRef, useState } from "react";
import type { useReportExport } from "./useReportExport";
import { relativeFiles } from "../../src/reporting/report-paths";
import { AnalysisList } from "./AnalysisList";
import type { StudioRun } from "../../src/studio/protocol";
import {
  basename,
  runDescription,
  runPosition,
  snapshotLabel,
} from "./app-helpers";
import { snapshotSource } from "./useSnapshotLocation";

type SnapshotFiles = Parameters<typeof relativeFiles>[0];
type ExportInfo = {
  paths: ReturnType<typeof relativeFiles>;
  hasSource: boolean;
};

// History unmounts on tab changes. Keep only the last immutable file list's
// derived information, with sharing choices still local to the selected run.
let recent = new WeakMap<SnapshotFiles, ExportInfo>();

function exportInfo(files: SnapshotFiles | undefined): ExportInfo {
  if (!files) return { paths: undefined, hasSource: false };
  const known = recent.get(files);
  if (known) return known;
  const info = {
    paths: relativeFiles(files),
    hasSource: files.some((file) => file.text.length > 0),
  };
  recent = new WeakMap([[files, info]]);
  return info;
}

export function HistoryView({
  runs,
  exporting,
  current,
  root,
  onOpenSnapshot,
  onInspect,
  onCompare,
  original,
  onOriginal,
  includeSource,
  onIncludeSource,
}: {
  runs: StudioRun[];
  exporting: ReturnType<typeof useReportExport>;
  current: StudioRun | null;
  root: string | undefined;
  onOpenSnapshot: (path: string) => void;
  onInspect: (run: StudioRun) => void;
  onCompare: (runId: string) => void;
  original: boolean;
  onOriginal: (include: boolean) => void;
  includeSource: boolean;
  onIncludeSource: (include: boolean) => void;
}) {
  const exportButton = useRef<HTMLButtonElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const report = current?.report ?? null;
  const files = report?.snapshot.files;
  const { progress, notice, start, cancel } = exporting;
  const { paths, hasSource } = exportInfo(files);
  return (
    <>
      <div className="view-intro">
        <h2 title="Selecting an earlier run never changes your current files.">
          Run history
        </h2>
      </div>
      {/* role: Safari drops the list role of a list without markers. */}
      <ul className="history-list" role="list" aria-label="Runs">
        {runs.map((r) => (
          <li key={r.id}>
            <button
              className={`history-card ${r.id === current?.id ? "selected" : ""}`}
              aria-current={r.id === current?.id || undefined}
              onClick={() => onInspect(r)}
            >
              <span className="history-icon">◷</span>
              <span>
                <strong>
                  {runPosition(runs, r)} · {basename(r.request.file)}
                </strong>
                <small>
                  {runDescription(r)} · {snapshotLabel(r)}
                </small>
              </span>
              <span className="badge">{r.status}</span>
            </button>
            {report && r.report && r.id !== current?.id && (
              <button
                className="text-link"
                aria-label={`Compare with current: ${basename(r.request.file)}, ${runPosition(runs, r)}, ${runDescription(r, ", ")}`}
                onClick={() => onCompare(r.id)}
              >
                Compare with current
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="export-box">
        <h3>Share an evidence report</h3>
        <p>
          {original
            ? "The report keeps the recorded paths, which can identify your computer or account."
            : "Paths are relative to the common source folder. Local output paths are omitted."}{" "}
          Review file names, findings, assumptions and trace values before
          sharing.
        </p>
        {!!current?.passedOver && (
          <p>
            <strong>A later Pymtheg wrote this report.</strong> What this
            version does not know is not shown, and a copy exported here does
            not have it. Keep the original, or export it with the later version.
          </p>
        )}
        {!paths?.mounted && (
          <label>
            <input
              type="checkbox"
              checked={original}
              disabled={!!progress}
              onChange={(e) => onOriginal(e.target.checked)}
            />{" "}
            Keep original paths
          </label>
        )}
        {report && !original && !paths && (
          <p role="alert">
            No common source folder is available. Review the original paths
            before exporting.
          </p>
        )}
        {files && files.length > 0 && (
          <details
            onToggle={(event) => setPreviewOpen(event.currentTarget.open)}
          >
            <summary>Preview snapshot paths ({files.length})</summary>
            <SnapshotPaths
              key={`${current?.id}:${original}`}
              files={files}
              paths={paths}
              hasSource={hasSource}
              original={original}
              includeSource={includeSource}
              sourceAt={previewOpen ? snapshotSource(root, files) : undefined}
              onOpenSnapshot={onOpenSnapshot}
            />
          </details>
        )}
        <label>
          <input
            type="checkbox"
            disabled={!hasSource || !!progress}
            checked={includeSource}
            onChange={(e) => onIncludeSource(e.target.checked)}
          />{" "}
          Include source text
        </label>
        {!includeSource && (
          <p>
            Without source text, recipients cannot inspect the code in this
            report.
          </p>
        )}
        <button
          className="button secondary"
          disabled={!report || (!original && !paths)}
          ref={exportButton}
          onClick={(event) => {
            // A double-click on Export must not also activate Cancel.
            if (event.detail > 1) return;
            if (progress) cancel();
            else start(paths);
          }}
        >
          {progress ? "Cancel export" : "↓ Export report"}
        </button>
        {progress && <p role="status">{progress}</p>}
        {notice && (
          <p role="alert">
            {notice}{" "}
            {exporting.canOmitSource && hasSource && (
              <button
                className="text-link"
                onClick={() => {
                  start(paths, true);
                  exportButton.current?.focus();
                }}
              >
                Download without source text
              </button>
            )}{" "}
            <button
              className="text-link"
              onClick={() => {
                exporting.dismiss();
                exportButton.current?.focus();
              }}
            >
              Dismiss
            </button>
          </p>
        )}
      </div>
    </>
  );
}

function SnapshotPaths({
  files,
  paths,
  hasSource,
  original,
  includeSource,
  sourceAt,
  onOpenSnapshot,
}: {
  files: SnapshotFiles;
  paths: ExportInfo["paths"];
  hasSource: boolean;
  original: boolean;
  includeSource: boolean;
  sourceAt: ReturnType<typeof snapshotSource> | undefined;
  onOpenSnapshot: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [sourceOnly, setSourceOnly] = useState(false);
  const searchable = files.length > 1 && (original || !!paths);
  const needle = searchable ? query.trim().toLowerCase() : "";
  const requireSource = searchable && hasSource && sourceOnly;
  const displayName = useCallback(
    (name: string) =>
      original ? name : (paths?.names.get(name) ?? "Unavailable"),
    [original, paths],
  );
  const matches = useMemo(
    () =>
      needle || requireSource
        ? files.filter(
            (row) =>
              (!requireSource || row.text.length > 0) &&
              (!needle || displayName(row.file).toLowerCase().includes(needle)),
          )
        : files,
    [files, displayName, needle, requireSource],
  );
  return (
    <>
      {searchable && (
        <input
          type="search"
          className="search"
          aria-label="Search snapshot paths"
          placeholder="Search snapshot paths…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {searchable && hasSource && (
        <label>
          <input
            type="checkbox"
            checked={sourceOnly}
            onChange={(event) => setSourceOnly(event.target.checked)}
          />
          Show only files with source text
        </label>
      )}
      <div role="status">
        {(needle || requireSource) && (
          <>
            {matches.length
              ? `Matching paths · ${matches.length} of ${files.length}.`
              : "No matching paths."}{" "}
            Export includes all {files.length} paths.
          </>
        )}
      </div>
      <AnalysisList label="Snapshot path pages" rows={matches}>
        {(file, index) => (
          <p key={index}>
            <code>{displayName(file.file)}</code> ·{" "}
            {!file.text
              ? "No source text available"
              : includeSource
                ? "Source text included in export"
                : "Source text omitted from export"}
            {file.text &&
              (original || paths) &&
              sourceAt?.({ file: file.file, start: 0, end: 0 }) && (
                <>
                  {" "}
                  <button
                    className="text-link"
                    aria-label={`Open source: ${displayName(file.file)}`}
                    onClick={() => onOpenSnapshot(file.file)}
                  >
                    Open source
                  </button>
                </>
              )}
          </p>
        )}
      </AnalysisList>
    </>
  );
}
