// SPDX-License-Identifier: MIT
import { relative } from "node:path";
import {
  compareCost,
  compareReportContext,
  compareSourceFiles,
  costMaximum,
  matchCosts,
  unmatchedFindingIndices,
} from "../reporting/compare.js";
import {
  eventDifferencePage,
  eventDifferences,
} from "../reporting/event-comparison.js";
import { searchDifferences } from "../reporting/search-comparison.js";
import type { Report } from "../reporting/report.js";
import { json } from "../shared/identity.js";
import { runCounts } from "./run-counts.js";
import { eventLocation, sourceDifference } from "./run-source.js";
import { agentLimits } from "./limits.js";
import { responseBytes } from "./server-shared.js";
import {
  type FindingFilters,
  type findingPages,
  matchesFinding,
} from "./check-findings.js";
import { agentSource, interfaceOutput } from "./identities.js";
import type { AgentRun } from "./workspace.js";

export const comparisonSections = [
  "comparison",
  "comparison_index",
  "cost_comparison",
  "unmatched_costs",
  "file_comparison",
  "search_comparison",
  "event_comparison",
] as const;
type ComparisonSection = (typeof comparisonSections)[number];
export const findingChangeKinds = ["added", "notReported"] as const;
export const fileChangeKinds = [
  "changed",
  "currentOnly",
  "previousOnly",
] as const;
type ComparisonPage = FindingFilters & {
  offset: number;
  limit: number;
  eventName?: string | undefined;
  findingChange?: (typeof findingChangeKinds)[number] | undefined;
  fileChange?: (typeof fileChangeKinds)[number] | undefined;
};
type FindingsFor = ReturnType<typeof findingPages>;

export function isComparisonSection(
  section: string,
): section is ComparisonSection {
  return comparisonSections.some((name) => name === section);
}

function facts(root: string, { id, file, report, analysed }: AgentRun) {
  const { entry } = report.session;
  return {
    runId: id,
    file: relative(root, file),
    entry: entry ? agentSource(root, entry) : undefined,
    checkScope:
      analysed?.kind === "check"
        ? (analysed.checkScope ?? "related")
        : undefined,
    snapshotId: report.snapshot.id,
    requested: report.session.requested,
    state: report.session.state,
    stale: report.session.staleFiles.length > 0,
  };
}

type FileChanges = ReturnType<typeof compareSourceFiles>;

function reportSummary(
  current: AgentRun,
  previous: AgentRun,
  files?: FileChanges,
) {
  const { changedFiles, ...flags } = compareReportContext(
    current.report,
    previous.report,
    files,
  );
  return { ...flags, changedFiles: changedFiles.length };
}

// All pages share the same captured checks and source hashes. Keep
// only counts and flags, without retaining either run after eviction.
const summaries = new WeakMap<
  AgentRun,
  WeakMap<AgentRun, ReturnType<typeof reportSummary>>
>();

function comparisonSummary(
  current: AgentRun,
  previous: AgentRun,
  files?: FileChanges,
) {
  let baselines = summaries.get(current);
  if (!baselines) {
    baselines = new WeakMap();
    summaries.set(current, baselines);
  }
  let summary = baselines.get(previous);
  if (!summary) {
    summary = reportSummary(current, previous, files);
    baselines.set(previous, summary);
  }
  return summary;
}

export function compareRuns(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  section: ComparisonSection,
  page: ComparisonPage,
  findingsFor: FindingsFor,
) {
  const { offset, limit } = page;
  const files =
    section === "file_comparison" ? fileIndex(previous, current) : undefined;
  const flags = comparisonSummary(current, previous, files);
  // Staleness reflects the disk at the time each page is requested.
  const now = facts(root, current);
  const before = facts(root, previous);
  const header = {
    current: now,
    previous: before,
    ...flags,
    requestChanged:
      flags.requestChanged ||
      now.file !== before.file ||
      now.entry !== before.entry ||
      now.checkScope !== before.checkScope,
  };
  if (section === "search_comparison" || section === "event_comparison")
    return {
      ...header,
      ...differencePage(root, section, previous, current, header, page),
    };
  if (files)
    return {
      ...header,
      ...fileChanges(root, files, page, previous, current, findingsFor),
    };
  if (section === "comparison" || section === "comparison_index")
    return {
      ...header,
      ...findingChanges(root, current, previous, section, page, findingsFor),
    };
  const result =
    section === "unmatched_costs"
      ? unmatchedCosts(root, current, previous, offset, limit)
      : workEstimates(root, current, previous, offset, limit);
  return {
    ...header,
    ...result,
    offset,
    nextOffset: offset + limit < result.total ? offset + limit : null,
  };
}

