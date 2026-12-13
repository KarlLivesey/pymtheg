// SPDX-License-Identifier: MIT
import {
  RecordFilterControls,
  useCompactRecords,
} from "./RecordFilterControls";
import "./record-browser.css";
import { ReadStatus } from "./ReadStatus";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import {
  searchSchema,
  searchPageSchema,
  type ArchitectureIndex,
} from "../../src/architecture/schema";
import { useRecordNavigation } from "./useRecordNavigation";
import { useRecordsPage } from "./useRecordsPage";
import { status, type Detail } from "./ArchitectureViewData";
import { proseSummary, TextGist } from "./TextGist";

/** A record's status as shown: a code item's comes from its code links
 * (built, planned, unverified, superseded) at the head revision, read once
 * per revision; an earlier revision shows the status it stored. Statuses
 * read for another revision are never shown on this one. */
export function useCodeStatus(revision: string) {
  const [read, setRead] = useState<{
    revision: string;
    statuses: Record<string, string>;
  } | null>(null);
  useEffect(() => {
    let live = true;
    api(
      "architecture/code-status" +
        (revision ? "?revision=" + encodeURIComponent(revision) : ""),
    )
      .then(
        (value) =>
          live &&
          setRead({
            revision,
            statuses: (value ?? {}) as Record<string, string>,
          }),
      )
      .catch(() => live && setRead(null));
    return () => {
      live = false;
    };
  }, [revision]);
  const statuses = read?.revision === revision ? read.statuses : undefined;
  return useMemo(
    () => (e: { id: string; status: string }) =>
      (e.id.startsWith("plan:") ? statuses?.[e.id.slice(5)] : undefined) ??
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
  selected,
  onBack,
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
  localDocuments,
  planningChanges,
  kindCounts,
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
  selected: string | undefined;
  onBack: () => void;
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
  planningDocuments: readonly string[] | undefined;
  /** Documents of private sources: kept on this machine, never committed. */
  localDocuments: ReadonlySet<string>;
  /** Bumped when the planning store changes. */
  planningChanges: number;
  /** How many records of each kind the shown revision holds. */
  kindCounts: Record<string, number>;
  workspaceFileLimit: number;
  setWorkspaceFileLimit: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string, label: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
  /** The detail of the selected record or document. */
  children: (rowStatus: string | undefined) => React.ReactNode;
}) {
  const { back, search, remember, returnToList } = useRecordNavigation(
    selected,
    onBack,
  );
  const compact = useCompactRecords();
  const filters = {
    owner,
    kind,
    state: stateFilter,
    conflicts: conflictsOnly,
    query,
  };
  // Rows, owners and statuses page from Studio; the overview has no records.
  const {
    page: records,
    error,
    pending,
    retry,
  } = useRecordsPage(
    index.id,
    view === "records",
    filters,
    visibleCount,
    planningChanges,
  );
  const owners = useMemo(
    () => [...(records?.owners ?? [])].sort(([a], [b]) => a.localeCompare(b)),
    [records?.owners],
  );
  const entities = records?.items ?? [];
  // Only the Documents view needs the directory. Keep paths in index order
  // and look up sizes once per match instead of scanning for each result.
  const { workspaceFiles, documents, sizes } = useMemo(() => {
    const workspaceFiles: string[] = [];
    const documents: string[] = [];
    const sizes = new Map<string, number>();
    if (view === "documents") {
      const planning = new Set(planningDocuments);
      for (const { path, bytes } of index.documents) {
        sizes.set(path, bytes);
        if (path.startsWith(".pymtheg") || planning.has(path))
          workspaceFiles.push(path);
        else documents.push(path);
      }
    }
    return { workspaceFiles, documents, sizes };
  }, [view, index.documents, planningDocuments]);
  const searching = !!query.trim();
  // A whitespace-only query still filters file names locally.
  const paths =
    query && !searching
      ? documents.filter((path) => path.includes(query))
      : documents;
  const visibleDocuments = searching
    ? documentMatches.slice(0, visibleCount)
    : paths.slice(0, visibleCount).map((path) => ({ path, snippet: "" }));
  const documentCount = searching ? documentTotal : paths.length;
  const moreAvailable =
    view === "records"
      ? records && !error && records.nextOffset !== null
      : searching
        ? documentNext !== null
        : paths.length > visibleCount;
  const loading = searchPending || pending;
  const layout =
    view === "documents"
      ? "documents-mode"
      : selected === undefined
        ? "record-index"
        : "record-reader";
  return (
    <div className={`architecture-browser ${layout}`}>
      {view === "records" && !compact && (
        <nav className="architecture-owners" aria-label="Architecture owners">
          <h2>Owners</h2>
          <button aria-pressed={!owner} onClick={() => setOwner("")}>
            All owners
          </button>
          {owners.map(([name, count]) => (
            <button
              key={name}
              aria-pressed={owner === name}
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
            ref={search}
            aria-label="Search architecture"
            placeholder={
              view === "records"
                ? "Search design records…"
                : "Search document contents…"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {view === "records" && (
            <RecordFilterControls
              filters={filters}
              owners={compact ? owners : null}
              statuses={records?.statuses ?? []}
              kindCounts={kindCounts}
              setOwner={setOwner}
              setKind={setKind}
              setStateFilter={setStateFilter}
            />
          )}
          {(owner || kind || stateFilter || query || conflictsOnly) && (
            <button
              className="text-link"
              onClick={() => {
                clearFilters();
                search.current?.focus();
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        {view === "records" ? (
          <p className="muted" role="status">
            {records &&
              (records.total === 0
                ? "No matching design records."
                : `Showing ${entities.length} of ${records.total} ${records.total === 1 ? "record" : "records"}`)}
            {pending &&
              (records ? " · Loading more…" : "Searching design records…")}
          </p>
        ) : (
          <p className="muted">
            {documentCount === null
              ? "Searching for matches"
              : `${documentCount} ${documentCount === 1 ? "match" : "matches"}`}{" "}
            · showing up to {visibleCount}
          </p>
        )}
        {view === "documents" && !searching && paths.length === 0 && (
          <p>
            No design documents yet. Add a document or start a planning record.
            Workspace data is available below.
          </p>
        )}
        {layout === "record-index" && entities.length > 0 && (
          <div className="record-columns" aria-hidden="true">
            <span>Design record</span>
            <span>Type</span>
            <span>Status</span>
            <span>Owner</span>
          </div>
        )}
        <ul
          className="architecture-rows"
          role="list"
          aria-label={view === "records" ? "Design records" : "Documents"}
        >
          {view === "records"
            ? entities.slice(0, visibleCount).map((e) => (
                <li key={e.id}>
                  <button
                    className="architecture-row"
                    aria-current={selected === e.id ? "true" : undefined}
                    onClick={(event) => {
                      remember(event.currentTarget);
                      void inspect(e.id, e.name || e.key);
                    }}
                  >
                    <span className="record-description">
                      {/* A declared ID's heading keeps its title after the ID. */}
                      <strong>
                        {e.name.startsWith(e.key) && e.name !== e.key
                          ? e.name
                          : e.key}
                      </strong>
                      {/* A Markdown section's gist is its prose; any other
                        summary is literal, as the detail shows it. */}
                      <span className="row-gist" title={e.summary}>
                        {proseSummary(e) ? (
                          <TextGist text={e.summary} />
                        ) : (
                          e.summary
                        )}
                      </span>
                      {e.conflictOf && <strong>⚠ Conflicting identity</strong>}
                    </span>
                    <small className="record-fields">
                      <span>{e.kind}</span>
                      <span className="field-divider"> · </span>
                      <span className="record-status">{status(e.status)}</span>
                      <span className="field-divider"> · </span>
                      <span>{e.owner}</span>
                    </small>
                  </button>
                </li>
              ))
            : visibleDocuments.map((d) => (
                <li key={d.path}>
                  <button
                    className="architecture-row"
                    aria-current={selected === d.path ? "true" : undefined}
                    onClick={(event) => {
                      remember(event.currentTarget);
                      void openDocument(d.path);
                    }}
                  >
                    <strong>
                      {d.path}
                      {localDocuments.has(d.path) && (
                        <span
                          className="badge local-marker"
                          title="From a private source: kept on this machine, never committed or exported"
                        >
                          local
                        </span>
                      )}
                    </strong>
                    {d.snippet && <span>{d.snippet}</span>}
                    <small>
                      {(sizes.get(d.path) ?? 0).toLocaleString()} bytes ·
                      retained in full
                    </small>
                  </button>
                </li>
              ))}
        </ul>
        {view === "records" && error && (
          <ReadStatus
            label={
              records
                ? "Couldn’t load more design records."
                : "Couldn’t load design records."
            }
            failure={{
              reason: error,
              retry,
              retryLabel: "Retry loading records",
            }}
          />
        )}
        {moreAvailable && (
          <button
            className="button secondary"
            disabled={loading}
            onClick={() => {
              if (view === "documents" && searching && documentNext !== null)
                void searchDocuments(documentNext);
              setVisibleCount((n) => n + 100);
            }}
          >
            {loading
              ? "Loading matches…"
              : view === "documents"
                ? "Show more documents"
                : "Show next 100 records"}
          </button>
        )}
        {view === "documents" && (
          <AttachmentsPanel key={index.id} revision={index.id} />
        )}
        {view === "documents" && workspaceFiles.length > 0 && (
          <details>
            <summary>Workspace data files ({workspaceFiles.length})</summary>
            <section aria-label="Workspace data files">
              <p>
                Planning records and import metadata are kept here. These files
                are also included in workspace exports.
              </p>
              {workspaceFiles.slice(0, workspaceFileLimit).map((path) => (
                <button
                  key={path}
                  className="button secondary workspace-file-row"
                  onClick={(event) => {
                    remember(event.currentTarget);
                    void openDocument(path);
                  }}
                >
                  {path}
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
      {selected !== undefined && (
        <button
          className="button secondary architecture-back"
          ref={back}
          onClick={returnToList}
        >
          {view === "records" ? "← Back to records" : "← Back to documents"}
        </button>
      )}
      {/* Keep the revision's code-status lookup alive between selections.
          The list already has the shown status for each loaded record. */}
      {children(
        selected && view === "records"
          ? entities.find((row) => row.id === selected)?.status
          : undefined,
      )}
    </div>
  );
}
