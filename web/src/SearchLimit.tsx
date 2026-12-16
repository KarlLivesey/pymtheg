// SPDX-License-Identifier: MIT
import type {
  SearchHit,
  SearchScope,
} from "../../src/studio/code-graph-detail";

export function SearchLimit({
  hits,
  scope,
}: {
  hits: SearchHit[];
  scope: SearchScope;
}) {
  if (scope === "names" || scope === "all" || scope === "declarations") {
    const names = hits.filter(
      (hit) => hit.node.type === "symbol" && hit.noteExcerpt === undefined,
    );
    if (!names.at(-1)?.moreMatches) return null;
    return (
      <p role="status" className="muted">
        Showing the first {names.length} name matches. Type more of the name or
        use a graph selector.
      </p>
    );
  }
  if (scope === "files" || !hits.at(-1)?.moreMatches) return null;
  return (
    <p role="status" className="muted">
      Showing the first {hits.length} matches.{" "}
      {hits[0]?.problem
        ? "Filter by file path to narrow the list."
        : "Narrow the selector with a qualified name or path:line:column."}
    </p>
  );
}
