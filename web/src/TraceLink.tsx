// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../../src/reporting/report";
import { propertyLabel } from "../../src/reporting/status";
import type { Finding, Span } from "../../src/shared/identity";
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

function location({ file, start, end }: Span) {
  return [file, start, end];
}

// Report and result diagnostics are separate objects after import.
function findingKey(d: Finding) {
  return JSON.stringify([
    d.code,
    d.severity,
    d.message,
    location(d.span),
    d.path,
    d.related.map(location),
  ]);
}

export function findingTraces(results: AnalysisResult[] | undefined) {
  const targets = traceTargets(results);
  const matches = new Map<string, AnalysisResult | null>();
  for (const r of results ?? []) {
    if (r.analysisKind !== "behaviour") continue;
    const target = targets.get(r.propertyId) ?? null;
    for (const diagnostic of r.diagnostics) {
      const key = findingKey(diagnostic);
      // A repeated diagnostic in one result still identifies that result.
      if (matches.get(key) === r) continue;
      matches.set(key, matches.has(key) ? null : target);
    }
  }
  return (d: Finding) => (matches.size ? matches.get(findingKey(d)) : null);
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
