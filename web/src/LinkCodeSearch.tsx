// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import type { SearchHit } from "../../src/studio/code-graph-detail";
import { CodeLinkActions } from "./CodeLinkActions";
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
  onOpenCode: (file: string, id: string) => void;
  onLinked: () => void;
}) {
  // A new search or index replaces the hits, closing the old preview.
  const [preview, setPreview] = useState<Hit | null>(null);
  const [bySelector, setBySelector] = useState(false);
  const scope = bySelector ? "selector" : "declarations";
  const [query, setQuery] = useState(""),
    [found, setFound] = useState<{
      readKey: string;
      scope: typeof scope;
      text: string;
      hits: Hit[];
      error?: string;
    } | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const text = query.trim();
  useEffect(() => {
    if (!text) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(
        `code-graph/search?scope=${scope}&text=${encodeURIComponent(text)}`,
        undefined,
        abort.signal,
      )
        .then((value) => {
          if (!abort.signal.aborted)
            setFound({
              readKey,
              scope,
              text,
              hits: Array.isArray(value)
                ? (value as SearchHit[]).filter(
                    (h): h is Hit => h.node.type === "symbol",
                  )
                : [],
            });
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setFound({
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
  }, [text, readKey, scope]);
  const current =
    found?.readKey === readKey && found.scope === scope && found.text === text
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
            if (e.target.value.trim() !== text) setFound(null);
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
            setBySelector(e.target.checked);
          }}
        />{" "}
        Use a graph selector
      </label>
      <SelectorLimit hits={hits} />
      {!!hits.length && (
        <ul aria-label="Code to link">
          {hits.map((hit) => (
            <li key={hit.node.id}>
              <code>{hit.name}</code> ({hit.kind}) in{" "}
              <code>{hit.at ?? hit.file}</code>{" "}
              <CodeLinkActions
                id={hit.node.id}
                onOpenCode={onOpenCode}
                label={`${hit.name} in ${hit.at ?? hit.file}`}
                open={preview === hit}
                onToggle={() => setPreview(preview === hit ? null : hit)}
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
          Searching…
        </p>
      )}
      {current?.error && <p role="alert">Search failed: {current.error}</p>}
      {current && !current.error && !hits.length && (
        <p className="muted">
          {indexed
            ? "No declaration matches. The code graph answers from its last index."
            : "Nothing to search yet: the code has not been indexed. Re-index the code above, then search again."}
        </p>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
