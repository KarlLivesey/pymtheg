// SPDX-License-Identifier: MIT
import { isPlainKey, pageStep } from "./search-keys";
import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { isProblemScope } from "../../src/shared/graph-problems";
import { canSuggestSelector } from "../../src/shared/selector-suggestions";
import type {
  SearchHit,
  GraphSearchScope,
} from "../../src/studio/code-graph-detail";
import { api } from "./api";
import type { Level } from "./code-graph-draw";
import {
  SearchPathFilter,
  SearchLimit,
  isLocalSearch,
  searchUrl,
  noPathMatches,
  type PathFilter,
} from "./CodeSearch";

const scopes: Record<GraphSearchScope, string> = {
  all: "All",
  "this-file": "This file",
  "this-folder": "This folder",
  "folder-files": "Files in this folder",
  names: "Names",
  files: "Files",
  notes: "Notes",
  selector: "Selector",
  problems: "Problems",
  failed: "Failed",
  partial: "Partial",
  messages: "Problem messages",
};

// Some browsers blur the input without focusing the pressed button.
// Keep the search open until the click reaches its target.
function keepSearchOpen(event: MouseEvent) {
  event.preventDefault();
}

/** Keep typing and navigating results local to the search box. Only
 * opening a result changes the graph and its selection. */
