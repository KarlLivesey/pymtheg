// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { canSuggestSelector } from "../../src/shared/selector-suggestions";
import type { SearchHit } from "../../src/studio/code-graph-detail";
import { CodeLinkActions, type OpenCode } from "./CodeLinkActions";
import { GraphReadError } from "./GraphReadError";
import { api } from "./api";
import { SelectorLimit } from "./SelectorLimit";

type Hit = SearchHit & { node: { type: "symbol"; id: string } };

/** Find a declaration in the code graph and link it to a planning record. */
export function LinkCodeSearch({
  record,
  readKey,
  indexed = true,
  onOpenCode,
  onLinked,
}: {
  record: string;
  /** Refresh open searches together with the record's linked code. */
  readKey: string;
  /** Whether the code has been indexed; with no index nothing can match. */
  indexed?: boolean;
  onOpenCode: OpenCode;
  onLinked: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [bySelector, setBySelector] = useState(false);
  // A refresh tries the exact selector again, even after showing suggestions.
  const [suggestAt, setSuggestAt] = useState<string>();
  const suggesting = suggestAt === readKey;
  const scope = suggesting
    ? "suggestions"
    : bySelector
      ? "selector"
      : "declarations";
  const [query, setQuery] = useState(""),
    [found, setFound] = useState<{
      record: string;
      readKey: string;
      scope: typeof scope;
      text: string;
      hits: Hit[];
      preview?: Hit | undefined;
      error?: string;
    } | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const text = query.trim();
  useEffect(() => {
    if (!text || !indexed) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(
        `code-graph/search?scope=${scope}&text=${encodeURIComponent(text)}`,
        undefined,
        abort.signal,
      )
        .then((value) => {
          if (abort.signal.aborted) return;
          const hits = Array.isArray(value)
            ? (value as SearchHit[]).filter(
                (h): h is Hit => h.node.type === "symbol",
              )
            : [];
          // A refresh unmounts the old source. Read it afresh only if the
          // same declaration is still among this record's search results.
          setFound((previous) => ({
            record,
            readKey,
            scope,
            text,
            hits,
            preview:
              previous?.record === record && previous.preview
                ? hits.find((hit) => hit.node.id === previous.preview?.node.id)
                : undefined,
          }));
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setFound({
              record,
              readKey,
              scope,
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
  }, [record, text, readKey, scope, indexed, attempt]);
  const current =
    indexed &&
    found?.record === record &&
    found.readKey === readKey &&
    found.scope === scope &&
    found.text === text
      ? found
      : null;
  const hits = current?.hits ?? [];
  async function link(hit: Hit) {
    setBusy(true);
    setMessage("");
    try {
      const result = (await api("architecture/code-links/add", {
        record,
        selector: hit.node.id,
      })) as { status: string; message: string };
      setMessage(result.message);
      if (result.status === "created") {
        setFound(null);
        setSuggestAt(undefined);
        setQuery("");
        onLinked();
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="link-code-search">
      <label>
        Link code
        <input
          ref={input}
          className="text-input"
          aria-label="Find code to link"
          value={query}
          placeholder={
            bySelector
              ? "Symbol ID, name or path:line:column"
              : "Search names and notes"
          }
          disabled={busy}
          onChange={(e) => {
            if (e.target.value.trim() !== text) {
              setFound(null);
              setSuggestAt(undefined);
            }
            setQuery(e.target.value);
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={bySelector}
          disabled={busy}
          onChange={(e) => {
            setFound(null);
            setSuggestAt(undefined);
            setBySelector(e.target.checked);
          }}
        />{" "}
        Use a graph selector
      </label>
      <SelectorLimit hits={hits} />
      {suggesting && !!hits.length && (
        <p role="status" className="muted">
          No exact match. Preview a suggested declaration before linking it.
        </p>
      )}
      {current && !!hits.length && (
        <ul aria-label="Code to link">
          {hits.map((hit) => (
            <li key={hit.node.id}>
              <code>{hit.name}</code> ({hit.kind}) in{" "}
              <code>{hit.at ?? hit.file}</code>{" "}
              <CodeLinkActions
                id={hit.node.id}
                onOpenCode={onOpenCode}
                label={`${hit.name} in ${hit.at ?? hit.file}`}
                open={current.preview === hit}
                onToggle={() =>
                  setFound({
                    ...current,
                    preview: current.preview === hit ? undefined : hit,
                  })
                }
              >
                <button
                  type="button"
                  className="button secondary"
                  aria-label={
                    hit.at ? `Link ${hit.name} in ${hit.at}` : undefined
                  }
                  disabled={busy}
                  onClick={() => void link(hit)}
                >
                  Link {hit.name}
                </button>
              </CodeLinkActions>
            </li>
          ))}
        </ul>
      )}
      {text && !current && (
        <p role="status" className="muted">
          {indexed
            ? "Searching…"
            : "This search will run once code is indexed."}
        </p>
      )}
      {current?.error && (
        <div role="alert">
          <GraphReadError
            error={`Search failed: ${current.error}`}
            label="Retry search"
            retry={() => {
              input.current?.focus();
              setFound(null);
              setAttempt((n) => n + 1);
            }}
          />
        </div>
      )}
      {current && !current.error && !hits.length && (
        <p role="status" className="muted">
          {suggesting
            ? "No suggestions in the last index."
            : "No declaration matches. The code graph answers from its last index."}
          {scope === "selector" && canSuggestSelector(text) && (
            <>
              {" "}
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  input.current?.focus();
                  setSuggestAt(readKey);
                }}
              >
                Show suggestions
              </button>
            </>
          )}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
