// SPDX-License-Identifier: MIT
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AnalysisResult } from "../reporting/report.js";
import { tracePage, traceSummary } from "../reporting/trace.js";
import { hash, json } from "../shared/identity.js";
import { agentSource, replayOutput } from "./identities.js";
import { agentLimits } from "./limits.js";
import { replayExamples, selectProperties } from "./run-evidence.js";
import { presentStep } from "./run-trace.js";
import { annotations, output, textRange } from "./server-shared.js";
import { textPage } from "./text-pages.js";
import { get, type AgentRun, type AgentWorkspace } from "./workspace.js";

type Selection =
  | { step: number; index?: never }
  | { index: number; step?: never };

function encode(
  root: string,
  run: AgentRun,
  property: AnalysisResult,
  selection: Selection,
) {
  if (selection.step !== undefined) {
    if (!traceSummary(property))
      throw Error("Choose a unique property with a trace from property_index.");
    const recorded = tracePage(property, selection.step, 1).steps[0];
    if (!recorded) throw Error("Step is outside the recorded trace.");
    return json(presentStep(root, run)(recorded));
  }
  const example = replayExamples(property)[selection.index];
  if (example === undefined)
    throw Error("Index is outside the recorded replay examples.");
  return json(replayOutput(root, example));
}

// Copy a bounded window so a sliced string cannot retain the whole item.
// Buffer.write stops at a UTF-8 character boundary, as does the preceding page.
function nextWindow(text: string, start: number) {
  const bytes = Buffer.allocUnsafe(
    Math.min(agentLimits.detailCacheBytes, (text.length - start) * 3),
  );
  const written = bytes.write(text.slice(start));
  return bytes.toString("utf8", 0, written);
}

// Keep at most one unfinished item per run. Staleness is read on every page.
const partial = new WeakMap<
  AgentRun,
  {
    root: string;
    property: AnalysisResult;
    selection: Selection;
    text: string;
    start: number;
    totalCharacters: number;
    totalBytes: number;
    contentHash: string;
  }
>();

function detailPage(
  root: string,
  run: AgentRun,
  propertyId: string,
  selection: Selection,
  offset: number,
  limit: number,
) {
  const matches = selectProperties(root, run.report.results, propertyId);
  const property = matches[0];
  if (!property || matches.length !== 1)
    throw Error("Choose a unique property from property_index.");
  let item = partial.get(run);
  if (
    item?.root !== root ||
    item.property !== property ||
    item.selection.step !== selection.step ||
    item.selection.index !== selection.index ||
    offset < item.start ||
    item.start + item.text.length <
      Math.min(offset + limit, item.totalCharacters)
  ) {
    const text = encode(root, run, property, selection);
    item = {
      root,
      property,
      selection,
      text,
      start: 0,
      totalCharacters: text.length,
      totalBytes: Buffer.byteLength(text),
      contentHash: hash(text),
    };
  }
  const page = textPage(item.text, offset - item.start, limit);
  const end = offset + page.text.length;
  const nextOffset = end < item.totalCharacters ? end : null;
  if (nextOffset === null) partial.delete(run);
  else if (item.start === 0 && item.totalBytes > agentLimits.detailCacheBytes)
    partial.set(run, {
      ...item,
      start: nextOffset,
      text: nextWindow(item.text, nextOffset),
    });
  else partial.set(run, item);
  return {
    runId: run.id,
    snapshotId: run.report.snapshot.id,
    stale: run.report.session.staleFiles.length > 0,
    propertyId: agentSource(root, property.propertyId),
    witnessValidation: property.witnessValidation,
    ...selection,
    text: page.text,
    offset,
    nextOffset,
    offsetUnit: page.offsetUnit,
    totalCharacters: item.totalCharacters,
    totalBytes: item.totalBytes,
    contentHash: item.contentHash,
  };
}

const request = z.object({
  runId: z.string().min(1),
  propertyId: z.string().min(1),
  ...textRange,
});

export function registerDetailTools(
  server: McpServer,
  workspace: AgentWorkspace,
) {
  server.registerTool(
    "read_trace_step",
    {
      description:
        "Read one recorded counterexample step as paged JSON text, including steps too large for read_run. Choose a propertyId from property_index and a zero-based step. Concatenate text using nextOffset until null. contentHash is the SHA-256 of the complete UTF-8 text.",
      inputSchema: request
        .extend({ step: z.number().int().nonnegative() })
        .strict(),
      annotations,
    },
    async (a, ctx) => {
      const run = await get(workspace, a.runId, ctx.mcpReq.signal);
      return output(
        detailPage(
          workspace.root,
          run,
          a.propertyId,
          { step: a.step },
          a.offset,
          a.limit,
        ),
      );
    },
  );
  server.registerTool(
    "read_replay_example",
    {
      description:
        "Read one source-replayed example as paged JSON text, including examples too large for read_run. Choose a propertyId with replayExampleCount in property_index and a zero-based index within that property. Concatenate text using nextOffset until null. contentHash is the SHA-256 of the complete UTF-8 text.",
      inputSchema: request
        .extend({ index: z.number().int().nonnegative() })
        .strict(),
      annotations,
    },
    async (a, ctx) => {
      const run = await get(workspace, a.runId, ctx.mcpReq.signal);
      return output(
        detailPage(
          workspace.root,
          run,
          a.propertyId,
          { index: a.index },
          a.offset,
          a.limit,
        ),
      );
    },
  );
}
