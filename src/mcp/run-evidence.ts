// SPDX-License-Identifier: MIT
import { costMaximum } from "../reporting/compare.js";
import type { AnalysisResult } from "../reporting/report.js";
import { traceSummary } from "../reporting/trace.js";
import { json } from "../shared/identity.js";
import { agentSource } from "./identities.js";
import { agentLimits } from "./limits.js";
import type { AgentRun } from "./workspace.js";

export function selectProperties(
  root: string,
  results: AnalysisResult[],
  propertyId: string | undefined,
) {
  if (propertyId === undefined) return results;
  const matches = results.filter(
    (r) =>
      agentSource(root, r.propertyId) === propertyId ||
      r.propertyId === propertyId,
  );
  if (!matches.length) throw Error("Property does not belong to this run");
  return matches;
}

function propertySummary(root: string, r: AnalysisResult) {
  const work = r.witnessOrDerivation;
  return {
    propertyId: agentSource(root, r.propertyId),
    analysisKind: r.analysisKind,
    method: r.method,
    outcome: r.outcome,
    completion: r.completion,
    exhaustive: r.exhaustive,
    witnessValidation: r.witnessValidation,
    trace: traceSummary(r),
    assumptionCount: r.assumptions.length,
    obligationCount: r.outstandingObligations.length,
    ...(r.analysisKind === "cost"
      ? {
          metric:
            work &&
            typeof work === "object" &&
            "metric" in work &&
            typeof work.metric === "string"
              ? work.metric
              : null,
          maximum: costMaximum(r)?.toString() ?? null,
        }
      : {}),
  };
}

function* entriesFrom(
  root: string,
  results: AnalysisResult[],
  field: "assumptions" | "outstandingObligations" | null,
  offset: number,
) {
  if (field === null) {
    for (let i = offset; i < results.length; i++)
      yield propertySummary(root, results[i]!);
    return;
  }
  let skip = offset;
  for (const result of results) {
    const entries = result[field];
    if (skip >= entries.length) {
      skip -= entries.length;
      continue;
    }
    const propertyId = agentSource(root, result.propertyId);
    for (let index = skip; index < entries.length; index++)
      yield { propertyId, index, text: entries[index]! };
    skip = 0;
  }
}

/** Count whole lists, but only materialize the requested entries. */
export function evidencePage(
  root: string,
  run: AgentRun,
  section: "property_index" | "assumptions" | "obligations",
  propertyId: string | undefined,
  offset: number,
  limit: number,
) {
  const results = selectProperties(root, run.report.results, propertyId);
  const field =
    section === "property_index"
      ? null
      : section === "assumptions"
        ? "assumptions"
        : "outstandingObligations";
  const total =
    field === null
      ? results.length
      : results.reduce((count, r) => count + r[field].length, 0);
  const items = [];
  // Leave room for the fixed-size run and paging metadata. Counting each
  // item in its own array also covers indentation in the final response.
  let remaining = agentLimits.responseBytes - 1024;
  for (const item of entriesFrom(root, results, field, offset)) {
    remaining -= Buffer.byteLength(json({ items: [item] }));
    if (remaining < 0 && items.length) break;
    items.push(item);
    if (items.length === limit) break;
  }
  return {
    runId: run.id,
    snapshotId: run.report.snapshot.id,
    stale: run.report.session.staleFiles.length > 0,
    section,
    total,
    offset,
    items,
    nextOffset: offset + items.length < total ? offset + items.length : null,
  };
}
