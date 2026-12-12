// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../reporting/report.js";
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

/** Count whole lists, but only materialize the requested entries. */
export function evidencePage(
  root: string,
  run: AgentRun,
  section: "assumptions" | "obligations",
  propertyId: string | undefined,
  offset: number,
  limit: number,
) {
  const results = selectProperties(root, run.report.results, propertyId);
  const field =
    section === "assumptions" ? "assumptions" : "outstandingObligations";
  const total = results.reduce((count, r) => count + r[field].length, 0);
  const items: { propertyId: string; index: number; text: string }[] = [];
  let skip = offset;
  // Leave room for the fixed-size run and paging metadata. Counting each
  // item in its own array also covers indentation in the final response.
  let remaining = agentLimits.responseBytes - 1024;
  page: for (const result of results) {
    const entries = result[field];
    if (skip >= entries.length) {
      skip -= entries.length;
      continue;
    }
    const id = agentSource(root, result.propertyId);
    for (let index = skip; index < entries.length; index++) {
      const item = { propertyId: id, index, text: entries[index]! };
      remaining -= Buffer.byteLength(json({ items: [item] }));
      if (remaining < 0 && items.length) break page;
      items.push(item);
      if (items.length === limit) break page;
    }
    skip = 0;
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
