// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import { outcomeLabel } from "../../src/reporting/status";
import { AnalysisList } from "./AnalysisList";
import { relativePath } from "./app-helpers";
import {
  FairEvents,
  isEventuallyRule,
  recordedFairEvents,
} from "./ProgressAssumptions";
import type { useComparisonSettings } from "./useAnalysisSelection";

type Rule = {
  id: string;
  current?: AnalysisResult;
  previous?: AnalysisResult;
};

function progressRows(current: Report, previous: Report) {
  const rules = new Map<string, Rule>();
  for (const [side, report] of [
    ["current", current],
    ["previous", previous],
  ] as const) {
    for (const result of report.results) {
      if (!isEventuallyRule(result)) continue;
      const id = result.propertyId;
      const rule: Rule = rules.get(id) ?? { id };
      rule[side] = result;
      rules.set(id, rule);
    }
  }
  return [...rules.values()];
}

export function ComparisonProgress({
  root,
  current,
  previous,
  settings,
}: {
  root: string | undefined;
  current: Report;
  previous: Report;
  settings: ReturnType<typeof useComparisonSettings>;
}) {
  const rules = useMemo(
    () => progressRows(current, previous),
    [current, previous],
  );
  if (!rules.length) return null;
  return (
    <section aria-label="Eventually rules">
      <h3>Eventually rules</h3>
      <p>
        Verify assumes that a continuously enabled fair event eventually runs.
        What provides that guarantee in your system?
      </p>
      <AnalysisList
        label="Eventually rule pages"
        rows={rules}
        {...settings.paging("progress")}
      >
        {(rule) => (
          <article className="comparison-cost" key={rule.id}>
            <h4>{relativePath(root, rule.id)}</h4>
            <div className="compare-progress">
              <ProgressResult side="Previous" result={rule.previous} />
              <ProgressResult side="Current" result={rule.current} />
            </div>
          </article>
        )}
      </AnalysisList>
    </section>
  );
}

function ProgressResult({
  side,
  result,
}: {
  side: string;
  result: AnalysisResult | undefined;
}) {
  if (!result)
    return (
      <div>
        <strong>{side}</strong>
        <p>No result recorded.</p>
      </div>
    );
  const names = recordedFairEvents(result);
  return (
    <div>
      <strong>{side}</strong> · {result.method.replaceAll("_", " ")}
      <p>{outcomeLabel(result)}</p>
      {names === null ? (
        <p>Fair event list unavailable.</p>
      ) : names.length ? (
        <FairEvents
          names={names}
          label={side + " fair events for " + result.propertyId}
        />
      ) : (
        <p>No event has a fairness guarantee.</p>
      )}
    </div>
  );
}
