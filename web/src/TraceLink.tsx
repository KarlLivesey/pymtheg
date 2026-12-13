// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../../src/reporting/report";
import { propertyLabel } from "../../src/reporting/status";
import { behaviourForFinding } from "../../src/reporting/finding-traces";
import type { Finding } from "../../src/shared/identity";
import { hasTraceStates } from "./app-helpers";

// Trace selects by property ID. Check the whole run, including results
// hidden by a search and properties without a recorded counterexample.
export function traceTargets(results: AnalysisResult[] | undefined) {
  const targets = new Map<string, AnalysisResult | null>();
  for (const r of results ?? []) {
    if (r.analysisKind !== "behaviour") continue;
    targets.set(
      r.propertyId,
      !targets.has(r.propertyId) &&
        r.outcome === "counterexample" &&
        hasTraceStates(r.witnessOrDerivation)
        ? r
        : null,
    );
  }
  return targets;
}

export function findingTraces(results: AnalysisResult[] | undefined) {
  const targets = traceTargets(results);
  const match = behaviourForFinding(results);
  return (d: Finding) => {
    const result = match(d);
    return result && targets.get(result.propertyId) === result ? result : null;
  };
}

export function TraceLink({
  result,
  onTrace,
}: {
  result: AnalysisResult | null | undefined;
  onTrace: (propertyId: string) => void;
}) {
  if (!result) return null;
  return (
    <button
      className="text-link"
      aria-label={`Open trace for ${propertyLabel(result)}`}
      onClick={() => onTrace(result.propertyId)}
    >
      Open trace
    </button>
  );
}
