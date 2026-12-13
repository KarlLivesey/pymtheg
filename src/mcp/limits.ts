// SPDX-License-Identifier: MIT
import { textPageCharacters } from "../shared/text-pages.js";
/** Session transport/retention bounds; they are not semantic source-domain bounds. */
export const agentLimits = {
  responseBytes: 262144,
  /** Retain at most one unfinished trace step or replay example per live run. */
  detailCacheBytes: 1024 * 1024,
  linkJobs: 3,
  linkInlineWaitMs: 5000,
  linkResultBytes: 8 * 1024 * 1024,
  linkResponseBytes: 65536,
  graphJobs: 3,
  graphInlineWaitMs: 5000,
  /** The longest graph_result or link_result waits (wait=true) before it
   * answers with the running job's progress: under the common 60 s client
   * request timeout. A response shape only; the job runs on. */
  resultWaitMs: 45_000,
  /** The longest a read waits for auto-sync to sync changes it has noticed;
   * a read after that reports the files still stale. A backstop only. */
  autoSyncWaitMs: 60_000,
  graphResultBytes: 8 * 1024 * 1024,
  graphResponseBytes: 65536,
  retainedInventories: 3,
  inventoryBytes: 32 * 1024 * 1024,
  retainedEmissions: 8,
  emissionBytes: 32 * 1024 * 1024,
  retainedTrialResults: 8,
  trialResultBytes: 32 * 1024 * 1024,
  textPageCharacters,
} as const;
