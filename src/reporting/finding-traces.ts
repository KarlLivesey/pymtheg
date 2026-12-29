// SPDX-License-Identifier: MIT
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import type { AnalysisResult } from "./report.js";

function location({ file, start, end }: Span) {
  return [file, start, end];
}

// Report and result diagnostics are separate objects after import.
export function findingKey(d: Finding) {
  return JSON.stringify([
    d.code,
    d.severity,
    d.message,
    location(d.span),
    d.path,
    d.related.map(location),
  ]);
}

export function behaviourForFinding(results: AnalysisResult[] | undefined) {
  const matches = new Map<string, AnalysisResult | null>();
  for (const r of results ?? []) {
    if (r.analysisKind !== "behaviour") continue;
    for (const diagnostic of r.diagnostics) {
      const key = findingKey(diagnostic);
      // A repeated diagnostic in one result still identifies that result.
      if (matches.get(key) === r) continue;
      matches.set(key, matches.has(key) ? null : r);
    }
  }
  return (d: Finding) => (matches.size ? matches.get(findingKey(d)) : null);
}
