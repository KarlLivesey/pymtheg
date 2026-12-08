// SPDX-License-Identifier: MIT
// The titles of the records drift rows name, so Studio shows records by
// name rather than by `plan:` ID wherever it lists drift.
import { requirePlanSnapshot } from "../architecture/plan-versions-store.js";

/** Titles by record (`plan:R1`) for the records the rows name. */
export async function driftTitles(
  root: string,
  rows: readonly { from: string; to: string }[],
  /** The caller loaded the design folder for this answer (CodeLinkOptions). */
  designLoaded = false,
): Promise<Record<string, string>> {
  const named = new Set(rows.flatMap((row) => [row.from, row.to]));
  const titles: Record<string, string> = {};
  if (!named.size) return titles;
  const { snapshot } = await requirePlanSnapshot({
    root,
    noSync: true,
    designLoaded,
  });
  for (const record of snapshot.plan.items)
    if (named.has("plan:" + record.id) && record.title)
      titles["plan:" + record.id] = record.title;
  return titles;
}
