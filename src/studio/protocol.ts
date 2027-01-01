// SPDX-License-Identifier: MIT
import type { Report } from "../reporting/report.js";
import type { Span } from "../shared/identity.js";

export interface StudioFile {
  path: string;
  text: string;
  hash: string;
  /** False: it is not there. Its text is the last one known. */
  exists?: boolean;
  /** False: it is there, and its text is not told. */
  loaded?: boolean;
  /** When the server saw it so: before it looked, or once it had written it.
   * Answers and events come in any order; this is the order of what they
   * tell, and it holds for the life of one server. */
  seen: number;
  /** Which writing of the file it is: the same as long as nobody writes it. */
  stamp?: string;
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
  /** The files its file reaches through its imports, and those that each file
   * something was found in reaches. */
  reaches?: Record<string, string[]>;
  /** Where it found nothing for an import. */
  absent?: string[];
  error: string | null;
  persistenceError?: string;
  /** Local file name for a report opened in this browser session. */
  importName?: string;
  /** So many things in its report this version does not know: a later one
   * wrote them, and they are not shown. */
  passedOver?: number;
}

export const runBuffersHeader = "x-studio-run-buffers";

// History and the editor use the checked snapshot. An empty request map
// in these copies does not imply the original check had no unsaved edits.
export function withoutRunBuffers(run: StudioRun): StudioRun {
  return { ...run, request: { ...run.request, buffers: {} } };
}

/** A design something is to be told of, by the last check of each kind. */
export interface DesignKnown {
  file: string;
  /** What the checks found in the file as it is, each finding once. */
  findings: number;
  /** How many of them are faults, the others being worth a look; null where a
   * check kept by an earlier version does not say it. */
  faults: number | null;
  /** The other files whose check found them, where it has none of its own. */
  by?: string[];
  /** What running a flow or machine of it found in other files. */
  elsewhere: {
    check: "simulate" | "verify";
    entry: string;
    findings: number;
    /** As `faults` above: without one it did not fail. */
    faults: number | null;
    files: string[];
  }[];
  /** Their questions that are still without an answer. */
  unsettled: number;
  /** The kinds of check whose result is of an earlier text. */
  changed: ("check" | "simulate" | "verify")[];
  /** The run that says so, where it is still kept whole. */
  run: string | null;
}
export interface DesignsKnown {
  designs: DesignKnown[];
  /** Those of the others that were checked as they are now: nothing was found.
   * Of a design in neither, no check says anything. */
  clean: string[];
  /** The files each kept run read that are another now. */
  changed: Record<string, string[]>;
  /** How those are that the plan's connections rest on: another once one of
   * them is. */
  linked: string;
}

export interface ProjectView {
  workspace?: import("../shared/workspace.js").WorkspaceIdentity | null;
  /** D22: the trust that applies on this machine, for an initialised project. */
  trust?: import("../shared/config.js").TrustState;
  /** Who gave the answer that applies, where that was kept. */
  trustAnswered?: import("../shared/config.js").TrustAnswered;
  inventoryWarnings?: string[];
  outputTargets?: { id: string; label: string; builtin: boolean }[];
  root: string;
  /** Read again by itself (`/api/left-out`): the rules can change. */
  leftOut?: import("../shared/left-out.js").LeftOut;
  architectureAvailable?: boolean;
  files: StudioFile[];
  /** When it began to list them: what the list lacks was not there then. */
  filesSeen: number;
  runs: StudioRun[];
  /** What the last checks found (design-known.ts). */
  known: DesignsKnown;
  defaultFile: string | null;
  config: import("../shared/config.js").ProjectConfig;
  configHash: string | null;
  recovery: import("./recovery.js").RecoveryView;
}
export type StudioEvent =
  | { kind: "run"; run: StudioRun }
  | { kind: "saved"; file: StudioFile }
  /** A check ended, or a file one read was changed by whomever. */
  | { kind: "designs"; known: DesignsKnown }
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
