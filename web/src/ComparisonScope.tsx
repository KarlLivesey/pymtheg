// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { AnalysisList } from "./AnalysisList";
import { searchDifferences } from "../../src/reporting/search-comparison";
import type { useComparisonSettings } from "./useAnalysisSelection";

function differences(previous: Report, current: Report) {
  return Array.from(searchDifferences(previous, current) ?? [], (row) => ({
    ...row,
    label:
      row.kind === "seed"
        ? "Seed"
        : (row.kind === "bound" ? "Bound" : "Tool version") + " · " + row.name,
  }));
}

export function ComparisonScope({
  previous,
  current,
  settings,
}: {
  previous: Report;
  current: Report;
  settings: ReturnType<typeof useComparisonSettings>;
}) {
  const rows = useMemo(
    () => differences(previous, current),
    [previous, current],
  );
  if (!rows.length) return null;
  const { showScope, setShowScope } = settings;
  return (
    <section aria-label="Search differences">
      <button
        className="text-link"
        aria-expanded={showScope}
        onClick={() => setShowScope(!showScope)}
      >
        {showScope ? "Hide" : "Show"} search differences ({rows.length})
      </button>
      {showScope && (
        <AnalysisList
          label="Search difference pages"
          rows={rows}
          {...settings.paging("scope")}
        >
          {(row) => (
            <article className="comparison-cost" key={row.label}>
              <h4>{row.label}</h4>
              <div className="compare-progress">
                <div>
                  <strong>Previous</strong>
                  <p>{row.previous ?? "Not recorded"}</p>
                </div>
                <div>
                  <strong>Current</strong>
                  <p>{row.current ?? "Not recorded"}</p>
                </div>
              </div>
            </article>
          )}
        </AnalysisList>
      )}
    </section>
  );
}
