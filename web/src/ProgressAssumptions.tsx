// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../../src/reporting/report";
import { object } from "../../src/shared/guards";
import { useAnalysisPage } from "./AnalysisList";

export function isEventuallyRule(result: AnalysisResult) {
  return (
    result.analysisKind === "behaviour" &&
    /\/eventually\/[^/]+$/.test(result.propertyId)
  );
}

// An absent or malformed list in an imported report cannot establish that
// no events were fair. Older reports still show their original assumptions.
export function recordedFairEvents(result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  if (!object(witness)) return null;
  const names = witness.fairEvents;
  if (
    !Array.isArray(names) ||
    !names.every(
      (name): name is string => typeof name === "string" && !!name.trim(),
    )
  )
    return null;
  return names;
}

export function ProgressAssumptions({ result }: { result: AnalysisResult }) {
  const names = isEventuallyRule(result) && recordedFairEvents(result);
  if (!names) return null;
  return (
    <>
      <p>
        <strong>Progress assumption.</strong> Verify assumes that when events
        are enabled, one of them runs.{" "}
        {names.length === 0 && "No event has a fairness guarantee."}
      </p>
      {names.length > 0 && (
        <>
          <FairEvents names={names} />
          <p>
            Each listed event must eventually run if it stays enabled. What
            guarantees this in your system?
          </p>
        </>
      )}
    </>
  );
}

export function FairEvents({
  names,
  label = "Fair events",
}: {
  names: string[];
  label?: string;
}) {
  const { page, pager } = useAnalysisPage({
    label,
    rows: names,
    pageSize: 5,
  });
  return (
    <>
      <p>
        <strong>Weak fairness</strong> · <code>{page.join(", ")}</code>
      </p>
      {pager && <div className="evidence-items">{pager}</div>}
    </>
  );
}
