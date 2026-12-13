// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TrialResult } from "../behaviour/trial-schema.js";
import { hash } from "../shared/identity.js";
import { agentLimits } from "./limits.js";
import { annotations, output, textRange } from "./server-shared.js";
import { textPage } from "./text-pages.js";
import type { AgentWorkspace } from "./workspace.js";

export interface RetainedTrial {
  runId: string;
  snapshotId: string;
  contentHash: string;
  totalBytes: number;
  text: string;
}

/** Retain only the serialized reply. Reading it never needs the model or another execution. */
export function retainTrial(
  workspace: AgentWorkspace,
  runId: string,
  trial: TrialResult,
  text: string,
) {
  if (workspace.shutdown.signal.aborted) throw Error("Session closed.");
  const totalBytes = Buffer.byteLength(text);
  if (totalBytes > agentLimits.trialResultBytes)
    throw Error(
      "Trial reply exceeds the 32 MiB retention limit. Try a smaller example.",
    );

  const results = workspace.trialResults;
  let bytes = totalBytes;
  for (const item of results.values()) bytes += item.totalBytes;
  for (const [id, item] of results) {
    if (
      results.size < agentLimits.retainedTrialResults &&
      bytes <= agentLimits.trialResultBytes
    )
      break;
    bytes -= item.totalBytes;
    results.delete(id);
  }

  const trialId = randomUUID();
  const info = {
    runId,
    snapshotId: trial.snapshotId,
    totalBytes,
    contentHash: hash(text),
  };
  results.set(trialId, { ...info, text });
  return output({
    ...info,
    trialId,
    requiresPaging: true,
    totalCharacters: text.length,
    completion: trial.completion,
    steps: trial.steps,
    next: "Read the complete try_inputs reply with read_trial_result using this trialId. Concatenate text until nextOffset is null.",
  });
}

export function registerTrialResults(
  server: McpServer,
  workspace: AgentWorkspace,
) {
  server.registerTool(
    "read_trial_result",
    {
      description:
        "Read a large try_inputs reply as JSON text without rerunning it. Use the trialId on this connection and follow nextOffset until null. The SHA-256 contentHash covers the full UTF-8 text.",
      annotations,
      inputSchema: z
        .object({ trialId: z.string().uuid(), ...textRange })
        .strict(),
    },
    ({ trialId, offset, limit }) => {
      const item = workspace.trialResults.get(trialId);
      if (!item)
        throw Error(
          "Unknown or expired trialId. Call try_inputs again on this connection.",
        );
      const { text, ...info } = item;
      return output({
        trialId,
        ...info,
        totalCharacters: text.length,
        ...textPage(text, offset, limit),
      });
    },
  );
}
