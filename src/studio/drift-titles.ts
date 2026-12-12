// SPDX-License-Identifier: MIT
// The titles of the records drift rows name, so Studio shows records by
// name rather than by `plan:` ID wherever it lists drift.
import { nativePlanTitles } from "../architecture/plan-snapshot.js";

/** Titles by record (`plan:R1`) for the records the rows name. */
export async function driftTitles(
  root: string,
  rows: readonly { from: string; to: string }[],
  /** The caller loaded the design folder for this answer (CodeLinkOptions). */
  designLoaded = false,
): Promise<Record<string, string>> {
  const named = new Set(rows.flatMap((row) => [row.from, row.to]));
  if (!named.size) return {};
  const ids = new Set<string>();
  for (const id of named) if (id.startsWith("plan:")) ids.add(id.slice(5));
  return nativePlanTitles({ root, noSync: true, designLoaded }, ids);
}
