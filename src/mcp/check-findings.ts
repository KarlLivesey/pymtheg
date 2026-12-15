// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
import { findingPresenter, type SourceLocation } from "../reporting/explain.js";
import { agentSource } from "./identities.js";
import { findingTraceLinks } from "./run-trace.js";

interface FindingIndex {
  present: ReturnType<typeof findingPresenter>;
  traceFor?: ReturnType<typeof findingTraceLinks>;
}

// Findings and captured sources stay fixed while read_run refreshes staleness.
// Keep the two latest indexes for comparisons, each under a single weak key.
export function findingPages(root: string) {
  let last = new WeakMap<Report, FindingIndex>();
  let previous = new WeakMap<Report, FindingIndex>();
  return (report: Report, withTraces: boolean) => {
    let index = last.get(report);
    if (!index) {
      index = previous.get(report);
      if (index) [last, previous] = [previous, last];
      else {
        index = { present: findingPresenter(report) };
        previous = last;
        last = new WeakMap([[report, index]]);
      }
    }
    if (withTraces && !("traceFor" in index))
      index.traceFor = findingTraceLinks(root, report.results);
    return {
      present: index.present,
      traceFor: withTraces ? index.traceFor : undefined,
    };
  };
}

/** First-page presentation only. The immutable full diagnostics remain in read_run. */
export function firstFindings(root: string, report: Report) {
  let clipped = false;
  const text = (s: string, limit: number) => {
    if (s.length <= limit) return s;
    clipped = true;
    let end = limit;
    if (
      /[\uD800-\uDBFF]/.test(s[end - 1] ?? "") &&
      /[\uDC00-\uDFFF]/.test(s[end] ?? "")
    )
      end--;
    return s.slice(0, end) + "… [read_run for full finding]";
  };
  const items: Record<string, unknown>[] = [];
  const present = findingPresenter(report);
  for (const diagnostic of report.diagnostics.slice(0, 10)) {
    const related = diagnostic.related.slice(0, 2);
    if (related.length < diagnostic.related.length) clipped = true;
    const full = present({ ...diagnostic, related });
    const location = (l: SourceLocation) => ({
      file: agentSource(root, l.file),
      start: l.start,
      end: l.end,
      line: l.line,
      column: l.column,
      excerpt: l.excerpt === null ? null : text(l.excerpt, 200),
    });
    const item = {
      code: full.code,
      severity: full.severity,
      title: text(full.title, 160),
      message: text(full.message, 800),
      why: text(full.why, 400),
      nextStep: text(full.nextStep, 400),
      evidenceNote: text(full.evidenceNote, 300),
      location: location(full.location),
      relatedLocations: full.relatedLocations.map(location),
      relatedLocationCount: diagnostic.related.length,
    };
    if (Buffer.byteLength(JSON.stringify([...items, item])) > 32768) break;
    items.push(item);
  }
  return {
    items,
    total: report.diagnostics.length,
    offset: 0,
    limit: 10,
    nextOffset: items.length < report.diagnostics.length ? items.length : null,
    truncated: clipped || items.length < report.diagnostics.length,
    previewClipped: clipped,
    fullFindings:
      "For full text use read_run section=findings offset=0 with this runId; for additional findings continue at nextOffset.",
  };
}
