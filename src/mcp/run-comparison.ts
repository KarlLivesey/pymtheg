// SPDX-License-Identifier: MIT
import { relative } from "node:path";
import {
  compareCost,
  compareFindings,
  compareReportContext,
  compareSourceFiles,
} from "../reporting/compare.js";
import type { AnalysisResult } from "../reporting/report.js";
import { findingPresenter } from "../reporting/explain.js";
import { agentSource, interfaceOutput } from "./identities.js";
import type { AgentRun } from "./workspace.js";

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
  section: "comparison" | "cost_comparison" | "file_comparison",
  offset: number,
  limit: number,
) {
  const files =
    section === "file_comparison"
      ? compareSourceFiles(current.report, previous.report)
      : undefined;
  const flags = comparisonSummary(current, previous, files);
  // Staleness reflects the disk at the time each page is requested.
  const now = facts(root, current);
  const before = facts(root, previous);
  const result = files
    ? fileChanges(root, files, offset, limit)
    : section === "comparison"
      ? findingChanges(root, current, previous, offset, limit)
      : workEstimates(root, current, previous, offset, limit);
  return {
    current: now,
    previous: before,
    ...flags,
    requestChanged:
      flags.requestChanged ||
      now.file !== before.file ||
      now.entry !== before.entry ||
      now.checkScope !== before.checkScope,
    ...result,
    offset,
    nextOffset: offset + limit < result.total ? offset + limit : null,
  };
}

function fileChanges(
  root: string,
  { before, after, changedFiles }: FileChanges,
  offset: number,
  limit: number,
) {
  return {
    total: changedFiles.length,
    items: changedFiles.slice(offset, offset + limit).map((file) => ({
      file: relative(root, file),
      change: !before.has(file)
        ? "currentOnly"
        : !after.has(file)
          ? "previousOnly"
          : "changed",
      previousHash: before.get(file) ?? null,
      currentHash: after.get(file) ?? null,
    })),
    meaning:
      "A file captured by only one run can reflect different check coverage. Use read_source with the file and a runId whose hash is present.",
  };
}

function workEstimates(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  offset: number,
  limit: number,
) {
  const unmatched = new Map<string, AnalysisResult>();
  for (const result of previous.report.results)
    if (result.analysisKind === "cost")
      unmatched.set(result.propertyId, result);

  const items = [];
  let total = 0;
  let currentOnly = 0;
  for (const result of current.report.results) {
    if (result.analysisKind !== "cost") continue;
    const prior = unmatched.get(result.propertyId);
    if (!prior) {
      currentOnly++;
      continue;
    }
    unmatched.delete(result.propertyId);
    if (total >= offset && items.length < limit)
      items.push({
        propertyId: agentSource(root, result.propertyId),
        ...compareCost(result, prior),
      });
    total++;
  }
  return {
    total,
    currentOnly,
    previousOnly: unmatched.size,
    items,
    meaning:
      "Only estimates present in both runs are paired. A difference is the current upper bound minus the previous one. Missing estimates do not mean zero work.",
  };
}

/** Each finding belongs to its own snapshot. */
function findingChanges(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  offset: number,
  limit: number,
) {
  const { added, notReported } = compareFindings(
    current.report,
    previous.report,
  );
  const total = added.length + notReported.length;
  const end = offset + limit;
  function page(
    run: AgentRun,
    changes: typeof added,
    change: "added" | "notReported",
    start: number,
  ) {
    const selected = changes.slice(
      Math.max(0, offset - start),
      Math.max(0, end - start),
    );
    if (!selected.length) return [];
    const explain = findingPresenter(run.report);
    return selected.map((d) => ({
      change,
      runId: run.id,
      finding: interfaceOutput(root, { ...explain(d) }),
    }));
  }
  return {
    added: added.length,
    notReported: notReported.length,
    total,
    items: [
      ...page(current, added, "added", 0),
      ...page(previous, notReported, "notReported", added.length),
    ],
    meaning:
      "Compares the two captured reports. A finding can disappear when checks, scope or coverage change. Its absence alone does not prove a fix.",
  };
}
