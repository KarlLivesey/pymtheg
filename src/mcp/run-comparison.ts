// SPDX-License-Identifier: MIT
import { relative } from "node:path";
import { compareReports } from "../reporting/compare.js";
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

/** Match Studio's report comparison. Each finding belongs to its own snapshot. */
export function compareRunFindings(
  root: string,
  current: AgentRun,
  previous: AgentRun,
  offset: number,
  limit: number,
) {
  const { added, notReported, changedFiles, ...flags } = compareReports(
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
  const now = facts(root, current);
  const before = facts(root, previous);
  return {
    current: now,
    previous: before,
    ...flags,
    requestChanged:
      flags.requestChanged ||
      now.file !== before.file ||
      now.entry !== before.entry ||
      now.checkScope !== before.checkScope,
    changedFiles: changedFiles.length,
    added: added.length,
    notReported: notReported.length,
    total,
    offset,
    items: [
      ...page(current, added, "added", 0),
      ...page(previous, notReported, "notReported", added.length),
    ],
    nextOffset: end < total ? end : null,
    meaning:
      "Compares the two captured reports. A finding can disappear when checks, scope or coverage change. Its absence alone does not prove a fix.",
  };
}
