// SPDX-License-Identifier: MIT
// The Work analysis view: cost results of the selected run, optionally
// compared with the same properties in an earlier run.
import { compareCost } from "../../src/reporting/compare";
import type { StudioRun } from "../../src/studio/protocol";
import { basename, object, short } from "./app-helpers";
import { displayValue } from "./display";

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
  const costs = report?.results.filter((r) => r.analysisKind === "cost") ?? [];
  const oldReport = runs.find((r) => r.id === baseline)?.report;
  const oldCosts = new Map(
    oldReport?.results.map((r) => [r.propertyId, r]) ?? [],
  );
  return (
    <>
      <div className="view-intro">
        <h2>Understand the work</h2>
        {costs.length > 200 && (
          <p>
            Showing the first 200 work results. Export the full report for every
            property.
          </p>
        )}
        <p>
          Structural counters under declared assumptions. These are not
          elapsed-time predictions.
        </p>
        <select
          aria-label="Compare work with run"
          value={baseline}
          onChange={(e) => onBaseline(e.target.value)}
        >
          <option value="">Choose a previous run to compare</option>
          {runs
            .filter((r) => r.id !== current?.id && r.report)
            .map((r) => (
              <option key={r.id} value={r.id}>
                {basename(r.request.file)} · revision {r.request.revision}
              </option>
            ))}
        </select>
      </div>
      {costs.slice(0, 200).map((r) => {
        const w = object(r.witnessOrDerivation) ? r.witnessOrDerivation : {},
          old = oldCosts.get(r.propertyId),
          prior =
            old && object(old.witnessOrDerivation)
              ? old.witnessOrDerivation
              : null;
        return (
          <article className="cost-card" key={r.propertyId}>
            <div>
              <span className="badge">
                {displayValue(w.classification ?? "unknown")}
              </span>
              <small>{short(r.propertyId).split("/cost/")[0]}</small>
            </div>
            <div className="formula">{displayValue(w.expression ?? "?")}</div>
            <strong>{displayValue(w.metric ?? "work")}</strong>
            <p>
              {w.maximum !== null
                ? `At most ${displayValue(w.maximum)} under the declared bounds.`
                : "A bound cannot yet be evaluated."}
            </p>
            {prior && (
              <p className="comparison">
                Previous: {displayValue(prior.expression)} ·{" "}
                {displayValue(prior.maximum ?? "unknown")}
                <br />
                <small>
                  {old && compareCost(r, old).comparable
                    ? "Input bounds and cost assumptions match."
                    : old
                      ? `Not directly comparable: ${compareCost(r, old).reasons.join("; ")}`
                      : ""}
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
      })}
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
