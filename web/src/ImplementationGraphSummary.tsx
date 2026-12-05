// SPDX-License-Identifier: MIT
import type { GraphPage } from "../../src/implementation/protocol";
import { statusLabels } from "./ImplementationGraphStatus";

/** Counts, coverage and observation limits for one graph page. */
export function ImplementationGraphSummary({
  page,
  mode,
}: {
  page: GraphPage;
  mode: "planned" | "existing" | "gaps";
}) {
  return (
    <>
      <div className="implementation-counts">
        {Object.entries(page.counts)
          .filter(([, n]) => n > 0)
          .map(([s, n]) => (
            <span key={s}>
              <b>{n}</b> {statusLabels[s] ?? s}
            </span>
          ))}
      </div>
      {mode !== "existing" && (
        <p className="implementation-boundary">
          Counts show every condition; one record can appear in more than one
          count.
        </p>
      )}
      <p className="implementation-boundary">
        {page.coverage
          ? `Code declaration coverage: ${page.coverage.declarations}. Relationship coverage: ${page.coverage.relationships}.`
          : "No code observed for this comparison."}{" "}
        {page.meaning}
      </p>
      <details className="implementation-limits">
        <summary>Observation limits</summary>
        <ul>
          {page.limitations.map((limit, i) => (
            <li key={i}>{limit}</li>
          ))}
        </ul>
      </details>
    </>
  );
}
