// SPDX-License-Identifier: MIT
import { listCodeLinks } from "./code-links-list.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { planDrift } from "./plan-drift.js";

/**
 * What a finished version left open between the plan and the code: drift and
 * code links whose code changed, moved or is gone since review. Read after a
 * finish so the answer can say so; it never blocks the finish.
 */
export interface LeftOpen {
  drift: { unplanned: number; missing: number; unconfirmed: number };
  links: { changed: number; moved: number; missing: number };
}

export async function leftOpenAtFinish(
  options: CodeLinkOptions,
): Promise<LeftOpen> {
  const drift = await planDrift({ ...options, limit: 1 });
  const { counts } = await listCodeLinks(options);
  return {
    drift: {
      unplanned: drift.unplannedTotal,
      missing: drift.missingTotal,
      unconfirmed: drift.unconfirmedTotal,
    },
    links: {
      changed: counts.changed,
      moved: counts.moved,
      missing: counts.missing,
    },
  };
}

/** One line naming what was left open, or null when nothing was. */
export function leftOpenText(left: LeftOpen): string | null {
  const count = (n: number, one: string, many: string) =>
    n ? [`${n} ${n === 1 ? one : many}`] : [];
  const parts = [
    ...count(
      left.drift.unplanned,
      "code connection not in the plan",
      "code connections not in the plan",
    ),
    ...count(
      left.drift.missing,
      "planned connection not in the code",
      "planned connections not in the code",
    ),
    ...count(
      left.drift.unconfirmed,
      "planned connection the code cannot confirm",
      "planned connections the code cannot confirm",
    ),
    ...count(
      left.links.changed + left.links.moved,
      "code link changed since review",
      "code links changed since review",
    ),
    ...count(
      left.links.missing,
      "code link whose code is gone",
      "code links whose code is gone",
    ),
  ];
  return parts.length
    ? `Left open: ${parts.join(", ")}. They carry into the next version; review them with plan drift and link check.`
    : null;
}
