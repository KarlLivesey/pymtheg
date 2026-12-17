// SPDX-License-Identifier: MIT
import { isComposing } from "./search-keys";
import type {
  SearchHit,
  SearchScope,
} from "../../src/studio/code-graph-detail";

/** The request URL also identifies which result belongs to the current inputs. */
export function searchUrl(scope: SearchScope, text: string, path?: string) {
  const params = new URLSearchParams({ scope, text });
  if (path) params.set("path", path);
  return "code-graph/search?" + params.toString();
}

export interface PathFilter {
  scope: "names" | "notes";
  path: string;
}

export function isLocalSearch(
  scope: string,
): scope is "this-file" | "this-folder" | "folder-files" {
  return (
    scope === "this-file" || scope === "this-folder" || scope === "folder-files"
  );
}

export function noPathMatches(filter: PathFilter, text: string) {
  return `No ${filter.scope} match “${text}” in paths containing “${filter.path}”.`;
}

export function SearchLimit({
  hits,
  scope,
  onFilter,
}: {
  hits: SearchHit[];
  scope: SearchScope;
  onFilter: ((filter: PathFilter) => void) | undefined;
}) {
  function notice(group: PathFilter["scope"], matches: SearchHit[]) {
    if (!matches.at(-1)?.moreMatches) return null;
    const kind = group === "names" ? "name" : "note";
    return (
      <p role="status" className="muted">
        Showing the first {matches.length} {kind} matches.{" "}
        {onFilter ? (
          <button
            type="button"
            className="text-link"
            onClick={() => onFilter({ scope: group, path: "" })}
          >
            Filter {group} by path
          </button>
        ) : isLocalSearch(scope) ? (
          `Type more of the ${kind}.`
        ) : (
          `Type more of the ${kind} or path.`
        )}
      </p>
    );
  }
  if (scope === "files" || scope === "folder-files") return null;
  if (
    scope === "names" ||
    scope === "notes" ||
    isLocalSearch(scope) ||
    scope === "all" ||
    scope === "declarations"
  ) {
    const names = hits.filter(
      (hit) => hit.node.type === "symbol" && hit.noteExcerpt === undefined,
    );
    const notes = hits.filter((hit) => hit.noteExcerpt !== undefined);
    return (
      <>
        {notice("names", names)}
        {notice("notes", notes)}
      </>
    );
  }
  if (!hits.at(-1)?.moreMatches) return null;
  return (
    <p role="status" className="muted">
      Showing the first {hits.length} matches.{" "}
      {scope === "messages"
        ? "Type more of the message to narrow the list."
        : hits[0]?.problem
          ? "Filter by file path to narrow the list."
          : "Narrow the selector with a qualified name or path:line:column."}
    </p>
  );
}

/** Shown on request when a name or note search has more than one page. */
export function SearchPathFilter({
  filter,
  onChange,
  onClose,
  onOpen,
  disabled,
}: {
  filter: PathFilter;
  onChange: (filter: PathFilter) => void;
  onClose: () => void;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="search-path-filter">
      <input
        autoFocus
        type="search"
        className="text-input"
        aria-label={`Filter ${filter.scope} by path`}
        placeholder="Part of a file path…"
        value={filter.path}
        disabled={disabled}
        onChange={(e) => onChange({ ...filter, path: e.target.value })}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          if (e.key === "Enter" && onOpen) {
            e.preventDefault();
            onOpen();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <button
        type="button"
        className="text-link"
        onClick={onClose}
        disabled={disabled}
      >
        Remove filter
      </button>
    </div>
  );
}
