// SPDX-License-Identifier: MIT
/** Problem searches also list files when the filter is empty. */
export type ProblemScope = "problems" | "failed" | "partial" | "messages";

export function isProblemScope(scope: string): scope is ProblemScope {
  return (
    scope === "problems" ||
    scope === "failed" ||
    scope === "partial" ||
    scope === "messages"
  );
}
