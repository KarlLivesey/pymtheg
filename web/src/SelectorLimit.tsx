// SPDX-License-Identifier: MIT
import type { SearchHit } from "../../src/studio/code-graph-detail";

export function SelectorLimit({ hits }: { hits: SearchHit[] }) {
  if (!hits.at(-1)?.moreMatches) return null;
  return (
    <p role="status" className="muted">
      Showing the first {hits.length} matches.{" "}
      {hits[0]?.problem
        ? "Filter by file path to narrow the list."
        : "Narrow the selector with a qualified name or path:line:column."}
    </p>
  );
}
