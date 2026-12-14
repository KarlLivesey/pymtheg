// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { Report } from "../../src/reporting/report";
import { AnalysisList } from "./AnalysisList";
import { recordedSeed, searchDomain } from "./report-checks";
import type { useComparisonSettings } from "./useAnalysisSelection";

type Difference = {
  label: string;
  previous: string | undefined;
  current: string | undefined;
};

function differences(previous: Report, current: Report) {
  if (previous.session.entry !== current.session.entry) return [];
  const before = searchDomain(previous);
  const after = searchDomain(current);
  if (!before || !after) return [];

  const rows: Difference[] = [];
  const oldSeed = recordedSeed(previous, before);
  const newSeed = recordedSeed(current, after);
  if (oldSeed && newSeed && oldSeed !== newSeed)
    rows.push({ label: "Seed", previous: oldSeed, current: newSeed });

  function compareFields(
    group: string,
    left: Record<string, string> = {},
    right: Record<string, string> = {},
  ) {
    const names = new Set([...Object.keys(left), ...Object.keys(right)]);
    for (const name of names) {
      const a = Object.hasOwn(left, name) ? left[name] : undefined;
      const b = Object.hasOwn(right, name) ? right[name] : undefined;
      if (a !== b)
        rows.push({ label: group + " · " + name, previous: a, current: b });
    }
  }
  compareFields("Bound", before.scope.bounds, after.scope.bounds);
  compareFields("Tool version", before.toolVersions, after.toolVersions);
  return rows;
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
