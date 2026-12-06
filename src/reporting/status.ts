// SPDX-License-Identifier: MIT
import type { Report, AnalysisResult } from "./report.js";
/** The declaration a result belongs to: its property ID up to the first `/`. */
const resultOwner = (x: AnalysisResult) =>
  x.propertyId.slice(x.propertyId.indexOf("#") + 1).split("/")[0];
/**
 * The exit status of a run, for the CLI, MCP and Studio alike. For a run with
 * an entry (simulate and verify), only that declaration's results count;
 * design errors, stale sources and a failed or cancelled run count whatever
 * they belong to.
 */
export function exitStatus(r: Report): number {
  const entry = r.session.entry;
  const owner = entry?.slice(entry.indexOf("#") + 1);
  const results =
    owner === undefined
      ? r.results
      : r.results.filter((x) => resultOwner(x) === owner);
  if (
    r.session.state === "Cancelled" ||
    r.results.some((x) => x.completion === "cancelled")
  )
    return 130;
  if (
    r.session.state === "Failed" ||
    r.results.some((x) => x.completion === "failed")
  )
    return 3;
  if (
    r.diagnostics.some((d) => d.severity === "error") ||
    results.some((x) => x.outcome === "counterexample")
  )
    return 1;
  if (
    r.session.staleFiles.length ||
    results.some((x) => x.completion !== "complete")
  )
    return 2;
  return 0;
}

/**
 * The machines (by declaration id) a check-only report covered without
 * running their events or testing their invariants.
 */
export function uncheckedMachines(
  report: Report,
  machineIds: readonly string[],
): string[] {
  if (report.session.requested !== "check") return [];
  const reported = new Set(report.results.map((r) => r.propertyId));
  return machineIds.filter((id) =>
    reported.has(`${id}/types-effects-outcomes`),
  );
}
export function reportStatus(report: Report): string {
  const status = exitStatus(report);
  if (report.session.staleFiles.length) return "Earlier source snapshot";
  return status === 130
    ? "Cancelled"
    : status === 3
      ? "Run could not complete"
      : status === 1
        ? "Needs attention"
        : status === 2
          ? "Not fully checked"
          : "Requested checks finished";
}
export function outcomeLabel(result: AnalysisResult): string {
  if (result.completion === "cancelled") return "Cancelled";
  if (result.completion === "timed_out") return "Time budget exhausted";
  if (result.completion === "unsupported")
    return "Outside the supported subset";
  if (result.completion === "failed") return "Check failed to run";
  if (result.outcome === "counterexample") return "Problem found";
  if (result.completion === "incomplete") return "Still unresolved";
  if (result.outcome === "established") return "Established for this check";
  if (result.outcome === "no_counterexample")
    return result.method === "simulation"
      ? "No violation in sampled runs"
      : "No violation in this finite model";
  return result.outcome === "not_run" ? "Not checked" : "Not established";
}
export function propertyLabel(result: AnalysisResult): string {
  const id = result.propertyId.split("#").at(-1) ?? result.propertyId;
  const owner = id.split("/")[0] ?? id;
  if (result.analysisKind === "behaviour") {
    const property = id.split("/").at(-1) ?? id;
    const names: Record<string, string> = {
      environmentInvariantsHold: "Provider safety conditions",
      resourcesSettled: "Resource cleanup",
      assertionsHold: "Declared assertions",
      callContractsHold: "Call requirements",
      postconditionsHold: "Result conditions",
      executionSafe: "Supported execution only",
      arithmeticDefined: "No division by zero",
      flowCanComplete: "Flow can complete",
    };
    return `${owner} · ${names[property] ?? property}`;
  }
  const kind: Record<string, string> = {
    "types-effects-outcomes": "Interfaces, outcomes and effects",
    ownership: "Resource ownership and cleanup",
    "ownership-lifecycle": "Resource ownership and cleanup",
    feasibility: "Entry conditions",
    contracts: "Result conditions",
    "call-contract": "Call requirements",
    arithmetic: "Division by zero",
    "scope-validation": "Scenario scope entries",
    cost: "Work count",
    behaviour: "Behaviour",
  };
  return `${owner} · ${kind[result.analysisKind] ?? result.analysisKind}`;
}
