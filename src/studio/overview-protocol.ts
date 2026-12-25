// SPDX-License-Identifier: MIT
/** What Studio's Home reads beside the plan's list (service-overview.ts), as
 * the browser reads it (`GET /api/overview`). Plain types only, so the browser
 * imports none of the server's modules. */

import type { RecentSave } from "../shared/recent-saves.js";

export interface StudioOverview {
  /** Whether the project has a stored design (an architecture revision). */
  available: boolean;
  revision: string | null;
  /** Whether it holds a planning record, and a design review. */
  records: boolean;
  /** The version that is open though nothing was ever saved in the plan. */
  emptyVersion: { id: string; title: string } | null;
  reviews: boolean;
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
