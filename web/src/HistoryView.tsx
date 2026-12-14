// SPDX-License-Identifier: MIT
// The History analysis view: earlier runs with their own snapshots, and the
// shareable evidence report export.
import { useMemo, useState } from "react";
import { exportReport, reportImportLimit } from "./report-files";
import { relativeFiles } from "../../src/reporting/report-paths";
import { AnalysisList } from "./AnalysisList";
import type { StudioRun } from "../../src/studio/protocol";
import { basename, runDescription, runPosition } from "./app-helpers";

export function HistoryView({
  runs,
  current,
  onInspect,
  onCompare,
  original,
  onOriginal,
  includeSource,
  onIncludeSource,
}: {
  runs: StudioRun[];
  current: StudioRun | null;
  onInspect: (run: StudioRun) => void;
  onCompare: (runId: string) => void;
  original: boolean;
  onOriginal: (include: boolean) => void;
  includeSource: boolean;
  onIncludeSource: (include: boolean) => void;
}) {
  const report = current?.report ?? null;
  const files = report?.snapshot.files;
  const [notice, setNotice] = useState("");
  const paths = useMemo(() => files && relativeFiles(files), [files]);
  function download() {
    if (!original && !paths) return;
    try {
      const bytes = exportReport(
        current,
        includeSource,
        original ? undefined : paths,
      );
      setNotice(
        bytes > reportImportLimit
          ? "This export exceeds 8 MiB. Studio cannot reopen it." +
              (includeSource ? " Try exporting without source text." : "")
          : "",
      );
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }
  const hasSource = files?.some((file) => file.text.length > 0);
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
                  {runDescription(r)} ·{" "}
                  {r.report?.snapshot.id.slice(0, 8) ?? "building snapshot"}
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
        {!paths?.mounted && (
          <label>
            <input
              type="checkbox"
              checked={original}
              onChange={(e) => {
                onOriginal(e.target.checked);
                setNotice("");
              }}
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
          <details>
            <summary>Preview snapshot paths ({files.length})</summary>
            <AnalysisList label="Snapshot path pages" rows={files}>
              {(file, index) => (
                <p key={index}>
                  <code>
                    {original
                      ? file.file
                      : (paths?.names.get(file.file) ?? "Unavailable")}
                  </code>{" "}
                  ·{" "}
                  {!file.text
                    ? "No source text available"
                    : includeSource
                      ? "Source text included"
                      : "Source text omitted"}
                </p>
              )}
            </AnalysisList>
          </details>
        )}
        <label>
          <input
            type="checkbox"
            disabled={!hasSource}
            checked={includeSource}
            onChange={(e) => {
              onIncludeSource(e.target.checked);
              setNotice("");
            }}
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
          onClick={download}
        >
          ↓ Export report
        </button>
        {notice && <p role="alert">{notice}</p>}
      </div>
    </>
  );
}
