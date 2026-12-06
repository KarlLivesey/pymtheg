// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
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
  indexed = true,
  onLinked,
}: {
  record: string;
  /** Whether the code has been indexed; with no index nothing can match. */
  indexed?: boolean;
  onLinked: () => void;
}) {
  const [query, setQuery] = useState(""),
    [found, setFound] = useState<{ text: string; hits: Hit[] } | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const text = query.trim();
    if (!text) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(
        "code-graph/search?text=" + encodeURIComponent(text),
        undefined,
        abort.signal,
      )
        .then((value) =>
          setFound({
            text,
            hits: Array.isArray(value) ? (value as Hit[]) : [],
          }),
        )
        .catch(() => {});
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
  const hits =
    found && found.text === query.trim()
      ? found.hits.filter((h) => h.node.type === "symbol")
      : [];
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
          placeholder="Search the code graph by name"
          disabled={busy}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {!!hits.length && (
        <ul aria-label="Code to link">
          {hits.map((hit) => (
            <li key={hit.node.id}>
              <code>{hit.name}</code> ({hit.kind}) in <code>{hit.file}</code>{" "}
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void link(hit)}
              >
                Link {hit.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim() && found?.text === query.trim() && !hits.length && (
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
