// SPDX-License-Identifier: MIT
import type { AnalysisResult } from "../reporting/report.js";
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
import { hash, json } from "../shared/identity.js";
import { agentSource } from "./identities.js";
import { agentLimits } from "./limits.js";
import { selectProperties } from "./run-evidence.js";
import { responseBytes } from "./server-shared.js";
import { textPage } from "./text-pages.js";
import type { AgentRun, summary as runSummary } from "./workspace.js";

function presentStep(root: string, run: AgentRun) {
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

function encodeStep(
  root: string,
  run: AgentRun,
  property: AnalysisResult,
  step: number,
) {
  const recorded = tracePage(property, step, 1).steps[0];
  if (!recorded) throw Error("Step is outside the recorded trace.");
  const text = json(presentStep(root, run)(recorded));
  return {
    root,
    property,
    step,
    text,
    totalBytes: Buffer.byteLength(text),
    contentHash: hash(text),
  };
}

// The recorded step is immutable. Staleness is read afresh on every request.
const partialSteps = new WeakMap<AgentRun, ReturnType<typeof encodeStep>>();

/** Page the JSON of one recorded step, even if it exceeds the response limit. */
export function traceStepDetail(
  root: string,
  run: AgentRun,
  propertyId: string,
  step: number,
  offset: number,
  limit: number,
) {
  const matches = selectProperties(root, run.report.results, propertyId);
  const property = matches[0];
  if (matches.length !== 1 || !property || !traceSummary(property))
    throw Error("Choose a unique property with a trace from property_index.");
  const cached = partialSteps.get(run);
  const encoded =
    cached?.root === root &&
    cached.property === property &&
    cached.step === step
      ? cached
      : encodeStep(root, run, property, step);
  const page = textPage(encoded.text, offset, limit);
  if (
    page.nextOffset !== null &&
    encoded.totalBytes <= agentLimits.traceStepCacheBytes
  )
    partialSteps.set(run, encoded);
  else partialSteps.delete(run);
  return {
    runId: run.id,
    snapshotId: run.report.snapshot.id,
    stale: run.report.session.staleFiles.length > 0,
    propertyId: agentSource(root, property.propertyId),
    witnessValidation: property.witnessValidation,
    step,
    ...page,
    totalCharacters: encoded.text.length,
    totalBytes: encoded.totalBytes,
    contentHash: encoded.contentHash,
  };
}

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
  const present = presentStep(root, run);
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
    const item = present(step);
    if (!steps.length) {
      const nextOffset = offset + 1 < total ? offset + 1 : null;
      remaining -= responseBytes({ ...header, steps: [item], nextOffset });
      if (remaining < 0)
        throw Error(
          `Trace step ${offset} and the run summary exceed the 256 KiB response limit. Use read_trace_step with the runId, propertyId and step ${offset}.`,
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
