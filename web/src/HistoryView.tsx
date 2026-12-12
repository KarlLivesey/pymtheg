// SPDX-License-Identifier: MIT
// The History analysis view: earlier runs with their own snapshots, and the
// shareable evidence report export.
import type { StudioRun } from "../../src/studio/protocol";
import { basename, runPosition } from "./app-helpers";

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
                  {r.request.kind} · revision {r.request.revision} ·{" "}
                  {r.report?.snapshot.id.slice(0, 8) ?? "building snapshot"}
                </small>
              </span>
              <span className="badge">{r.status}</span>
            </button>
            {report && r.report && r.id !== current?.id && (
              <button
                className="text-link"
                aria-label={`Compare with current: ${basename(r.request.file)}, ${runPosition(runs, r)}, ${r.request.kind}, revision ${r.request.revision}`}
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
          Reports include findings, file paths, assumptions and trace values.
          Source text is optional.
        </p>
        <label>
          <input
            type="checkbox"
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
