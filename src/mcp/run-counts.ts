// SPDX-License-Identifier: MIT
import {
  exitStatus,
  type AnalysisResult,
  type Report,
} from "../reporting/report.js";
import { isBehaviourSearch } from "../reporting/status.js";
import { countEvidence, evidenceCounts } from "../reporting/evidence-counts.js";
import { tracePage } from "../reporting/trace.js";

const unresolvedClaimPreview = 5;

function countReport(report: Report, stale: boolean) {
  const status = exitStatus(report);
  let errors = 0,
    warnings = 0,
    info = 0,
    consumerErrors = 0;
  for (const finding of report.diagnostics) {
    if (finding.severity === "error") errors++;
    if (finding.severity === "warning") warnings++;
    if (finding.severity === "info") info++;
  }
  for (const finding of report.consumers?.diagnostics ?? [])
    if (finding.severity === "error") consumerErrors++;

  let complete = 0,
    counterexamples = 0,
    structuralFindings = 0;
  const evidence = evidenceCounts();
  // No behaviour checks means no claim about exhaustiveness.
  let exhaustive: boolean | null = null;
  let search: AnalysisResult | undefined;
  const deadlockId =
    report.session.entry && report.session.entry + "/deadlock-free";
  let deadlock: AnalysisResult | undefined;
  const unresolvedClaims: AnalysisResult[] = [];
  for (const result of report.results) {
    countEvidence(evidence, result);
    if (result.completion === "complete") complete++;
    else if (unresolvedClaims.length < unresolvedClaimPreview)
      unresolvedClaims.push(result);

    const behaviour = result.analysisKind === "behaviour";
    if (behaviour) {
      exhaustive = exhaustive !== false && result.exhaustive === true;
      if (!search && isBehaviourSearch(result)) search = result;
      if (result.propertyId === deadlockId) deadlock = result;
    }
    if (result.outcome !== "counterexample") continue;
    if (result.witnessValidation === "source_replayed") counterexamples++;
    else if (!behaviour) structuralFindings++;
    else if (tracePage(result, 0, 0, { immutable: true }).total > 0)
      counterexamples++;
  }
  return {
    stale,
    status,
    errors,
    warnings,
    info,
    consumerErrors,
    byMethod: evidence.byMethod,
    workEstimates: evidence.workEstimates,
    behaviour: { modelsExplored: evidence.models.size, ...evidence.checks },
    exhaustive,
    search,
    deadlock,
    complete,
    unresolvedClaims,
    counterexamples,
    structuralFindings,
  };
}

// MCP publishes completed reports. Only staleFiles changes between reads.
// The shared exit status uses its presence. Each page still lists the live paths.
const counts = new WeakMap<Report, ReturnType<typeof countReport>>();

export function runCounts(report: Report) {
  const stale = report.session.staleFiles.length > 0;
  const known = counts.get(report);
  if (known?.stale === stale) return known;
  const result = countReport(report, stale);
  counts.set(report, result);
  return result;
}
