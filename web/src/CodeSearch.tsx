// SPDX-License-Identifier: MIT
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

export function SearchLimit({
  hits,
  scope,
  onFilter,
}: {
  hits: SearchHit[];
  scope: SearchScope;
  onFilter: (() => void) | undefined;
}) {
  if (
    scope === "names" ||
    scope === "notes" ||
    scope === "all" ||
    scope === "declarations"
  ) {
    const names = hits.filter(
      (hit) => hit.node.type === "symbol" && hit.noteExcerpt === undefined,
    );
    const notes = hits.filter((hit) => hit.noteExcerpt !== undefined);
    return (
      <>
        {names.at(-1)?.moreMatches && (
          <p role="status" className="muted">
            Showing the first {names.length} name matches.{" "}
            {onFilter ? (
              <button type="button" className="text-link" onClick={onFilter}>
                Filter names by path
              </button>
            ) : (
              "Type more of the name or path."
            )}
          </p>
        )}
        {notes.at(-1)?.moreMatches && (
          <p role="status" className="muted">
            Showing the first {notes.length} note matches. Type more of the note
            to narrow the list.
          </p>
        )}
      </>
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

/** Shown on request when a name search has more than one page. */
export function NamePathFilter({
  path,
  onChange,
  onClose,
  onOpen,
  disabled,
}: {
  path: string;
  onChange: (path: string) => void;
  onClose: () => void;
  onOpen?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="name-path-filter">
      <input
        autoFocus
        type="search"
        className="text-input"
        aria-label="Filter names by path"
        placeholder="Part of a file path…"
        value={path}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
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
