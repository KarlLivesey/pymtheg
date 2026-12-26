// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import type { RecordCodeLinks } from "../../src/shared/record-code-links";
import { canSuggestSelector } from "../../src/shared/selector-suggestions";
import type { SearchHit } from "../../src/studio/code-graph-detail";
import { CodeLinkActions, type OpenCode } from "./CodeLinkActions";
import { GraphReadError } from "./GraphReadError";
import { api, ApiError } from "./api";
import {
  SearchPathFilter,
  SearchLimit,
  searchUrl,
  noPathMatches,
  type PathFilter,
} from "./CodeSearch";
import { SaveButton } from "./SaveButton";

type Hit = SearchHit & { node: { type: "symbol"; id: string } };
const targetKey = (link: RecordCodeLinks["links"][number]) =>
  `${link.id}:${link.target}`;

/** Find a declaration in the code graph and link it to a planning record. */
export function LinkCodeSearch({
  record,
  missing,
  readKey,
  indexed = true,
  onOpenCode,
  onLinked,
  onReplacing,
}: {
  record: string;
  /** Undefined while the record's links are being refreshed. */
  missing: RecordCodeLinks["links"] | undefined;
  /** Refresh open searches together with the record's linked code. */
  readKey: string;
  /** Whether the code has been indexed; with no index nothing can match. */
  indexed?: boolean;
  onOpenCode: OpenCode;
  onLinked: () => void;
  /** Before a link goes to the named code: gives what takes the answer, tells
   * it with its way back and reads the links again. */
  onReplacing: (name: string) => (answer: unknown) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  // A refresh must never silently switch a replacement to an add or a new target.
  const [target, setTarget] = useState("");
  const replacing = missing?.find((link) => targetKey(link) === target);
  const unavailable = !!target && !replacing;
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState<PathFilter>();
  const [bySelector, setBySelector] = useState(false);
  // A refresh tries the exact selector again, even after showing suggestions.
  const [suggestAt, setSuggestAt] = useState<string>();
  const suggesting = suggestAt === readKey;
  const scope = suggesting
    ? "suggestions"
    : bySelector
      ? "selector"
      : (filter?.scope ?? "declarations");
  const [query, setQuery] = useState(""),
    [found, setFound] = useState<{
      record: string;
      readKey: string;
      url: string;
      hits: Hit[];
      preview?: Hit | undefined;
      error?: string;
    } | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const text = query.trim();
  const url = searchUrl(scope, text, filter?.path);
  useEffect(() => {
    if (!text || !indexed) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(url, undefined, abort.signal)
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
            url,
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
              url,
              hits: [],
              error: e instanceof Error ? e.message : String(e),
            });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [record, text, readKey, url, indexed, attempt]);
  const current =
    indexed &&
    found?.record === record &&
    found.readKey === readKey &&
    found.url === url
      ? found
      : null;
  const hits = current?.hits ?? [];
  async function link(hit: Hit) {
    if (busy || unavailable) return;
    setBusy(true);
    setMessage(replacing ? "Replacing link…" : "Linking code…");
    const replaced = replacing && onReplacing(hit.name);
    try {
      const result = (await (replacing
        ? api("architecture/code-links/refresh", {
            link: replacing.id,
            expectedTarget: replacing.target,
            to: hit.node.id,
          })
        : api("architecture/code-links/add", {
            record,
            selector: hit.node.id,
          }))) as { status: string; message: string };
      setMessage(replaced ? "" : result.message);
      if (result.status === "created" || result.status === "refreshed") {
        setTarget("");
        setFound(null);
        setSuggestAt(undefined);
        setFilter(undefined);
        setQuery("");
        if (!replaced) onLinked();
      }
      replaced?.(result);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
      if (replacing && e instanceof ApiError && e.status === 409) onLinked();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="link-code-search">
      {(!!missing?.length || target) && (
        <label>
          Link action{" "}
          <select
            value={target}
            disabled={busy || !missing}
            onChange={(e) => {
              setTarget(e.target.value);
              setMessage("");
            }}
          >
            <option value="">Add a new link</option>
            {unavailable && (
              <option value={target} disabled>
                Link unavailable
              </option>
            )}
            {missing?.map((link) => (
              <option key={link.id} value={targetKey(link)}>
                Replace {link.name} ({link.kind}) in {link.path}
              </option>
            ))}
          </select>
        </label>
      )}
      {unavailable && missing && !busy && (
        <p role="status">
          The selected link is unavailable. Choose a link action.
        </p>
      )}
      {replacing && (
        <p>
          Replace the link to {replacing.name} in {replacing.path} and keep its
          history.
        </p>
      )}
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
              : filter
                ? `Search ${filter.scope}`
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
            setFilter(undefined);
            setBySelector(e.target.checked);
          }}
        />{" "}
        Use a graph selector
      </label>
      {filter && (
        <SearchPathFilter
          filter={filter}
          disabled={busy}
          onChange={setFilter}
          onClose={() => {
            setFilter(undefined);
            input.current?.focus();
          }}
        />
      )}
      <SearchLimit
        hits={hits}
        scope={scope}
        onFilter={filter || busy ? undefined : setFilter}
      />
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
              {hit.noteExcerpt && (
                <q className="search-note">{hit.noteExcerpt}</q>
              )}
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
                <SaveButton
                  type="button"
                  aria-label={
                    replacing
                      ? `Replace ${replacing.name} with ${hit.name} in ${hit.at ?? hit.file}`
                      : hit.at
                        ? `Link ${hit.name} in ${hit.at}`
                        : undefined
                  }
                  disabled={busy || unavailable}
                  onClick={() => void link(hit)}
                >
                  {replacing ? `Replace ${replacing.name} with` : "Link"}{" "}
                  {hit.name}
                </SaveButton>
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
          {filter?.path
            ? noPathMatches(filter, text)
            : suggesting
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
