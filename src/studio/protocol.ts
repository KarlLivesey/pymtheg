// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
import type { Span } from "../shared/identity.js";

/** Groups, records or declarations on one page of the design graph. */
export const designPageSize = 60;

export interface StudioFile {
  path: string;
  text: string;
  hash: string;
  exists?: boolean;
  loaded?: boolean;
}
export interface SymbolView {
  id: string;
  name: string;
  kind: string;
  span: Span;
  signature: string;
  headerEnd?: number;
  visibleFrom?: string[];
  callable?: import("./shapes.js").CallableShape;
  machineDomains?: Record<string, string>;
  references?: Span[];
  states?: string[];
  terminal?: string[];
  initial?: string;
  transitions?: { from: string; to: string }[];
}
export interface RunRequest {
  cover?: string;
  deadlockFree?: boolean;
  scope?: Record<string, unknown>;
  timeoutMs?: number;
  clientId: string;
  revision: number;
  file: string;
  buffers: Record<string, string>;
  kind: "check" | "simulate" | "verify";
  entry: string;
  seed: string;
  maxSteps: number;
  maxSamples: number;
}
export interface StudioRun {
  sequence: number;
  id: string;
  request: RunRequest;
  status: "running" | "completed" | "cancelled" | "superseded" | "failed";
  phase: string;
  report: Report | null;
  symbols: SymbolView[];
  error: string | null;
  persistenceError?: string;
  /** Local file name for a report opened in this browser session. */
  importName?: string;
}

export const runBuffersHeader = "x-studio-run-buffers";

// History and the editor use the checked snapshot. An empty request map
// in these copies does not imply the original check had no unsaved edits.
export function withoutRunBuffers(run: StudioRun): StudioRun {
  return { ...run, request: { ...run.request, buffers: {} } };
}

export interface ProjectView {
  workspace?: import("../shared/workspace.js").WorkspaceIdentity | null;
  /** D22: the trust that applies on this machine, for an initialised project. */
  trust?: import("../shared/config.js").TrustState;
  inventoryWarnings?: string[];
  outputTargets?: { id: string; label: string; builtin: boolean }[];
  agentConnection: {
    command: string;
    args: string[];
  };
  root: string;
  architectureAvailable?: boolean;
  files: StudioFile[];
  runs: StudioRun[];
  defaultFile: string | null;
  config: import("../shared/config.js").ProjectConfig;
  configHash: string | null;
  recovery: import("./recovery.js").RecoveryView;
}
export type StudioEvent =
  | { kind: "run"; run: StudioRun }
  | { kind: "saved"; file: StudioFile }
  | { kind: "recovery"; revision: number; owner: string | null }
  /** The planning store changed; `revision` is its head revision. From
   * the design folder's watch, what its load found (`designFiles`): a
   * refusal, or the first load that succeeds after one. */
  | {
      kind: "planning";
      revision: string | null;
      designFiles?: "loaded" | "refused";
    }
  /** The code index changed (auto-sync or any index); its store revision. */
  | { kind: "code"; revision: number; unfinished: boolean };
