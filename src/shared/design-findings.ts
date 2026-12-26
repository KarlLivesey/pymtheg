// SPDX-License-Identifier: MIT
// What a check found, counted one way wherever it is told of: each finding
// once, however many kinds of check met it, and each question without an
// answer by what it asks.
import type { Report } from "../reporting/report.js";

type Checked = Pick<Report, "diagnostics" | "results">;

/** The findings by the file they are in, each by its code, place and words. */
export function findingsByFile(
  { diagnostics }: Checked,
  relative: (file: string) => string,
): Map<string, Set<string>> {
  const by = new Map<string, Set<string>>();
  for (const { code, span, message } of diagnostics) {
    const file = relative(span.file);
    let ids = by.get(file);
    if (!ids) by.set(file, (ids = new Set()));
    ids.add(JSON.stringify([code, span.start, span.end, message]));
  }
  return by;
}

/** What was asked of `file` itself, by whether there is an answer. A check
 * asks the same of the files beside it: that is theirs. */
export function questionsOf(
  { results }: Checked,
  file: string,
  relative: (file: string) => string,
): { open: Set<string>; settled: Set<string> } {
  const open = new Set<string>(),
    settled = new Set<string>();
  for (const { propertyId, completion } of results) {
    const at = propertyId.indexOf("#");
    if (at >= 0 && relative(propertyId.slice(0, at)) !== file) continue;
    const id = at >= 0 ? propertyId.slice(at) : propertyId;
    (completion === "complete" ? settled : open).add(id);
  }
  // Asked twice, one answer is an answer.
  for (const id of settled) open.delete(id);
  return { open, settled };
}
