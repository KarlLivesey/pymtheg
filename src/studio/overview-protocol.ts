// SPDX-License-Identifier: MIT
/** Studio's Overview answer (`GET /api/overview`, service-overview.ts), as
 * the browser reads it. Plain types only, so the browser imports none of the
 * server's modules. */

export type OverviewLinkState =
  | "ok"
  | "changed"
  | "moved"
  | "ambiguous"
  | "missing"
  | "unverifiable";

export interface OverviewProgress {
  total: number;
  planned: number;
  built: number;
  accepted: number;
  unverified: number;
  dropped: number;
  carried: number;
  disabled: number;
}

export interface StudioOverview {
  /** Whether the project has a stored design (an architecture revision). */
  available: boolean;
  revision: string | null;
  design: {
    /** Design documents (not counting the plan's own pages). */
    documents: number;
    /** Planning records of each kind and status. */
    records: { kind: string; status: string; count: number }[];
    /** Imported document sections. */
    headings: number;
  } | null;
  /** The open version (else the latest), with the first items to build
   * when it is open. */
  version: {
    id: string;
    title: string;
    status: "open" | "finished";
    progress: OverviewProgress;
    /** The first items to build, as Plan versions orders them: what is
     * ready first, what waits after (`ready` false). */
    toBuild: { item: string; title: string; state: string; ready: boolean }[];
    toBuildTotal: number;
    missingCodeTotal: number;
  } | null;
  versionsTotal: number;
  code: {
    links: Record<OverviewLinkState, number>;
    codeItems: { total: number; linked: number };
    worst: {
      item: string;
      title: string;
      state: OverviewLinkState;
      identity: string;
      path: string;
    }[];
    /** Whether the code has been indexed (links can be checked). */
    indexed: boolean;
  } | null;
  history: {
    total: number;
    items: { id: string; label: string; created: string; source: string }[];
  } | null;
  /** Parts that could not be read, by part, with why. */
  errors: Record<string, string>;
}

/** The Overview's issues and review checks (`GET /api/overview/checks`). */
export interface StudioOverviewChecks {
  issues: {
    total: number;
    byKind: Record<string, number>;
    first: { id: string; kind: string; message: string }[];
  } | null;
  /** Review gates, and the ones not yet accepted in full. */
  checks: {
    total: number;
    open: number;
    first: {
      id: string;
      title: string;
      accepted: number;
      targets: number;
      next: string;
    }[];
  } | null;
  errors: Record<string, string>;
}
