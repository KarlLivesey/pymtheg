// SPDX-License-Identifier: MIT
// The Work analysis view: cost results of the selected run, optionally
// compared with the same properties in an earlier run.
import { useMemo } from "react";
import { compareCost } from "../../src/reporting/compare";
import type { AnalysisResult } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import {
  comparisonLabel,
  object,
  propertyOwnerId,
  relativePath,
} from "./app-helpers";
import { displayValue } from "./display";
import { narrowingSearch } from "./narrowing-search";
import type { useResultListSettings } from "./useAnalysisSelection";
import { useWorkSource } from "./useWorkSource";
import { derivation, WorkDerivation } from "./WorkDerivation";
import { Empty } from "./ui/Empty";

function component(root: string | undefined, result: AnalysisResult) {
  return relativePath(root, propertyOwnerId(result.propertyId));
}

function workSearch(costs: AnalysisResult[], root: string | undefined) {
  return narrowingSearch(costs, (rows, needle) => {
    if (!needle) return { rows };
    return {
      rows: rows.filter(
        (r) =>
          component(root, r).toLowerCase().includes(needle) ||
          displayValue(derivation(r).metric ?? "work")
            .toLowerCase()
            .includes(needle),
      ),
    };
  });
}

export function CostsView({
  settings,
  onJump,
  root,
  current,
  runs,
  baseline,
  onBaseline,
}: {
  settings: ReturnType<typeof useResultListSettings>;
  onJump: (span: Span) => void;
  root: string | undefined;
  current: StudioRun | null;
  runs: StudioRun[];
  baseline: string;
  onBaseline: (runId: string) => void;
}) {
  const report = current?.report ?? null;
  const { query, setQuery, start, setStart } = settings;
  const costs = useMemo(
    () => report?.results.filter((r) => r.analysisKind === "cost") ?? [],
    [report],
  );
  const source = useWorkSource(
    root,
    costs.length ? current : null,
    "Open",
    (_, span) => onJump(span),
  );
  const search = useMemo(() => workSearch(costs, root), [costs, root]);
  const { rows: matches } = search(query.trim().toLowerCase());
  const choices = useMemo(
    () =>
      runs.filter(
        (r) => r.id !== current?.id && r.status !== "running" && r.report,
      ),
    [runs, current?.id],
  );
  const previous = choices.find((r) => r.id === baseline);
  const oldReport = previous?.report;
  const oldCosts = useMemo(
    () =>
      new Map(
        oldReport?.results
          .filter((r) => r.analysisKind === "cost")
          .map((r) => [r.propertyId, r]),
      ),
    [oldReport],
  );
  return (
    <>
      <div className="view-intro">
        <h2 title="Structural counters under declared assumptions, not elapsed-time predictions.">
          Work
        </h2>
        <select
          aria-label="Compare work with run"
          value={previous?.id ?? ""}
          onChange={(e) => onBaseline(e.target.value)}
        >
          <option value="">Choose a previous run to compare</option>
          {choices.map((r) => (
            <option key={r.id} value={r.id}>
              {comparisonLabel(runs, r)}
            </option>
          ))}
        </select>
      </div>
      {costs.length > 0 && (
        <div className="filter-bar">
          <input
            type="search"
            className="search"
            aria-label="Search work by file, component or metric"
            placeholder="Search by file, component or metric…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {costs.length > 0 && !matches.length && (
        <p role="status">No matching work estimates.</p>
      )}
      <AnalysisList
        label="Work pages"
        rows={matches}
        initialRow={start}
        onMove={setStart}
      >
        {(r) => {
          const w = derivation(r),
            old = oldCosts.get(r.propertyId),
            comparison =
              old && object(old.witnessOrDerivation)
                ? { prior: old.witnessOrDerivation, ...compareCost(r, old) }
                : null;
          return (
            <article className="cost-card" key={r.propertyId}>
              <div>
                <span className="badge">
                  {displayValue(w.classification ?? "unknown")}
                </span>
                <small>{component(root, r)}</small>
              </div>
              <div className="formula">{displayValue(w.expression ?? "?")}</div>
              <strong>{displayValue(w.metric ?? "work")}</strong>
              <p>
                {w.maximum !== null
                  ? `At most ${displayValue(w.maximum)} under the declared bounds.`
                  : "No numeric maximum is available."}
              </p>
              {comparison && (
                <p className="comparison">
                  Previous: {displayValue(comparison.prior.expression)} ·{" "}
                  {displayValue(comparison.prior.maximum ?? "unknown")}
                  <br />
                  <small>
                    {comparison.comparable
                      ? "Input bounds and cost assumptions match."
                      : `Not directly comparable: ${comparison.reasons.join("; ")}`}
                  </small>
                </p>
              )}
              {source(r.propertyId)}
              <WorkDerivation result={r} root={root} />
            </article>
          );
        }}
      </AnalysisList>
      {!costs.length && (
        <Empty title="No work metric in this run">
          <p>
            Give abstract operations a cost such as{" "}
            <code>cost remote_calls exact 1</code> to see how calls compose.
          </p>
        </Empty>
      )}
    </>
  );
}
