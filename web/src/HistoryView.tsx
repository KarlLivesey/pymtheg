// SPDX-License-Identifier: MIT
// The History analysis view: earlier runs with their own snapshots, and the
// shareable evidence report export.
import type { StudioRun } from "../../src/studio/protocol";
import { basename } from "./app-helpers";

export function HistoryView({
  runs,
  current,
  onInspect,
  includeSource,
  onIncludeSource,
  onExport,
}: {
  runs: StudioRun[];
  current: StudioRun | null;
  onInspect: (run: StudioRun) => void;
  includeSource: boolean;
  onIncludeSource: (include: boolean) => void;
  onExport: () => void;
}) {
  const report = current?.report ?? null;
  return (
    <>
      <div className="view-intro">
        <h2>Explore previous runs</h2>
        <p>
          Snapshots stay attached to their own evidence. Selecting an old run
          never changes your current buffers.
        </p>
      </div>
      {runs.map((r) => (
        <button
          className={`history-card ${r.id === current?.id ? "selected" : ""}`}
          key={r.id}
          onClick={() => onInspect(r)}
        >
          <span className="history-icon">◷</span>
          <span>
            <strong>{basename(r.request.file)}</strong>
            <small>
              {r.request.kind} · revision {r.request.revision} ·{" "}
              {r.report?.snapshot.id.slice(0, 8) ?? "building snapshot"}
            </small>
          </span>
          <span className="badge">{r.status}</span>
        </button>
      ))}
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