export function CodeGraphSearch({
  level,
  codeChanges,
  problems,
  onOpen,
}: {
  level: Level;
  codeChanges: number;
  problems: number;
  onOpen: (hit: SearchHit) => void;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const selected = useRef<HTMLLIElement>(null);
  const [selectedScope, setScope] = useState<GraphSearchScope>("all");
  const folder = level.type === "folder" ? level.dir : undefined;
  const paths = {
    "this-file": level.type === "file" ? level.path : undefined,
    "this-folder": folder,
    "folder-files": folder,
  };
  if (isLocalSearch(selectedScope) && !paths[selectedScope]) setScope("all");
  const [filter, setFilter] = useState<PathFilter>();
  const scope = filter?.scope ?? selectedScope;
  const listingProblems = isProblemScope(scope);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState<SearchHit>();
  // Ask for suggestions only on demand. A new index tries the selector again.
  const [suggestAt, setSuggestAt] = useState<number>();
  const suggesting = suggestAt === codeChanges;
  const lookup = suggesting ? "suggestions" : scope;
  const [answer, setAnswer] = useState<{
    codeChanges: number;
    url: string;
    hits: SearchHit[];
    error?: string;
  }>();
  const text = query.trim();
  const url = searchUrl(
    lookup,
    text,
    isLocalSearch(lookup) ? paths[lookup] : filter?.path,
  );
  const current =
    answer?.codeChanges === codeChanges && answer.url === url
      ? answer
      : undefined;
  const hits = current?.hits ?? [];
  // A refreshed list may have different declarations at the same positions.
  const active = highlight ? hits.indexOf(highlight) : -1;
  const expanded = focused && hits.length > 0;
  const files = hits.filter((hit) => hit.node.type === "file");

  useEffect(() => {
    // Leaving the search cancels pending work. Reuse a finished answer on return.
    if (!focused || current || (!text && !isProblemScope(lookup))) return;
    const abort = new AbortController();
    const delay = lookup === "suggestions" ? 0 : 200;
    const timer = setTimeout(() => {
      api(url, undefined, abort.signal)
        .then((result) => {
          if (!abort.signal.aborted)
            setAnswer({
              codeChanges,
              url,
              hits: result as SearchHit[],
            });
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setAnswer({
              codeChanges,
              url,
              hits: [],
              error: e instanceof Error ? e.message : String(e),
            });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [focused, current, text, lookup, url, codeChanges]);

  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function change(value: string) {
    setQuery(value);
    setSuggestAt(undefined);
    setHighlight(undefined);
    if (value.trim() !== text) setAnswer(undefined);
  }
  function changeScope(next: GraphSearchScope) {
    setScope(next);
    setFilter(undefined);
    setSuggestAt(undefined);
    setAnswer(undefined);
    setHighlight(undefined);
  }
  function clear() {
    change("");
    setFilter(undefined);
    if (listingProblems) setScope("all");
  }
  function open(hit: SearchHit) {
    clear();
    onOpen(hit);
  }

  function emptyMessage() {
    if (scope === "folder-files")
      return `No files match “${text}” in this folder.`;
    if (isLocalSearch(scope))
      return `No names or notes match “${text}” in ${scopes[scope].toLowerCase()}.`;
    if (filter?.path) return noPathMatches(filter, text);
    if (text)
      return `${suggesting ? "No suggestions for" : "Nothing matches"} “${text}”.`;
    if (scope === "failed") return "No files failed to index.";
    if (scope === "partial") return "No partially indexed files.";
    return "No failed or partially indexed files.";
  }

  return (
    <div
      className="code-graph-search"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        setHighlight(undefined);
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <div className="code-graph-query">
        <select
          className="text-input"
          aria-label="Search in"
          value={scope}
          onChange={(e) => changeScope(e.target.value as GraphSearchScope)}
        >
          {Object.entries(scopes).map(
            ([value, label]) =>
              (!isLocalSearch(value) || paths[value]) && (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
          )}
        </select>
        <input
          ref={input}
          type="search"
          role="combobox"
          className="search"
          data-filter
          title="Search (/)"
          aria-label="Search the code graph"
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={
            expanded && hits[active] ? `${listId}-${active}` : undefined
          }
          placeholder={
            scope === "all"
              ? "Search names, files and notes…"
              : scope === "this-file" || scope === "this-folder"
                ? `Search names and notes in ${scopes[scope].toLowerCase()}…`
                : scope === "selector"
                  ? "Name, symbol ID or path:line:column…"
                  : listingProblems && scope !== "messages"
                    ? "Filter by file path…"
                    : "Search " + scopes[scope].toLowerCase() + "…"
          }
          value={query}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (!isPlainKey(e)) return;
            if (e.key === "Escape" && (query || filter || listingProblems)) {
              e.preventDefault();
              clear();
            } else if (expanded) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const last = hits.length - 1;
                if (e.key === "ArrowDown")
                  setHighlight(hits[active === last ? 0 : active + 1]);
                else setHighlight(hits[active <= 0 ? last : active - 1]);
              } else if (e.key === "PageDown" || e.key === "PageUp") {
                e.preventDefault();
                const next =
                  e.key === "PageDown"
                    ? Math.min(active + pageStep, hits.length - 1)
                    : Math.max(active - pageStep, 0);
                setHighlight(hits[next]);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (!suggesting || active >= 0)
                  open(hits[Math.max(active, 0)]!);
              }
            }
          }}
        />
      </div>
      {filter && (
        <SearchPathFilter
          filter={filter}
          onChange={setFilter}
          onOpen={() => {
            if (hits[0]) {
              input.current?.focus();
              open(hits[0]);
            }
          }}
          onClose={() => {
            setFilter(undefined);
            input.current?.focus();
          }}
        />
      )}
      {problems > 0 && !listingProblems && (
        <button
          type="button"
          className="text-link"
          onClick={() => {
            change("");
            changeScope("problems");
            input.current?.focus();
          }}
        >
          Show files with indexing problems ({problems})
        </button>
      )}
      {focused && (text || listingProblems) && !current && (
        <p role="status" className="muted">
          Searching…
        </p>
      )}
      {focused && current?.error && (
        <p role="alert">
          Search failed: {current.error}{" "}
          <button
            type="button"
            className="text-link"
            onMouseDown={keepSearchOpen}
            onClick={() => {
              input.current?.focus();
              setAnswer(undefined);
            }}
          >
            Retry search
          </button>
        </p>
      )}
      {focused && current && !current.error && !hits.length && (
        <p role="status" className="muted">
          {emptyMessage()}
          {lookup === "selector" && canSuggestSelector(text) && (
            <>
              {" "}
              <button
                type="button"
                className="text-link"
                onMouseDown={keepSearchOpen}
                onClick={() => {
                  input.current?.focus();
                  setSuggestAt(codeChanges);
                }}
              >
                Show suggestions
              </button>
            </>
          )}
        </p>
      )}
      {expanded && (
        <div className="code-graph-results" onMouseDown={keepSearchOpen}>
          {!listingProblems && files.at(-1)?.moreMatches && (
            <p role="status" className="muted">
              Showing {files.length} matching files.{" "}
              {scope === "all" ? (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    input.current?.focus();
                    changeScope("files");
                  }}
                >
                  Show more files
                </button>
              ) : (
                "More files match. Narrow the search by path."
              )}
            </p>
          )}
          <SearchLimit
            hits={hits}
            scope={lookup}
            onFilter={filter || isLocalSearch(scope) ? undefined : setFilter}
          />
          {suggesting && (
            <p role="status" className="muted">
              No exact match. Choose a suggested declaration to open it.
            </p>
          )}
          <ul
            id={listId}
            role="listbox"
            className="code-graph-hits"
            aria-label={
              suggesting ? "Suggested declarations" : "Search results"
            }
          >
            {hits.map((hit, i) => (
              <li
                key={i}
                id={`${listId}-${i}`}
                ref={i === active ? selected : null}
                role="option"
                aria-selected={i === active}
                onClick={() => open(hit)}
              >
                <SearchLabel hit={hit} />
              </li>
            ))}
          </ul>
          <div className="code-graph-keys muted">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> Move
            </span>
            {hits.length > pageStep && (
              <span>
                <kbd>PgUp</kbd> <kbd>PgDn</kbd> Jump {pageStep}
              </span>
            )}
            <span>
              <kbd>Enter</kbd> Open
            </span>
            <span>
              <kbd>Esc</kbd> Clear
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

// Moving the highlight changes selection, but the result text stays the same.
const SearchLabel = memo(function SearchLabel({ hit }: { hit: SearchHit }) {
  return (
    <>
      <strong>{hit.name}</strong>{" "}
      <span className="muted">
        {hit.problem
          ? hit.problem === "failed"
            ? "Indexing failed"
            : "Partially indexed"
          : hit.node.type === "file"
            ? "File graph"
            : `${hit.kind === "file" ? "File source" : hit.kind} · ${hit.at ?? hit.file}`}
      </span>
      {hit.diagnosticExcerpt && (
        <span className="search-note">{hit.diagnosticExcerpt}</span>
      )}
      {hit.noteExcerpt && <q className="search-note">{hit.noteExcerpt}</q>}
    </>
  );
});
