// SPDX-License-Identifier: MIT
import {
  exitStatus,
  type AnalysisResult,
  type Report,
} from "../reporting/report.js";
import { isBehaviourSearch } from "../reporting/status.js";
import { tracePage } from "../reporting/trace.js";

const unresolvedClaimPreview = 5;

// Older flows recorded the input scope as a JSON object before they counted
// feasible inputs. A machine state named inputScope has a domain instead.
function behaviourCheck({ propertyId, measurements, scope }: AnalysisResult) {
  if (!scope.modelHash && propertyId.endsWith("/backend"))
    return "backendIssues";
  if (propertyId.endsWith("/state-domains")) return "stateDomainChecks";
  if (/\/eventually\/[^/]+$/.test(propertyId)) return "eventuallyRules";
  if (
    measurements.feasibleInputTuples !== undefined ||
    scope.bounds?.inputScope?.startsWith("{")
  )
    return propertyId.endsWith("/invariant/assertionsHold")
      ? "assertionGroups"
      : "otherFlowChecks";
  if (/\/invariant\/[^/]+$/.test(propertyId)) return "machineInvariants";
  return "backendIssues";
}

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
    structuralFindings = 0,
    workEstimates = 0;
  const byMethod: Record<AnalysisResult["method"], number> = {
    structural: 0,
    abstract_interpretation: 0,
    heuristic: 0,
    finite_model_check: 0,
    simulation: 0,
  };
  const checks = {
    assertionGroups: 0,
    otherFlowChecks: 0,
    machineInvariants: 0,
    eventuallyRules: 0,
    stateDomainChecks: 0,
    backendIssues: 0,
  };
  const models = new Set<string>();
  // No behaviour checks means no claim about exhaustiveness.
  let exhaustive: boolean | null = null;
  let search: AnalysisResult | undefined;
  const unresolvedClaims: AnalysisResult[] = [];
  for (const result of report.results) {
    byMethod[result.method]++;
    if (result.analysisKind === "cost") workEstimates++;
    if (result.completion === "complete") complete++;
    else if (unresolvedClaims.length < unresolvedClaimPreview)
      unresolvedClaims.push(result);

    const behaviour = result.analysisKind === "behaviour";
    if (behaviour) {
      checks[behaviourCheck(result)]++;
      // One measured search supplies many results. A method on its own can
      // also describe an unsupported request that never visited a state.
      if (
        result.scope.modelHash &&
        (result.measurements.distinctStates ?? 0) > 0
      )
        models.add(result.scope.modelHash);
      exhaustive = exhaustive !== false && result.exhaustive === true;
      if (!search && isBehaviourSearch(result)) search = result;
    }
    if (result.outcome !== "counterexample") continue;
    if (result.witnessValidation === "source_replayed") counterexamples++;
    else if (!behaviour) structuralFindings++;
    else if (tracePage(result, 0, 0).total > 0) counterexamples++;
  }
  return {
    stale,
    status,
    errors,
    warnings,
    info,
    consumerErrors,
    byMethod,
    workEstimates,
    behaviour: { modelsExplored: models.size, ...checks },
    exhaustive,
    search,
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
