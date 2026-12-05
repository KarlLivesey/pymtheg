// SPDX-License-Identifier: MIT
import { planKinds } from "../../src/architecture/schema";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import {
  searchSchema,
  searchPageSchema,
  type ArchitectureIndex,
} from "../../src/architecture/schema";
import { status, type Detail } from "./ArchitectureViewData";

/** A record's status as shown: a code item's comes from its code links
 * (built, planned, unverified, superseded), read once per revision. */
function useCodeStatus(index: ArchitectureIndex) {
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    api("architecture/code-status")
      .then(
        (value) =>
          live && setStatuses((value ?? {}) as Record<string, string>),
      )
      .catch(() => live && setStatuses({}));
    return () => {
      live = false;
    };
  }, [index.id]);
  return useMemo(
    () => (e: ArchitectureIndex["entities"][number]) =>
      (e.id.startsWith("plan:") ? statuses[e.id.slice(5)] : undefined) ??
      e.status,
    [statuses],
  );
}

/** Pages through document matches for the query in the documents view. */
export function useDocumentSearch({
  index,
  view,
  query,
  setError,
}: {
  index: ArchitectureIndex | null;
  view: string;
  query: string;
  setError: (message: string) => void;
}) {
  const indexId = index?.id;
  const [documentMatches, setDocumentMatches] = useState<
    import("zod").infer<typeof searchSchema>
  >([]);
  const [documentTotal, setDocumentTotal] = useState<number | null>(null);
  const [documentNext, setDocumentNext] = useState<number | null>(null);
  const [searchPending, setSearchPending] = useState(false);
  const searchRequest = useRef<AbortController | null>(null);
  async function searchDocuments(offset: number) {
    if (!index) return;
    setSearchPending(true);
    await runSearch(offset);
  }
  // Fetches one page of document matches; the caller marks the search pending.
  function runSearch(offset: number) {
    if (!index) return Promise.resolve();
    searchRequest.current?.abort();
    const controller = new AbortController();
    searchRequest.current = controller;
    return api(
      "architecture/search-page?revision=" +
        index.id +
        "&q=" +
        encodeURIComponent(query) +
        "&offset=" +
        offset,
      undefined,
      controller.signal,
    )
      .then((raw) => {
        const result = searchPageSchema.parse(raw);
        if (controller.signal.aborted) return;
        setDocumentMatches((previous) =>
          offset === 0 ? result.matches : [...previous, ...result.matches],
        );
        setDocumentTotal(result.total);
        setDocumentNext(result.nextOffset);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(String(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearchPending(false);
      });
  }

  // A new document search starts from its first page.
  const searching = !!indexId && view === "documents" && !!query.trim();
  if (useChanged([indexId, view, query])) {
    setDocumentMatches([]);
    setDocumentTotal(null);
    setDocumentNext(null);
    setSearchPending(searching);
  }
  const searchFirstPage = useEffectEvent(() => {
    void runSearch(0);
  });
  useEffect(() => {
    searchRequest.current?.abort();
    if (!searching) return;
    searchFirstPage();
    return () => searchRequest.current?.abort();
  }, [indexId, view, query, searching]);
  return {
    documentMatches,
    documentTotal,
    documentNext,
    searchPending,
    searchDocuments,
  };
}

/**
 * Filters and lists design records or documents, beside the detail of the
 * one selected.
 */
export function ArchitectureViewBrowser({
  index,
  view,
  query,
  setQuery,
  owner,
  setOwner,
  kind,
  setKind,
  stateFilter,
  setStateFilter,
  conflictsOnly,
  clearFilters,
  setDetail,
  visibleCount,
  setVisibleCount,
  search: {
    documentMatches,
    documentTotal,
    documentNext,
    searchPending,
    searchDocuments,
  },
  planningDocuments,
  workspaceFileLimit,
  setWorkspaceFileLimit,
  inspect,
  openDocument,
  children,
}: {
  index: ArchitectureIndex;
  view: string;
  query: string;
  setQuery: (query: string) => void;
  owner: string;
  setOwner: (owner: string) => void;
  kind: string;
  setKind: (kind: string) => void;
  stateFilter: string;
  setStateFilter: (state: string) => void;
  conflictsOnly: boolean;
  clearFilters: () => void;
  setDetail: (detail: Detail | null) => void;
  visibleCount: number;
  setVisibleCount: React.Dispatch<React.SetStateAction<number>>;
  search: ReturnType<typeof useDocumentSearch>;
  planningDocuments: Set<string>;
  workspaceFileLimit: number;
  setWorkspaceFileLimit: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
  /** The detail of the selected record or document. */
  children: React.ReactNode;
}) {
  const owners = useMemo(() => {
    const result = new Map<string, number>();
    for (const e of index.entities)
      if (e.kind !== "owner")
        result.set(e.owner, (result.get(e.owner) ?? 0) + 1);
    return [...result].sort(([a], [b]) => a.localeCompare(b));
  }, [index]);
  const shown = useCodeStatus(index);
  const entities = useMemo(
    () =>
      index.entities.filter(
        (e) =>
          e.kind !== "owner" &&
          (!owner || e.owner === owner) &&
          (kind ? e.kind === kind : e.kind !== "document") &&
          (!stateFilter || shown(e) === stateFilter) &&
          (!conflictsOnly || !!e.conflictOf) &&
          `${e.name} ${e.key} ${e.summary} ${shown(e)} ${e.searchText ?? ""}`
            .toLowerCase()
            .includes(query.toLowerCase()),
      ),
    [index, owner, kind, query, stateFilter, conflictsOnly, shown],
  );
  const workspaceFiles = index.documents.filter(
    (d) => d.path.startsWith(".pymtheg") || planningDocuments.has(d.path),
  );
  const workspacePaths = new Set(workspaceFiles.map((d) => d.path));
  const docs = index.documents.filter(
    (d) =>
      !workspacePaths.has(d.path) &&
      d.path.toLowerCase().includes(query.toLowerCase()),
  );
  const visibleDocuments = query.trim()
    ? documentMatches.map((m) => ({
        ...m,
        bytes: index.documents.find((d) => d.path === m.path)?.bytes ?? 0,
      }))
    : docs.map((d) => ({ ...d, snippet: "" }));
  const matchCount =
    view === "records"
      ? entities.length
      : query.trim()
        ? documentTotal
        : visibleDocuments.length;
  return (
    <div
      className={`architecture-browser ${view === "documents" ? "documents-mode" : ""}`}
    >
      {view === "records" && (
        <nav className="architecture-owners" aria-label="Architecture owners">
          <h2>Owners</h2>
          <button
            className={!owner ? "selected" : ""}
            onClick={() => setOwner("")}
          >
            All owners
          </button>
          {owners.map(([name, count]) => (
            <button
              key={name}
              className={owner === name ? "selected" : ""}
              onClick={() => {
                setOwner(name);
                setDetail(null);
              }}
            >
              {name}
              <span>{count}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="architecture-list">
        <div className="filter-bar">
          <input
            className="search"
            aria-label="Search architecture"
            placeholder={
              view === "records"
                ? "Find a requirement, decision or contract…"
                : "Search document contents…"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {view === "records" && (
            <select
              aria-label="Record type"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="">All design records</option>
              <option value="function">Functions</option>
              <option value="type">Types</option>
              <option value="document">Documents</option>
              <option value="heading">Document sections</option>
              {["route", "command", "review", "profile", "release"].map(
                (kind) => (
                  <option key={kind} value={kind}>
                    {kind}
                  </option>
                ),
              )}
              {planKinds
                .filter((k) => k !== "function" && k !== "type")
                .map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
            </select>
          )}
          {view === "records" && (
            <select
              aria-label="Record status"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
            >
              <option value="">All statuses</option>
              {[
                ...new Set(
                  index.entities
                    .filter((e) => e.kind !== "owner")
                    .map(shown),
                ),
              ]
                .sort()
                .map((value) => (
                  <option key={value} value={value}>
                    {status(value)}
                  </option>
                ))}
            </select>
          )}
          {(owner || kind || stateFilter || query || conflictsOnly) && (
            <button className="text-link" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
        <p className="muted">
          {matchCount === null
            ? "Searching for matches"
            : `${matchCount} ${matchCount === 1 ? "match" : "matches"}`}{" "}
          · showing up to {visibleCount}
        </p>
        {view === "documents" &&
          !query.trim() &&
          visibleDocuments.length === 0 && (
            <p>
              No design documents yet. Add a document or start a planning
              record. Workspace data is available below.
            </p>
          )}
        {view === "records"
          ? entities.slice(0, visibleCount).map((e) => (
              <button
                className="architecture-row"
                key={e.id}
                onClick={() => void inspect(e.id)}
              >
                <strong>{e.key}</strong>
                <span title={e.summary}>{e.summary}</span>
                {e.conflictOf && <strong>⚠ Conflicting identity</strong>}
                <small>
                  {e.kind} · {status(shown(e))} · {e.owner}
                </small>
              </button>
            ))
          : visibleDocuments.slice(0, visibleCount).map((d) => (
              <button
                className="architecture-row"
                key={d.path}
                onClick={() => void openDocument(d.path)}
              >
                <strong>{d.path}</strong>
                {d.snippet && <span>{d.snippet}</span>}
                <small>
                  {d.bytes.toLocaleString()} bytes · retained in full
                </small>
              </button>
            ))}
        {(view === "documents" && query.trim()
          ? documentNext !== null
          : (view === "records" ? entities.length : visibleDocuments.length) >
            visibleCount) && (
          <button
            className="button secondary"
            disabled={searchPending}
            onClick={() => {
              if (view === "documents" && query.trim() && documentNext !== null)
                void searchDocuments(documentNext);
              setVisibleCount((n) => n + 100);
            }}
          >
            {searchPending
              ? "Loading matches…"
              : view === "documents"
                ? "Show more documents"
                : "Show next 100 records"}
          </button>
        )}
        {view === "documents" && workspaceFiles.length > 0 && (
          <details>
            <summary>Workspace data files ({workspaceFiles.length})</summary>
            <section aria-label="Workspace data files">
              <p>
                Planning records and import metadata are kept here. These files
                are also included in workspace exports.
              </p>
              {workspaceFiles.slice(0, workspaceFileLimit).map((d) => (
                <button
                  key={d.path}
                  className="button secondary workspace-file-row"
                  onClick={() => void openDocument(d.path)}
                >
                  {d.path}
                </button>
              ))}
              {workspaceFileLimit < workspaceFiles.length && (
                <button
                  className="button secondary"
                  onClick={() => setWorkspaceFileLimit((n) => n + 100)}
                >
                  Show more workspace files
                </button>
              )}
            </section>
          </details>
        )}
      </div>
      {children}
    </div>
  );
}
