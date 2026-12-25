// SPDX-License-Identifier: MIT
/** Studio's Overview answers (service-overview.ts), as the browser reads
 * them. Plain types only, so the browser imports none of the server's
 * modules. Three parts, asked for together, each shown as it arrives:
 * `GET /api/overview` (records and code, from the rows, and recent changes),
 * `GET /api/overview/progress` (the plan version and the documents) and
 * `GET /api/overview/checks` (issues and review gates). */

import type { RecentSave } from "../shared/recent-saves.js";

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
  /** Planning records of each kind (a count per kind, from the rows). */
  kinds: { kind: string; count: number }[];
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
  /** Where the first components sit (records of kind component). */
  components: {
    total: number;
    items: {
      item: string;
      title: string;
      dependsOn: string[];
      usedBy: number;
      parts: number;
    }[];
  };
  history: {
    total: number;
    /** The latest saves: who made each, when, and what it changed. */
    items: RecentSave[];
    /** When someone was last here before now; null when that is not known. */
    since: string | null;
  } | null;
  /** Parts that could not be read, by part, with why. */
  errors: Record<string, string>;
}

/** The plan version and the design documents (`GET /api/overview/progress`). */
export interface StudioOverviewProgress {
  /** Design documents (not counting the plan's own pages), and imported
   * document sections. */
  design: { documents: number; headings: number } | null;
  /** Planning records of each kind and status, as Records shows each
   * status (a code item's from its code and parts). */
  records: { kind: string; status: string; count: number }[] | null;
  /** The open version (else the latest), with the first items to build. */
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
