// SPDX-License-Identifier: MIT
// What a check found, counted one way wherever it is told of: each finding
// once, however many kinds of check met it, and each question without an
// answer by what it asks.
import type { Report } from "../reporting/report.js";
import { isBroken, isUnproven } from "../reporting/standing.js";

type Checked = Pick<Report, "diagnostics" | "results">;

/** The findings by the file they are in, each by its code, place and words,
 * and whether it is a fault. A property that was shown to be broken is one too
 * where no error tells of it. */
export function findingsByFile(
  { diagnostics, results }: Checked,
  relative: (file: string) => string,
): Map<string, Map<string, boolean>> {
  const by = new Map<string, Map<string, boolean>>();
  const add = (path: string, id: string, isFault: boolean) => {
    const file = relative(path);
    let found = by.get(file);
    if (!found) by.set(file, (found = new Map<string, boolean>()));
    found.set(id, isFault || (found.get(id) ?? false));
  };
  for (const { code, span, message, severity } of diagnostics)
    add(
      span.file,
      JSON.stringify([code, span.start, span.end, message]),
      severity === "error",
    );
  for (const result of results) {
    const { propertyId, diagnostics: told } = result;
    const at = propertyId.indexOf("#");
    if (
      at >= 0 &&
      isBroken(result) &&
      !told?.some(({ severity }) => severity === "error")
    )
      add(propertyId.slice(0, at), propertyId.slice(at), true);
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
  for (const result of results) {
    const { propertyId } = result;
    const at = propertyId.indexOf("#");
    if (at >= 0 && relative(propertyId.slice(0, at)) !== file) continue;
    const id = at >= 0 ? propertyId.slice(at) : propertyId;
    (isUnproven(result) ? open : settled).add(id);
  }
  // Asked twice, one answer is an answer.
  for (const id of settled) open.delete(id);
  return { open, settled };
}
