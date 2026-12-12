// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import {
  compareCost,
  compareReports,
  costMaximum,
  matchCosts,
} from "../../src/reporting/compare";
import type { AnalysisResult } from "../../src/reporting/report";
import type { StudioRun } from "../../src/studio/protocol";
import type { Span } from "../../src/shared/identity";
import { AnalysisList } from "./AnalysisList";
import { ComparisonFiles } from "./ComparisonFiles";
import { comparisonLabel, relativePath } from "./app-helpers";
import { useWorkSource } from "./useWorkSource";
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
  const { showUnchanged, setShowUnchanged, showFiles, setShowFiles } = settings;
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
  const { work, singles } = useMemo(() => {
    const work: { r: AnalysisResult; c: ReturnType<typeof compareCost> }[] = [];
    const singles: { result: AnalysisResult; side: "current" | "previous" }[] =
      [];
    if (a && b)
      matchCosts(
        a,
        b,
        (r, prior) => work.push({ r, c: compareCost(r, prior) }),
        (result, side) => singles.push({ result, side }),
      );
    return { work, singles };
  }, [a, b]);
  const changes = useMemo(
    () => work.filter(({ c }) => !c.comparable || c.difference !== "0"),
    [work],
  );
  const shown = showUnchanged ? work : changes;
  const hasWork = work.length > 0 || singles.length > 0;
  const currentSource = useWorkSource(
    root,
    hasWork ? current : null,
    "Current",
    onInspect,
  );
  const previousSource = useWorkSource(
    root,
    hasWork ? previous : null,
    "Previous",
    onInspect,
  );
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
          <h3>Work changes and scope differences</h3>
          <label className="compare-toggle">
            <input
              type="checkbox"
              checked={showUnchanged}
              onChange={(e) => setShowUnchanged(e.target.checked)}
            />{" "}
            Show unchanged work estimates ({work.length - changes.length})
          </label>
          {!shown.length && (
            <p>
              {!work.length
                ? "No matching work estimates are available in both runs."
                : "The paired work estimates have unchanged bounds."}
            </p>
          )}
          <AnalysisList label="Work comparison pages" rows={shown}>
            {({ r, c }) => {
              return (
                <article className="comparison-cost" key={r.propertyId}>
                  <h4>
                    {r.propertyId.split("#").at(-1)?.split("/cost/")[0]} ·{" "}
                    {c.metric}
                  </h4>
                  <div className="compare-values">
                    <span>
                      <small>Previous</small>
                      <b>{c.previousExpression}</b>
                      <span>{c.previousMaximum ?? "unknown"} maximum</span>
                      {previousSource(r.propertyId)}
                    </span>
                    <span aria-hidden="true">→</span>
                    <span>
                      <small>Current</small>
                      <b>{c.currentExpression}</b>
                      <span>{c.currentMaximum ?? "unknown"} maximum</span>
                      {currentSource(r.propertyId)}
                    </span>
                  </div>
                  {c.comparable ? (
                    <p>
                      {c.difference === "0"
                        ? "The numeric bound is unchanged."
                        : `The upper bound changed by ${c.difference} ${c.metric}.`}{" "}
                      Input bounds and cost assumptions match.
                    </p>
                  ) : (
                    <p className="comparison-warning">
                      Not directly comparable: {c.reasons.join("; ")}. No
                      reduction is claimed.
                    </p>
                  )}
                </article>
              );
            }}
          </AnalysisList>
          {singles.length > 0 && (
            <section aria-label="Work estimates in one run">
              <h3>Work estimates in one run ({singles.length})</h3>
              <p>
                A missing estimate can reflect different check coverage. It does
                not mean zero work.
              </p>
              <AnalysisList label="Unpaired work pages" rows={singles}>
                {({ result, side }, i) => (
                  <article className="comparison-file" key={i}>
                    <strong>
                      {relativePath(root, result.propertyId).replace(
                        /\/cost\/([^/]+)$/,
                        " · $1",
                      )}
                    </strong>
                    <span>
                      {side === "current"
                        ? "Current run only"
                        : "Previous run only"}{" "}
                      · {result.completion}
                    </span>
                    <span>
                      Reported maximum:{" "}
                      {costMaximum(result)?.toString() ?? "unknown"}
                    </span>
                    {side === "current"
                      ? currentSource(result.propertyId)
                      : previousSource(result.propertyId)}
                  </article>
                )}
              </AnalysisList>
            </section>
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
