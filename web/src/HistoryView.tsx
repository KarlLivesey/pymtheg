// SPDX-License-Identifier: MIT
// The History analysis view: earlier runs with their own snapshots, and the
// shareable evidence report export.
import { AnalysisList } from "./AnalysisList";
import type { StudioRun } from "../../src/studio/protocol";
import { basename, runDescription, runPosition } from "./app-helpers";

export function HistoryView({
  runs,
  current,
  onInspect,
  onCompare,
  includeSource,
  onIncludeSource,
  onExport,
}: {
  runs: StudioRun[];
  current: StudioRun | null;
  onInspect: (run: StudioRun) => void;
  onCompare: (runId: string) => void;
  includeSource: boolean;
  onIncludeSource: (include: boolean) => void;
  onExport: () => void;
}) {
  const report = current?.report ?? null;
  const files = report?.snapshot.files;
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
          Even without source text, reports can include full local paths,
          findings, assumptions and trace values. Review them before sharing.
        </p>
        {files && files.length > 0 && (
          <details key={current?.id}>
            <summary>Preview snapshot paths ({files.length})</summary>
            <AnalysisList label="Snapshot path pages" rows={files}>
              {(file, index) => (
                <p key={index}>
                  <code>{file.file}</code> ·{" "}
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
            onChange={(e) => onIncludeSource(e.target.checked)}
          />{" "}
          Include source text
        </label>
        <button
          className="button secondary"
          disabled={!report}
          onClick={onExport}
        >
          ↓ Export report
        </button>
      </div>
    </>
  );
}