// Captured rows stay fixed. Keep only the last baseline per current run
// for each index and let either run's eviction release it.
function comparisonIndex<T>(build: (previous: Report, current: Report) => T) {
  const indexes = new WeakMap<AgentRun, WeakMap<AgentRun, T>>();
  return (previous: AgentRun, current: AgentRun) => {
    const cached = indexes.get(current)?.get(previous);
    if (cached !== undefined) return cached;
    const index = build(previous.report, current.report);
    if (index !== undefined)
      indexes.set(current, new WeakMap([[previous, index]]));
    return index;
  };
}

const fileIndex = comparisonIndex((previous, current) =>
  compareSourceFiles(current, previous),
);
const eventIndex = comparisonIndex(eventDifferences);
const findingIndices = comparisonIndex((previous, current) => ({
  added: Array.from(unmatchedFindingIndices(current, previous)),
  notReported: Array.from(unmatchedFindingIndices(previous, current)),
}));

function differencePage(
  root: string,
  section: "search_comparison" | "event_comparison",
  previous: AgentRun,
  current: AgentRun,
  header: Record<string, unknown>,
  { offset, limit, eventName }: ComparisonPage,
) {
  const events = section === "event_comparison";
  const index = events ? eventIndex(previous, current) : undefined;
  // Pairing requires unique names. Locate the one possible match before
  // formatting any spans, keeping offsets in the full list of changes.
  let start = offset;
  if (index && eventName !== undefined) {
    while (start < index.rows.length && index.rows[start]!.name !== eventName)
      start++;
    limit = 1;
  }
  const changes = events
    ? index &&
      eventDifferencePage(index, start, limit, {
        previous: eventLocation(root, previous),
        current: eventLocation(root, current),
      })
    : searchDifferences(previous.report, current.report);
  if (!changes)
    throw Error(
      events
        ? "Use two completed runs of the same method and entry with unique recorded event names."
        : "Use two completed simulate or verify runs with a state-domain result for the same entry.",
    );
  const meaning = events
    ? "Changed event counts, requirements and recorded paths by name. Use firstPathDifferenceIndex as the event_path offset in each run. A null side means no count was recorded. Simulation counts executions, not reachability."
    : "Changed recorded bounds, tool versions and unambiguous simulation seeds. Null means not recorded. Check settingsDigestsMatch and completion separately.";
  const items = [];
  let seen = 0;
  // Reserve space for the metadata and both counters. Wrapping each row
  // separately covers the indentation and separators of the final array.
  let remaining =
    agentLimits.responseBytes -
    responseBytes({
      ...header,
      offset,
      meaning,
      items: [],
      total: Number.MAX_SAFE_INTEGER,
      nextOffset: Number.MAX_SAFE_INTEGER,
    });
  for (const change of changes) {
    // Search differences stream from the start and must be counted to the end.
    if (!index && seen++ < offset) continue;
    if (items.length === limit || remaining < 0) continue;
    remaining -= Buffer.byteLength(json({ items: [change] }));
    if (remaining < 0) {
      if (!items.length)
        throw Error(
          `${events ? "Event" : "Search"} difference at offset ${start} exceeds the 256 KiB response limit. Use offset ${start + 1} to skip it.`,
        );
      if (index) break;
      continue;
    }
    items.push(change);
  }
  const total = index?.rows.length ?? seen;
  const end = offset + items.length;
  return {
    offset,
    meaning,
    total,
    items,
    nextOffset: eventName === undefined && end < total ? end : null,
  };
}

// Each index array belongs to one side of one immutable comparison. Build
// its counts only for filtered file pages and release them with the array.
const findingCounts = new WeakMap<number[], Map<string, number>>();
const tracedCounts = new WeakMap<number[], Map<string, number>>();

