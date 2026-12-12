// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import { compareReports } from "../../src/reporting/compare";
import { ComparisonWork } from "./ComparisonWork";
import type { StudioRun } from "../../src/studio/protocol";
import type { Span } from "../../src/shared/identity";
import { AnalysisList } from "./AnalysisList";
import { ComparisonFiles } from "./ComparisonFiles";
import { comparisonLabel } from "./app-helpers";
import type { useComparisonSettings } from "./useAnalysisSelection";
export function CompareView({
  root,
  current,
  runs,
  baseline,
  settings,
  onBaseline,
  onInspect,
}: {
  root: string | undefined;
  current: StudioRun | null;
  runs: StudioRun[];
  baseline: string;
  settings: ReturnType<typeof useComparisonSettings>;
  onBaseline: (id: string) => void;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const { showFiles, setShowFiles } = settings;
  const previous = runs.find((r) => r.id === baseline && r.id !== current?.id),
    a = current?.report,
    b = previous?.report;
  const comparison = useMemo(
    () => (a && b ? compareReports(a, b) : null),
    [a, b],
  );
  const unfinished =
    !!a &&
    !!b &&
    (current?.status !== "completed" || previous?.status !== "completed");
  // An imported report uses the first snapshot file for display. It does
  // not record which file the user selected.
  const differentFile =
    current?.request.clientId !== "imported" &&
    previous?.request.clientId !== "imported" &&
    current?.request.file !== previous?.request.file;
  const differentEntry =
    a?.session.entry && b?.session.entry && a.session.entry !== b.session.entry;
  return (
    <>
      <div className="view-intro">
        <h2 title="A finding that disappears does not prove what it found is fixed.">
          Compare runs
        </h2>
        <label>
          Previous run
          <select
            aria-label="Previous run"
            value={previous?.id ?? ""}
            onChange={(e) => onBaseline(e.target.value)}
          >
            <option value="">Choose a run</option>
            {runs
              .filter((r) => r.id !== current?.id && r.report)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {comparisonLabel(runs, r)}
                </option>
              ))}
          </select>
        </label>
      </div>
      {!comparison ? (
        <div className="empty-state">
          <h3>Select two runs to compare</h3>
          <p>Check, change and check again: each run keeps its own copy.</p>
        </div>
      ) : (
        <>
          <div className="comparison-summary">
            <span>
              <strong>{comparison.changedFiles.length}</strong> changed source
              files
            </span>
            <span>
              <strong>{comparison.added.length}</strong> newly reported findings
            </span>
            <span>
              <strong>{comparison.notReported.length}</strong> findings no
              longer reported
            </span>
          </div>
          {(comparison.hasIncomplete ||
            unfinished ||
            comparison.requestChanged ||
            differentFile ||
            differentEntry ||
            comparison.coverageChanged ||
            comparison.scopeChanged) && (
            <p className="comparison-warning">
              {comparison.hasIncomplete || unfinished
                ? "At least one run has incomplete checks. "
                : ""}
              {comparison.requestChanged
                ? "The requested kinds of analysis differ. "
                : ""}
              {differentFile
                ? "The runs selected different design files. "
                : ""}
              {differentEntry
                ? "The runs checked different behaviour entry points. "
                : ""}
              {comparison.coverageChanged
                ? "Different design files were checked. "
                : ""}
              {comparison.scopeChanged
                ? "Scopes, seeds, tool versions or assumptions differ. "
                : ""}
              Treat this as a comparison of reports, not proof that every
              missing finding was fixed.
            </p>
          )}
          {comparison.changedFiles.length > 0 && current && previous && (
            <>
              <button
                className="text-link"
                aria-expanded={showFiles}
                onClick={() => setShowFiles(!showFiles)}
              >
                {showFiles ? "Hide changed files" : "Browse changed files"}
              </button>
              {showFiles && (
                <ComparisonFiles
                  key={current.id + ":" + previous.id}
                  root={root}
                  files={comparison.changedFiles}
                  query={settings.fileQuery}
                  setQuery={settings.setFileQuery}
                  current={current}
                  previous={previous}
                  onInspect={onInspect}
                />
              )}
            </>
          )}
          {current && previous && (
            <ComparisonWork
              root={root}
              current={current}
              previous={previous}
              settings={settings}
              onInspect={onInspect}
            />
          )}
          <h3>New findings</h3>
          {comparison.added.length ? (
            <AnalysisList label="New finding pages" rows={comparison.added}>
              {(d, i) => (
                <button
                  key={i}
                  className="comparison-finding"
                  onClick={() => onInspect(current!, d.span)}
                >
                  {d.code}: {d.message} <span>View current source ↗</span>
                </button>
              )}
            </AnalysisList>
          ) : (
            <p>No new findings in this report.</p>
          )}
          <h3>No longer reported</h3>
          {comparison.notReported.length ? (
            <AnalysisList
              label="No longer reported pages"
              rows={comparison.notReported}
            >
              {(d, i) => (
                <button
                  key={i}
                  className="comparison-finding"
                  onClick={() => onInspect(previous!, d.span)}
                >
                  {d.code}: {d.message} <span>View previous source ↗</span>
                </button>
              )}
            </AnalysisList>
          ) : (
            <p>No findings disappeared from this report.</p>
          )}
        </>
      )}
    </>
  );
}
