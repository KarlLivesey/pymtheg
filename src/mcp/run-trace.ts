// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../reporting/report.js";
import {
  snapshotPosition,
  snapshotSources,
} from "../reporting/snapshot-source.js";
import { traceEnding, tracePage } from "../reporting/trace.js";
import { json } from "../shared/identity.js";
import { agentSource } from "./identities.js";
import { agentLimits } from "./limits.js";
import { responseBytes } from "./server-shared.js";
import type { AgentRun, summary as runSummary } from "./workspace.js";

/** Keep whole steps and resume at the first one that did not fit. */
export function traceResult(
  root: string,
  run: AgentRun,
  summary: ReturnType<typeof runSummary>,
  property: AnalysisResult,
  offset: number,
  limit: number,
) {
  const { total, steps: requested } = tracePage(property, offset, limit);
  const sourceAt = snapshotSources(run.report.snapshot.files);
  const header = {
    summary,
    propertyId: agentSource(root, property.propertyId),
    witnessValidation: property.witnessValidation,
    ...traceEnding(property.witnessOrDerivation, total),
    total,
    offset,
  };
  const steps = [];
  let remaining = agentLimits.responseBytes;
  for (const step of requested) {
    const item = {
      ...step,
      span: step.span
        ? {
            ...step.span,
            ...snapshotPosition(sourceAt, step.span),
            file: agentSource(root, step.span.file),
          }
        : null,
    };
    if (!steps.length) {
      const nextOffset = offset + 1 < total ? offset + 1 : null;
      remaining -= responseBytes({ ...header, steps: [item], nextOffset });
      if (remaining < 0)
        throw Error(
          `Trace step ${offset} and the run summary exceed the 256 KiB response limit.`,
        );
    } else {
      // A one-step wrapper covers indentation, separators and a longer nextOffset.
      remaining -= Buffer.byteLength(json({ steps: [item] }));
      if (remaining < 0) break;
    }
    steps.push(item);
  }
  const end = offset + steps.length;
  return { ...header, steps, nextOffset: end < total ? end : null };
}
