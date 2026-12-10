// SPDX-License-Identifier: MIT
/** Drift as MCP answers it: the hints (`plan-drift-hints.ts`), and the
 * offered change as `fix`, one plan_versions plan change ready to send. It
 * is never applied for the agent. */
import type { PlanDrift } from "../architecture/plan-drift.js";
import { driftHints } from "../architecture/plan-drift-hints.js";

export function driftView(drift: PlanDrift, titles: Record<string, string>) {
  const { unplanned, missing, unconfirmed, change, partial } = driftHints(
    drift,
    titles,
  );
  const left =
    drift.unplannedTotal + drift.missingTotal + drift.unconfirmedTotal;
  return {
    unplanned,
    missing,
    unconfirmed,
    ...(change.length
      ? {
          fix: {
            tool: "plan_versions",
            action: "plan",
            items: change,
            covers: partial
              ? "the unplanned and missing items on this page"
              : "every unplanned and missing item",
          },
        }
      : {}),
    next: !left
      ? drift.compared
        ? "No drift: the plan's connections and the code agree."
        : // Nothing was compared: no agreement is claimed.
          "Nothing could be compared yet: no planned connection has code linked at both ends, and the code connects no two linked records. Link the records to their code (requirement_links candidates, then one add of links), then read drift again."
      : change.length
        ? "Review each item's next. To make the plan say what the code does, send fix (the offered change) as one plan_versions plan change; its answer gives the drift left (driftAfter), so drift need not be read again."
        : "Only unconfirmed connections are left: the code cannot confirm them yet.",
  };
}
