// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from "react";
import type { SearchHit } from "../../src/studio/code-graph-detail";
import { api } from "./api";

/** Keep typing and navigating results local to the search box. Only
 * opening a result changes the graph and its selection. */
export function CodeGraphSearch({
  onOpen,
}: {
  onOpen: (hit: SearchHit) => void;
}) {
  const listId = useId();
  const selected = useRef<HTMLLIElement>(null);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [answer, setAnswer] = useState<{
    text: string;
    hits: SearchHit[];
    error?: string;
  }>();
  const text = query.trim();
  const current = answer?.text === text ? answer : undefined;
  const hits = current?.hits ?? [];
  const expanded = focused && hits.length > 0;

  useEffect(() => {
    if (!text) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(
        "code-graph/search?text=" + encodeURIComponent(text),
        undefined,
        abort.signal,
      )
        .then((result) => {
          if (!abort.signal.aborted)
            setAnswer({ text, hits: result as SearchHit[] });
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setAnswer({
              text,
              hits: [],
              error: e instanceof Error ? e.message : String(e),
            });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [text]);

  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function change(value: string) {
    setQuery(value);
    setActive(-1);
    if (value.trim() !== text) setAnswer(undefined);
  }
  function open(hit: SearchHit) {
    change("");
    onOpen(hit);
  }

  return (
    <div className="code-graph-search">
      <input
        type="search"
        role="combobox"
        className="search"
        aria-label="Search the code graph"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={
          expanded && hits[active] ? `${listId}-${active}` : undefined
        }
        placeholder="Search declarations, files and notes…"
        value={query}
        onChange={(e) => change(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (
            e.nativeEvent.isComposing ||
            e.altKey ||
            e.ctrlKey ||
            e.metaKey ||
            e.shiftKey
          )
            return;
          if (e.key === "Escape" && query) {
            e.preventDefault();
            change("");
          } else if (expanded) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const last = hits.length - 1;
              if (e.key === "ArrowDown")
                setActive(active === last ? 0 : active + 1);
              else setActive(active <= 0 ? last : active - 1);
            } else if (e.key === "Enter") {
              e.preventDefault();
              open(hits[Math.max(active, 0)]!);
            }
          }
        }}
      />
      {focused && text && !current && (
        <p role="status" className="muted">
          Searching…
        </p>
      )}
      {focused && current?.error && (
        <p role="alert">Search failed: {current.error}</p>
      )}
      {focused && current && !current.error && !hits.length && (
        <p role="status" className="muted">
          Nothing matches “{text}”.
        </p>
      )}
      {expanded && (
        <div
          className="code-graph-results"
          onMouseDown={(e) => e.preventDefault()}
        >
          <ul
            id={listId}
            role="listbox"
            className="code-graph-hits"
            aria-label="Search results"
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
                <strong>{hit.name}</strong>{" "}
                <span className="muted">
                  {hit.kind}
                  {hit.node.type !== "file" && ` · ${hit.file}`}
                </span>
              </li>
            ))}
          </ul>
          <div className="code-graph-keys muted">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> Move
            </span>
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
