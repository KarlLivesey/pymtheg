// SPDX-License-Identifier: MIT
// The Work analysis view: cost results of the selected run, optionally
// compared with the same properties in an earlier run.
import { useMemo, useState } from "react";
import { compareCost } from "../../src/reporting/compare";
import type { AnalysisResult } from "../../src/reporting/report";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { basename, object, short } from "./app-helpers";
import { displayValue } from "./display";

function component(result: AnalysisResult) {
  return short(result.propertyId).split("/cost/")[0]!;
}

function derivation(result: AnalysisResult) {
  return object(result.witnessOrDerivation) ? result.witnessOrDerivation : {};
}

export function CostsView({
  current,
  runs,
  baseline,
  onBaseline,
}: {
  current: StudioRun | null;
  runs: StudioRun[];
  baseline: string;
  onBaseline: (runId: string) => void;
}) {
  const report = current?.report ?? null;
  const [query, setQuery] = useState("");
  const costs = useMemo(
    () => report?.results.filter((r) => r.analysisKind === "cost") ?? [],
    [report],
  );
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return costs;
    return costs.filter((r) =>
      [component(r), displayValue(derivation(r).metric ?? "work")].some(
        (value) => value.toLowerCase().includes(needle),
      ),
    );
  }, [costs, query]);
  const choices = useMemo(
    () => runs.filter((r) => r.id !== current?.id && r.report),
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
              {basename(r.request.file)} · revision {r.request.revision}
            </option>
          ))}
        </select>
      </div>
      {costs.length > 0 && (
        <div className="filter-bar">
          <input
            type="search"
            className="search"
            aria-label="Search work by component or metric"
            placeholder="Search by component or metric…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {costs.length > 0 && !matches.length && (
        <p role="status">No matching work estimates.</p>
      )}
      <AnalysisList label="Work pages" rows={matches}>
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
                <small>{component(r)}</small>
              </div>
              <div className="formula">{displayValue(w.expression ?? "?")}</div>
              <strong>{displayValue(w.metric ?? "work")}</strong>
              <p>
                {w.maximum !== null
                  ? `At most ${displayValue(w.maximum)} under the declared bounds.`
                  : "A bound cannot yet be evaluated."}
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
              <details>
                <summary>Derivation & assumptions</summary>
                <p>
                  {Array.isArray(w.contributors)
                    ? w.contributors.join(" → ")
                    : ""}
                </p>
                <ul>
                  {r.assumptions.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
                <pre>{JSON.stringify(w.bounds ?? {}, null, 2)}</pre>
              </details>
            </article>
          );
        }}
      </AnalysisList>
      {!costs.length && (
        <div className="empty-state">
          <h2>No work metric in this run</h2>
          <p>
            Give abstract operations a cost such as{" "}
            <code>cost remote_calls exact 1</code> to see how calls compose.
          </p>
        </div>
      )}
    </>
  );
}