function findingsByFile(
  previous: AgentRun,
  current: AgentRun,
  change: (typeof findingChangeKinds)[number],
  findingsFor: FindingsFor,
  traceOnly = false,
) {
  const indices = findingIndices(previous, current)[change];
  const cache = traceOnly ? tracedCounts : findingCounts;
  const cached = cache.get(indices);
  if (cached) return cached;
  const { report } = change === "added" ? current : previous;
  const counts = new Map<string, number>();
  if (!indices.length || (traceOnly && !runCounts(report).counterexamples))
    return counts;
  const traceFor = traceOnly ? findingsFor(report, true).traceFor : undefined;
  for (const index of indices) {
    const finding = report.diagnostics[index]!;
    if (traceOnly && !traceFor?.(finding)) continue;
    const file = finding.span.file;
    counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  cache.set(indices, counts);
  return counts;
}

function fileChanges(
  root: string,
  { before, after, changedFiles }: FileChanges,
  {
    offset,
    limit,
    file: selectedFile,
    fileChange,
    findingChange,
    traceOnly,
  }: ComparisonPage,
  previous: AgentRun,
  current: AgentRun,
  findingsFor: FindingsFor,
) {
  const counts = findingChange
    ? findingsByFile(previous, current, findingChange, findingsFor, traceOnly)
    : undefined;
  const items = [];
  let nextOffset: number | null = null;
  const end = counts?.size === 0 ? 0 : changedFiles.length;
  for (let i = offset; i < end; i++) {
    const file = changedFiles[i]!;
    const findingCount = counts?.get(file);
    if (counts && findingCount === undefined) continue;
    const change = !before.has(file)
      ? "currentOnly"
      : !after.has(file)
        ? "previousOnly"
        : "changed";
    if (fileChange !== undefined && change !== fileChange) continue;
    const path = relative(root, file);
    if (selectedFile !== undefined && path !== selectedFile) continue;
    if (items.length === limit) {
      nextOffset = i;
      break;
    }
    const firstDifference =
      selectedFile !== undefined && change === "changed"
        ? sourceDifference(root, file, previous, current)
        : undefined;
    items.push({
      file: path,
      change,
      previousHash: before.get(file) ?? null,
      currentHash: after.get(file) ?? null,
      ...(findingCount !== undefined && { findingCount }),
      ...(firstDifference && { firstDifference }),
    });
  }
  return {
    total: changedFiles.length,
    items,
    meaning:
      "A file captured by only one run can reflect different check coverage. Use read_source with the file and a runId whose hash is present.",
    offset,
    nextOffset,
  };
}

function workEstimates(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  offset: number,
  limit: number,
) {
  const items: (ReturnType<typeof compareCost> & { propertyId: string })[] = [];
  const counts = matchCosts(
    current.report,
    previous.report,
    (result, prior, index) => {
      if (index >= offset && items.length < limit)
        items.push({
          propertyId: agentSource(root, result.propertyId),
          ...compareCost(result, prior),
        });
    },
  );
  return {
    ...counts,
    items,
    meaning:
      "Only estimates present in both runs are paired. A difference is the current upper bound minus the previous one. Missing estimates do not mean zero work.",
  };
}

function unmatchedCosts(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  offset: number,
  limit: number,
) {
  const items: {
    side: "current" | "previous";
    runId: string;
    propertyId: string;
    completion: string;
    maximum: string | null;
  }[] = [];
  let index = 0;
  const { currentOnly, previousOnly } = matchCosts(
    current.report,
    previous.report,
    undefined,
    (result, side) => {
      if (index++ < offset || items.length >= limit) return;
      items.push({
        side,
        runId: side === "current" ? current.id : previous.id,
        propertyId: agentSource(root, result.propertyId),
        completion: result.completion,
        maximum: costMaximum(result)?.toString() ?? null,
      });
    },
  );
  return {
    total: currentOnly + previousOnly,
    currentOnly,
    previousOnly,
    items,
    meaning:
      "These estimates appear in only one run. Missing estimates do not mean zero work. Use each runId and propertyId with section costs for the evidence.",
  };
}

/** Each finding belongs to its own snapshot. */
function findingChanges(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  section: "comparison" | "comparison_index",
  page: ComparisonPage,
  findingsFor: FindingsFor,
) {
  const { offset, limit, findingChange } = page;
  const changes = findingIndices(previous, current);
  const added = changes.added.length;
  const notReported = changes.notReported.length;
  const items = [];
  let nextOffset: number | null = null;
  // Added findings come first. Skip whole groups without renumbering rows.
  const noTraces = (run: AgentRun) =>
    page.traceOnly && runCounts(run.report).counterexamples === 0;
  const firstPrevious = Math.max(offset, added);
  const start =
    findingChange === "notReported" || (offset < added && noTraces(current))
      ? firstPrevious
      : offset;
  const end = findingChange === "added" ? added : added + notReported;
  for (let i = start; i < end; i++) {
    // Only consult the baseline when the page reaches its first candidate.
    if (i === firstPrevious && noTraces(previous)) break;
    const change = i < added ? "added" : "notReported";
    const run = i < added ? current : previous;
    const findingIndex = changes[change][i < added ? i : i - added]!;
    const d = run.report.diagnostics[findingIndex]!;
    if (!matchesFinding(root, d, page)) continue;
    const { present, traceFor } = findingsFor(
      run.report,
      runCounts(run.report).counterexamples > 0,
    );
    const trace = traceFor?.(d);
    if (page.traceOnly && !trace) continue;
    if (items.length === limit) {
      nextOffset = i;
      break;
    }
    if (section === "comparison_index") {
      items.push({
        change,
        runId: run.id,
        findingIndex,
        code: d.code,
        severity: d.severity,
        span: { ...d.span, file: agentSource(root, d.span.file) },
        relatedLocationCount: d.related.length,
        ...(trace && { trace }),
      });
    } else {
      items.push({
        change,
        runId: run.id,
        finding: interfaceOutput(root, { ...present(d), trace }),
      });
    }
  }
  return {
    added,
    notReported,
    total: added + notReported,
    items,
    meaning:
      "Compares the two captured reports. A finding can disappear when checks, scope or coverage change. Its absence alone does not prove a fix.",
    offset,
    nextOffset,
  };
}
