// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../../src/reporting/report";
import { propertyLabel } from "../../src/reporting/status";
import { behaviourForFinding } from "../../src/reporting/finding-traces";
import type { Finding } from "../../src/shared/finding";
import { hasTraceStates } from "./app-helpers";

// Recorded results are immutable. Share only the usable traces across
// views, and let the cache entry go when the report leaves history.
const tracesByResults = new WeakMap<
  AnalysisResult[],
  ReadonlySet<AnalysisResult>
>();
const noTraces: ReadonlySet<AnalysisResult> = new Set();

// Trace selects by property ID. Check the whole run, including results
// hidden by a search and properties without a recorded counterexample.
export function traceTargets(
  results: AnalysisResult[] | undefined,
): ReadonlySet<AnalysisResult> {
  if (!results) return noTraces;
  const cached = tracesByResults.get(results);
  if (cached) return cached;

  const targets = new Map<string, AnalysisResult | null>();
  for (const r of results) {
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
  const traces = new Set<AnalysisResult>();
  for (const result of targets.values()) {
    if (result) traces.add(result);
  }
  tracesByResults.set(results, traces);
  return traces;
}

// Returning from Trace remounts Findings or both sides of Compare. Keep
// at most two diagnostic indexes, without retaining an evicted report.
type TraceLookup = (finding: Finding) => AnalysisResult | null;
let latest = new WeakMap<AnalysisResult[], TraceLookup>();
let previous = new WeakMap<AnalysisResult[], TraceLookup>();
const noTrace: TraceLookup = () => null;

export function findingTraces(
  results: AnalysisResult[] | undefined,
): TraceLookup {
  const traces = traceTargets(results);
  if (!results || !traces.size) return noTrace;
  const cached = latest.get(results);
  if (cached) return cached;
  const other = previous.get(results);
  if (other) {
    [latest, previous] = [previous, latest];
    return other;
  }
  const match = behaviourForFinding(results);
  const lookup: TraceLookup = (d) => {
    const result = match(d);
    return result && traces.has(result) ? result : null;
  };
  previous = latest;
  latest = new WeakMap([[results, lookup]]);
  return lookup;
}

export function TraceLink({
  result,
  onTrace,
  comparisonSource,
}: {
  result: AnalysisResult | null | undefined;
  onTrace: (propertyId: string) => void;
  comparisonSource?: string;
}) {
  if (!result) return null;
  return (
    <button
      className="text-link"
      data-comparison-source={comparisonSource}
      aria-label={`How it comes to that: ${propertyLabel(result)}`}
      onClick={() => onTrace(result.propertyId)}
    >
      How it comes to that
    </button>
  );
}
