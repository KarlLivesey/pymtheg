// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
import type { Finding } from "../shared/identity.js";
import { findingPresenter, type SourceLocation } from "../reporting/explain.js";
import { agentSource, interfaceOutput } from "./identities.js";
import { findingTraceLinks } from "./run-trace.js";
import { output } from "./server-shared.js";
import type { summary as runSummary } from "./workspace.js";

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
        // Compact comparisons need trace links without indexing explanations.
        let present: FindingIndex["present"] | undefined;
        index = {
          present: (finding) => (present ??= findingPresenter(report))(finding),
        };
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

export type FindingFilters = {
  traceOnly?: boolean | undefined;
  file?: string | undefined;
  severity?: Finding["severity"] | undefined;
  findingCode?: string | undefined;
};

export function matchesFinding(
  root: string,
  diagnostic: Finding,
  { file, severity, findingCode }: FindingFilters,
) {
  return (
    (findingCode === undefined || diagnostic.code === findingCode) &&
    (severity === undefined || diagnostic.severity === severity) &&
    (file === undefined || agentSource(root, diagnostic.span.file) === file)
  );
}

export function readFindings(
  root: string,
  report: Report,
  summary: ReturnType<typeof runSummary>,
  section: "findings" | "consumer_findings",
  page: FindingFilters & {
    offset: number;
    limit: number;
    findingIndex?: number | undefined;
  },
  findingsFor: ReturnType<typeof findingPages>,
) {
  const {
    offset,
    limit,
    file,
    severity,
    findingCode,
    findingIndex,
    traceOnly,
  } = page;
  const diagnostics =
    section === "findings"
      ? report.diagnostics
      : (report.consumers?.diagnostics ?? []);
  const withTraces =
    section === "findings" && summary.results.counterexamples > 0;
  if (findingIndex !== undefined) {
    const diagnostic = diagnostics[findingIndex];
    if (!diagnostic) throw Error(`Finding index is outside ${section}.`);
    const total = diagnostic.related.length;
    const { present, traceFor } = findingsFor(report, withTraces);
    const { related, relatedLocations, ...finding } = present({
      ...diagnostic,
      related: diagnostic.related.slice(offset, offset + limit),
    });
    return output({
      summary,
      findingIndex,
      ...interfaceOutput(root, {
        finding: { ...finding, trace: traceFor?.(diagnostic) },
        items: relatedLocations,
      }),
      total,
      offset,
      nextOffset:
        offset + related.length < total ? offset + related.length : null,
    });
  }

  // Keep positions in the full list, including the next matching offset.
  const filtered =
    file !== undefined ||
    severity !== undefined ||
    findingCode !== undefined ||
    traceOnly;
  const total = diagnostics.length;
  const items = [];
  let index: ReturnType<typeof findingsFor> | undefined;
  let first: number | undefined;
  let nextOffset: number | null = null;
  const end = traceOnly && !withTraces ? 0 : total;
  for (let i = offset; i < end; i++) {
    const diagnostic = diagnostics[i]!;
    if (!matchesFinding(root, diagnostic, page)) continue;
    index ??= findingsFor(report, withTraces);
    const trace = index.traceFor?.(diagnostic);
    if (traceOnly && !trace) continue;
    if (items.length === limit) {
      nextOffset = i;
      break;
    }
    first ??= i;
    items.push(
      interfaceOutput(root, {
        ...index.present(diagnostic),
        ...(filtered && { findingIndex: i }),
        trace,
      }),
    );
  }
  return output(
    {
      summary,
      file,
      severity,
      findingCode,
      traceOnly,
      total,
      offset,
      items,
      nextOffset,
    },
    false,
    `request a smaller page. For one large finding, use section ${section} with findingIndex=${first ?? offset} and offset=0${filtered ? " without filters" : ""} to page its related locations.`,
  );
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
