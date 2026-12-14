// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../reporting/report.js";
import { behaviourForFinding } from "../reporting/finding-traces.js";
import {
  snapshotPosition,
  snapshotSources,
} from "../reporting/snapshot-source.js";
import {
  traceEnding,
  tracePage,
  traceSummary,
  type TraceStep,
} from "../reporting/trace.js";
import { json, type Finding } from "../shared/identity.js";
import { agentSource } from "./identities.js";
import { agentLimits } from "./limits.js";
import { responseBytes } from "./server-shared.js";
import type { AgentRun, summary as runSummary } from "./workspace.js";

/** Link only findings with a unique result and an unambiguous public ID. */
export function findingTraceLinks(root: string, results: AnalysisResult[]) {
  const ids = new Map<string, number>();
  for (const result of results)
    if (traceSummary(result)) ids.set(agentSource(root, result.propertyId), 0);
  if (!ids.size) return undefined;
  const match = behaviourForFinding(results);
  // The property selector accepts both project-relative and recorded IDs.
  function count(id: string) {
    const n = ids.get(id);
    if (n !== undefined) ids.set(id, n + 1);
  }
  for (const result of results) {
    const id = agentSource(root, result.propertyId);
    count(id);
    if (id !== result.propertyId) count(result.propertyId);
  }
  return (finding: Finding) => {
    const result = match(finding);
    if (!result) return undefined;
    const trace = traceSummary(result);
    const propertyId = agentSource(root, result.propertyId);
    return trace && ids.get(propertyId) === 1
      ? { propertyId, ...trace }
      : undefined;
  };
}

export function presentStep(root: string, run: AgentRun) {
  const sourceAt = snapshotSources(run.report.snapshot.files);
  return (step: TraceStep) => ({
    ...step,
    span: step.span
      ? {
          ...step.span,
          ...snapshotPosition(sourceAt, step.span),
          file: agentSource(root, step.span.file),
        }
      : null,
  });
}

/** Keep whole steps and resume at the first one that did not fit. */
export function traceResult(
  root: string,
  run: AgentRun,
  summary: ReturnType<typeof runSummary>,
  property: AnalysisResult,
  offset: number,
  limit: number,
  stateName?: string,
) {
  // Look ahead one match so a sparse page can resume at the next change.
  const filtered = stateName !== undefined;
  const { total, steps: requested } = filtered
    ? tracePage(property, offset, limit + 1, { immutable: true, stateName })
    : tracePage(property, offset, limit, { immutable: true });
  const present = presentStep(root, run);
  const header = {
    summary,
    ...(filtered ? { stateName } : {}),
    propertyId: agentSource(root, property.propertyId),
    witnessValidation: property.witnessValidation,
    ...traceEnding(property.witnessOrDerivation, total),
    total,
    offset,
  };
  function resume(count: number) {
    if (filtered) return requested[count]?.index ?? null;
    return offset + count < total ? offset + count : null;
  }
  const steps = [];
  let remaining = agentLimits.responseBytes;
  for (const step of requested) {
    if (steps.length === limit) break;
    const full = present(step);
    const item = filtered
      ? {
          index: full.index,
          operation: full.operation,
          span: full.span,
          ...full.changes[0],
        }
      : full;
    if (!steps.length) {
      const nextOffset = resume(1);
      remaining -= responseBytes({ ...header, steps: [item], nextOffset });
      if (remaining < 0)
        throw Error(
          `Trace step ${step.index} and the run summary exceed the 256 KiB response limit. Use read_trace_step with the runId, propertyId and step ${step.index}.`,
        );
    } else {
      // A one-step wrapper covers indentation, separators and a longer nextOffset.
      remaining -= Buffer.byteLength(json({ steps: [item] }));
      if (remaining < 0) break;
    }
    steps.push(item);
  }
  return { ...header, steps, nextOffset: resume(steps.length) };
}
