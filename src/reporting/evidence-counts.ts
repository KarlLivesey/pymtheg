// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "./report.js";

// Older flows recorded the input scope as a JSON object before they counted
// feasible inputs. A machine state named inputScope has a domain instead.
function behaviourCheck({ propertyId, measurements, scope }: AnalysisResult) {
  if (!scope.modelHash && propertyId.endsWith("/backend"))
    return "backendIssues";
  if (propertyId.endsWith("/deadlock-free")) return "deadlockChecks";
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

export function evidenceCounts() {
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
    deadlockChecks: 0,
    backendIssues: 0,
  };
  return { byMethod, checks, models: new Set<string>(), workEstimates: 0 };
}

// Collect the breakdown during the caller's pass over the recorded results.
// A method alone can describe a request refused before it visited any state.
export function countEvidence(
  counts: ReturnType<typeof evidenceCounts>,
  result: AnalysisResult,
) {
  counts.byMethod[result.method]++;
  if (result.analysisKind === "cost") counts.workEstimates++;
  if (result.analysisKind !== "behaviour") return;
  counts.checks[behaviourCheck(result)]++;
  if (result.scope.modelHash && (result.measurements.distinctStates ?? 0) > 0)
    counts.models.add(result.scope.modelHash);
}
