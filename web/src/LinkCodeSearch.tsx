// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import type { SymbolSource } from "../../src/studio/code-graph-detail";
import { DeclarationSource } from "./DeclarationSource";
import { api } from "./api";

interface Hit {
  node: { type: string; id: string };
  name: string;
  kind: string;
  file: string;
}

/** Find a declaration in the code graph and link it to a planning record. */
export function LinkCodeSearch({
  record,
  readKey,
  indexed = true,
  onLinked,
}: {
  record: string;
  /** Refresh open searches together with the record's linked code. */
  readKey: string;
  /** Whether the code has been indexed; with no index nothing can match. */
  indexed?: boolean;
  onLinked: () => void;
}) {
  // A new search or index replaces the hits, closing the old preview.
  const [preview, setPreview] = useState<Hit | null>(null);
  const [query, setQuery] = useState(""),
    [found, setFound] = useState<{
      readKey: string;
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
        "code-graph/search?scope=declarations&text=" + encodeURIComponent(text),
        undefined,
        abort.signal,
      )
        .then((value) => {
          if (!abort.signal.aborted)
            setFound({
              readKey,
              text,
              hits: Array.isArray(value)
                ? (value as Hit[]).filter((h) => h.node.type === "symbol")
                : [],
            });
        })
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setFound({
              readKey,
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
  }, [text, readKey]);
  const current =
    found?.readKey === readKey && found.text === text ? found : null;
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
          placeholder="Search names and notes"
          disabled={busy}
          onChange={(e) => {
            if (e.target.value.trim() !== text) setFound(null);
            setQuery(e.target.value);
          }}
        />
      </label>
      {!!hits.length && (
        <ul aria-label="Code to link">
          {hits.map((hit) => (
            <li key={hit.node.id}>
              <code>{hit.name}</code> ({hit.kind}) in <code>{hit.file}</code>{" "}
              <button
                type="button"
                className="text-link"
                aria-expanded={preview === hit}
                aria-label={`${preview === hit ? "Hide" : "Preview"} source for ${hit.name} in ${hit.file}`}
                onClick={() => setPreview(preview === hit ? null : hit)}
              >
                {preview === hit ? "Hide source" : "Preview"}
              </button>{" "}
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void link(hit)}
              >
                Link {hit.name}
              </button>
              {preview === hit && <SourcePreview id={hit.node.id} />}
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

/** Mounted only for the open result, inside the row keyed by symbol id. */
function SourcePreview({ id }: { id: string }) {
  const [source, setSource] = useState<SymbolSource>();
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController();
    api(
      "code-graph/source?id=" + encodeURIComponent(id),
      undefined,
      request.signal,
    )
      .then((value) => {
        if (request.signal.aborted) return;
        const excerpt = value as SymbolSource | null;
        if (excerpt?.id === id && excerpt.text) setSource(excerpt);
        else setError("No source is available in the current index.");
      })
      .catch((e: unknown) => {
        if (!request.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => request.abort();
  }, [id]);
  if (error) return <p role="alert">{error}</p>;
  if (!source) return <p role="status">Loading source…</p>;
  return <DeclarationSource source={source} />;
}
