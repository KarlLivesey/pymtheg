// SPDX-License-Identifier: MIT
import { RecordFilterControls } from "./RecordFilterControls";
import { useCompactArchitecture } from "./useCompactArchitecture";
import "./record-browser.css";
import { RecordOwners } from "./RecordOwners";
import { ReadStatus } from "./ReadStatus";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { useEffect, useMemo, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import type { ArchitectureIndex } from "../../src/architecture/schema";
import { useDocumentSearch } from "./useDocumentSearch";
import { useRecordNavigation } from "./useRecordNavigation";
import { useRecordsPage } from "./useRecordsPage";
import { RecordTitle } from "./RecordTitle";
import { proseSummary, TextGist } from "./TextGist";
import { StateMark } from "./ui/StateMark";
import { shownState } from "./ui/state";
import { Slot } from "./Slots";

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

/** "26 of 40" for the eye, the whole sentence for the ear. */
const Count = (said: { shown: number; total: number; what: string }) => (
  <>
    <span className="sr-only">Showing </span>
    {said.shown} of {said.total}
    <span className="sr-only"> {said.what}</span>
  </>
);

/**
 * Filters and lists design records or documents, beside the detail of the
 * one selected.
 */
export function ArchitectureViewBrowser({
  selected,
  wentBack,
  onBack,
  index,
  view,
  query,
  setQuery,
  pathsOnly,
  setPathsOnly,
  owner,
  setOwner,
  kind,
  setKind,
  stateFilter,
  setStateFilter,
  conflictsOnly,
  clearFilters,
  visibleCount,
  setVisibleCount,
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
  pathsOnly: boolean;
  setPathsOnly: (enabled: boolean) => void;
  owner: string;
  setOwner: (owner: string) => void;
  selected: string | undefined;
  onBack: () => void;
  /** The browser went back from a record: the focus goes to its row. */
  wentBack: () => boolean;
  kind: string;
  setKind: (kind: string) => void;
  stateFilter: string;
  setStateFilter: (state: string) => void;
  conflictsOnly: boolean;
  clearFilters: () => void;
  visibleCount: number;
  setVisibleCount: React.Dispatch<React.SetStateAction<number>>;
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
  const compact = useCompactArchitecture();
  const filters = {
    owner,
    kind,
    state: stateFilter,
    conflicts: conflictsOnly,
    query,
  };
  // Rows, owners and statuses page from Studio; the overview has no records.
  const recordResults = useRecordsPage(
    index.id,
    view === "records",
    filters,
    visibleCount,
    planningChanges,
  );
  const documentResults = useDocumentSearch(
    index.id,
    view === "documents" && !pathsOnly ? query : "",
    visibleCount,
  );
  const { page: records, owners } = recordResults;
  const { page: documentPage } = documentResults;
  const listing = view === "records" ? recordResults : documentResults;
  const { error, pending, retry, setSubmittedKey } = listing;
  const { back, search, results, navigate, remember, returnToList } =
    useRecordNavigation(
      selected,
      onBack,
      query ? listing : undefined,
      wentBack,
    );
  const [ownerQuery, setOwnerQuery] = useState("");
  if (useChanged([index.id, view])) setOwnerQuery("");
  const ownerPicker = (
    <RecordOwners
      owners={owners}
      owner={owner}
      query={ownerQuery}
      setQuery={setOwnerQuery}
      choose={(name) => {
        setOwner(name);
        if (name) onBack();
      }}
    />
  );
  const entities = records?.items.slice(0, visibleCount) ?? [];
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
  const searching = !pathsOnly && !!query.trim();
  // Path filters and whitespace-only queries use the revision's directory.
  const paths = useMemo(() => {
    if (!query || searching) return documents;
    const needle = query.toLowerCase();
    return documents.filter((path) => path.toLowerCase().includes(needle));
  }, [documents, query, searching]);
  const visibleDocuments = searching
    ? (documentPage?.matches.slice(0, visibleCount) ?? [])
    : paths.slice(0, visibleCount).map((path) => ({ path, snippet: "" }));
  const documentCount = searching ? documentPage?.total : paths.length;
  const moreAvailable =
    !error &&
    (view === "records"
      ? records && records.nextOffset !== null
      : searching
        ? documentPage && documentPage.nextOffset !== null
        : paths.length > visibleCount);
  const layout =
    view === "documents"
      ? "documents-mode"
      : selected === undefined
        ? "record-index"
        : "record-reader";
  return (
    <div className={`architecture-browser ${layout}`}>
      <div className="architecture-list">
        <Slot name="filter">
          <input
            className="search"
            data-filter
            title="Filter (/)"
            ref={search}
            enterKeyHint="search"
            aria-keyshortcuts="ArrowDown Enter"
            onKeyDown={navigate}
            onBlur={() => setSubmittedKey(null)}
            aria-label="Search architecture"
            placeholder={
              view === "records"
                ? "Search design records…"
                : pathsOnly
                  ? "Filter document paths…"
                  : "Search paths and contents…"
            }
            value={query}
            onChange={(e) => {
              if (!pathsOnly) listing.delaySearch();
              setQuery(e.target.value);
            }}
          />
          {view === "documents" && (
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={pathsOnly}
                onChange={(e) => setPathsOnly(e.target.checked)}
              />
              Paths only
            </label>
          )}
          {view === "records" && (
            <RecordFilterControls
              filters={filters}
              compact={compact}
              ownerPicker={ownerPicker}
              statuses={records?.statuses ?? []}
              kindCounts={kindCounts}
              setKind={setKind}
              setStateFilter={setStateFilter}
            />
          )}
          {(query ||
            pathsOnly ||
            (view === "records" &&
              (owner ||
                ownerQuery ||
                kind ||
                stateFilter ||
                conflictsOnly))) && (
            <button
              className="text-link"
              onClick={() => {
                setOwnerQuery("");
                clearFilters();
                search.current?.focus();
              }}
            >
              Clear filters
            </button>
          )}
          {view === "records" ? (
            <p className="muted count" role="status">
              {records &&
                (records.total === 0 ? (
                  "No matching design records."
                ) : (
                  <Count
                    shown={entities.length}
                    total={records.total}
                    what={records.total === 1 ? "record" : "records"}
                  />
                ))}
              {pending &&
                (records ? " · Loading more…" : "Searching design records…")}
            </p>
          ) : (
            <p className="muted count" role="status">
              {documentCount !== undefined &&
                (query && documentCount === 0 ? (
                  "No matching documents."
                ) : (
                  <Count
                    shown={visibleDocuments.length}
                    total={documentCount}
                    what={documentCount === 1 ? "document" : "documents"}
                  />
                ))}
              {pending &&
                (documentPage ? " · Loading more…" : "Searching documents…")}
            </p>
          )}
        </Slot>
        {view === "documents" && !query && paths.length === 0 && (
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
          ref={results}
          onKeyDown={navigate}
          role="list"
          aria-label={view === "records" ? "Design records" : "Documents"}
        >
          {view === "records"
            ? entities.map((e) => (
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
                      <strong>
                        <RecordTitle
                          record={e}
                          identifier={e.conflictOf ?? e.id}
                        />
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
                      <span className="record-status">
                        <StateMark state={shownState(e.status)} />
                      </span>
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
        {error && (
          <ReadStatus
            label={
              view === "records"
                ? records
                  ? "Couldn’t load more design records."
                  : "Couldn’t load design records."
                : documentPage
                  ? "Couldn’t load more document matches."
                  : "Couldn’t search documents."
            }
            failure={{
              reason: error,
              retry,
              retryLabel:
                view === "records"
                  ? "Retry loading records"
                  : "Retry document search",
            }}
          />
        )}
        {moreAvailable && (
          <button
            className="button secondary"
            disabled={pending}
            onClick={() => setVisibleCount((n) => n + 100)}
          >
            {pending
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
          ? records?.items.find((row) => row.id === selected)?.status
          : undefined,
      )}
    </div>
  );
}
