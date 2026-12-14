// SPDX-License-Identifier: MIT
// One transfer format in both directions. A small selection may have
// many more checks in dependent files than in the selected files.
import type { Report } from "../../src/reporting/report";

export const batchSize = 128;

export function rowCount(report: Report) {
  const { consumers } = report;
  return Math.max(
    report.results.length,
    report.diagnostics.length,
    report.dependencies.length,
    consumers?.results.length ?? 0,
    consumers?.diagnostics.length ?? 0,
    consumers?.symbolIds.length ?? 0,
  );
}

export function reportRows(report?: Report, start = 0) {
  const end = start + batchSize;
  const consumers = report?.consumers;
  return {
    results: report?.results.slice(start, end) ?? [],
    diagnostics: report?.diagnostics.slice(start, end) ?? [],
    dependencies: report?.dependencies.slice(start, end) ?? [],
    consumerResults: consumers?.results.slice(start, end) ?? [],
    consumerDiagnostics: consumers?.diagnostics.slice(start, end) ?? [],
    symbolIds: consumers?.symbolIds.slice(start, end) ?? [],
  };
}

export type ReportRows = ReturnType<typeof reportRows>;

export function appendRows(rows: ReportRows, batch: ReportRows) {
  rows.results.push(...batch.results);
  rows.diagnostics.push(...batch.diagnostics);
  rows.dependencies.push(...batch.dependencies);
  rows.consumerResults.push(...batch.consumerResults);
  rows.consumerDiagnostics.push(...batch.consumerDiagnostics);
  rows.symbolIds.push(...batch.symbolIds);
}

// Send just the metadata with empty lists, then attach the completed
// lists at the destination. Preserve reports without a consumer section.
export function withRows(report: Report, rows = reportRows()): Report {
  const { consumerResults, consumerDiagnostics, symbolIds, ...primary } = rows;
  const copy = { ...report, ...primary };
  if (report.consumers)
    copy.consumers = {
      ...report.consumers,
      results: consumerResults,
      diagnostics: consumerDiagnostics,
      symbolIds,
    };
  return copy;
}
