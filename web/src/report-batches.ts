// SPDX-License-Identifier: MIT
// One transfer format in both directions. A small selection may have
// many more checks in dependent files than in the selected files.
import type { Report } from "../../src/reporting/report";

const batchSize = 128;
const sourceCharacters = 256 * 1024;

function rowCount(report: Report) {
  const { consumers } = report;
  return Math.max(
    report.snapshot.files.length,
    report.results.length,
    report.diagnostics.length,
    report.dependencies.length,
    consumers?.results.length ?? 0,
    consumers?.diagnostics.length ?? 0,
    consumers?.symbolIds.length ?? 0,
  );
}

// Advance every list by the same range. Keep an oversized file intact
// and send it alone so even a single large file always makes progress.
export function* reportBatches(report: Report, includeSource: boolean) {
  const total = rowCount(report);
  const { files } = report.snapshot;
  let start = 0;
  while (start < total) {
    let end = Math.min(start + batchSize, total);
    if (includeSource) {
      let characters = 0;
      for (let i = start; i < end && i < files.length; i++) {
        characters += files[i]!.text.length;
        if (characters > sourceCharacters) {
          end = Math.max(start + 1, i);
          break;
        }
      }
    }
    const rows = reportRows(report, start, end);
    // Copy only this batch's metadata before it crosses to the export worker.
    if (!includeSource)
      rows.files = rows.files.map(({ file, hash }) => ({
        file,
        hash,
        text: "",
      }));
    yield { rows, start, end, total };
    start = end;
  }
}

export function reportRows(
  report?: Report,
  start = 0,
  end = start + batchSize,
) {
  const consumers = report?.consumers;
  return {
    files: report?.snapshot.files.slice(start, end) ?? [],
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
  rows.files.push(...batch.files);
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
  const { files, consumerResults, consumerDiagnostics, symbolIds, ...primary } =
    rows;
  const copy = {
    ...report,
    ...primary,
    snapshot: { ...report.snapshot, files },
  };
  if (report.consumers)
    copy.consumers = {
      ...report.consumers,
      results: consumerResults,
      diagnostics: consumerDiagnostics,
      symbolIds,
    };
  return copy;
}
