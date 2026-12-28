// SPDX-License-Identifier: MIT
import type { ComponentProps } from "react";
import { NoDocuments } from "./ArchitectureViewOverview";
import { Button } from "./ui/Button";
import { Empty } from "./ui/Empty";
import "./record-browser.css";
import { ReadStatus } from "./ReadStatus";
import { AttachmentsPanel } from "./AttachmentsPanel";
import { useEffect, useMemo, useState } from "react";
import { readUntilAnswered } from "./api";
import type { ShownState } from "../../src/architecture/plan-shown-state";
import type { ArchitectureIndex } from "../../src/architecture/schema";
import { useDocumentSearch } from "./useDocumentSearch";
import { useRecordNavigation } from "./useRecordNavigation";
import { Slot } from "./Slots";

/** A record's state as the plan's list shows it, at the head revision; an
 * earlier revision shows the status it stored. What was read for another
 * record or revision is never shown for this one. */
export function useShownState(
  /** Empty for the plan as it is: right after a save the shown revision is
   * an earlier one. */
  revision: string,
  id: string | undefined,
  /** Counts changes of the plan or its code: it is read again. */
  changes: number,
): ShownState | undefined {
  const asked = id?.startsWith("plan:")
    ? new URLSearchParams({ ...(revision ? { revision } : {}), id }).toString()
    : undefined;
  const [read, setRead] = useState<{ id: string; state?: ShownState }>();
  // Closed, or another version chosen: what was read is of that no longer.
  if (!id && read) setRead(undefined);
  useEffect(() => {
    if (!asked || !id) return;
    const request = new AbortController();
    readUntilAnswered("architecture/code-status?" + asked, request.signal)
      .then((value) => {
        const [state] = Object.values(
          (value ?? {}) as Record<string, ShownState>,
        );
        if (!request.signal.aborted)
          setRead({ id, ...(state ? { state } : {}) });
      })
      .catch(() => {});
    return () => request.abort();
  }, [asked, id, changes]);
  return read && read.id === id ? read.state : undefined;
}

/** "26 of 40" for the eye, the whole sentence for the ear. */
const Count = (said: { shown: number; total: number; what: string }) => (
  <>
    <span className="sr-only">Showing </span>
    {said.shown} of {said.total}
    <span className="sr-only"> {said.what}</span>
  </>
);

/** Filters and lists the documents, beside the one that is open. */
export function ArchitectureViewBrowser({
  selected,
  wentBack,
  onBack,
  index,
  query,
  setQuery,
  pathsOnly,
  setPathsOnly,
  clearFilters,
  visibleCount,
  setVisibleCount,
  planningDocuments,
  localDocuments,
  workspaceFileLimit,
  setWorkspaceFileLimit,
  openDocument,
  offers,
  children,
}: {
  /** The import, for where there is none yet; none where a form is open. */
  offers: ComponentProps<typeof NoDocuments> | false;
  index: ArchitectureIndex;
  query: string;
  setQuery: (query: string) => void;
  pathsOnly: boolean;
  setPathsOnly: (enabled: boolean) => void;
  selected: string | undefined;
  onBack: () => void;
  /** The browser went back from one: the focus goes to its row. */
  wentBack: () => boolean;
  clearFilters: () => void;
  visibleCount: number;
  setVisibleCount: React.Dispatch<React.SetStateAction<number>>;
  planningDocuments: readonly string[] | undefined;
  /** Documents of private sources: kept on this machine, never committed. */
  localDocuments: ReadonlySet<string>;
  workspaceFileLimit: number;
  setWorkspaceFileLimit: React.Dispatch<React.SetStateAction<number>>;
  openDocument: (path: string) => Promise<void>;
  /** The open document. */
  children: React.ReactNode;
}) {
  const documentResults = useDocumentSearch(
    index.id,
    pathsOnly ? "" : query,
    visibleCount,
  );
  const { page: documentPage } = documentResults;
  const { error, pending, retry, setSubmittedKey } = documentResults;
  const { back, search, results, navigate, remember, returnToList } =
    useRecordNavigation(
      selected,
      onBack,
      query ? documentResults : undefined,
      wentBack,
    );
  // Keep paths in index order
  // and look up sizes once per match instead of scanning for each result.
  const { workspaceFiles, documents, sizes } = useMemo(() => {
    const workspaceFiles: string[] = [];
    const documents: string[] = [];
    const sizes = new Map<string, number>();
    const planning = new Set(planningDocuments);
    for (const { path, bytes } of index.documents) {
      sizes.set(path, bytes);
      if (path.startsWith(".pymtheg") || planning.has(path))
        workspaceFiles.push(path);
      else documents.push(path);
    }
    return { workspaceFiles, documents, sizes };
  }, [index.documents, planningDocuments]);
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
    (searching
      ? documentPage && documentPage.nextOffset !== null
      : paths.length > visibleCount);
  const hasNoMatch =
    !!query && documentCount === 0 && !pending && !error && !moreAvailable;
  const isNone = !documents.length || hasNoMatch;
  return (
    <div
      className="architecture-browser documents-mode"
      // Without any there is none to choose, nor a place to show it in.
      data-none={isNone && selected === undefined ? "" : undefined}
    >
      <div className="architecture-list">
        {documents.length > 0 && (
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
                pathsOnly
                  ? "Filter document paths…"
                  : "Search paths and contents…"
              }
              value={query}
              onChange={(e) => {
                if (!pathsOnly) documentResults.delaySearch();
                setQuery(e.target.value);
              }}
            />
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={pathsOnly}
                onChange={(e) => setPathsOnly(e.target.checked)}
              />
              Paths only
            </label>
            {(query || pathsOnly) && (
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
          </Slot>
        )}
        {!documents.length
          ? offers && <NoDocuments {...offers} />
          : hasNoMatch && (
              <Empty title={`Nothing matches “${query.trim()}”`}>
                <p>
                  {pathsOnly
                    ? "Only the paths were looked through."
                    : "Paths and texts were looked through."}
                </p>
                <Button
                  look="primary"
                  onClick={() => {
                    clearFilters();
                    search.current?.focus();
                  }}
                >
                  Clear the filter
                </Button>
              </Empty>
            )}
        <ul
          className="architecture-rows"
          ref={results}
          onKeyDown={navigate}
          role="list"
          aria-label="Documents"
        >
          {visibleDocuments.map((d) => (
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
                  {(sizes.get(d.path) ?? 0).toLocaleString()} bytes · retained
                  in full
                </small>
              </button>
            </li>
          ))}
        </ul>
        {error && (
          <ReadStatus
            label={
              documentPage
                ? "Couldn’t load more document matches."
                : "Couldn’t search documents."
            }
            failure={{
              reason: error,
              // The button goes with what it says.
              retry: () => {
                search.current?.focus();
                retry();
              },
              retryLabel: "Retry document search",
            }}
          />
        )}
        {moreAvailable && (
          <button
            className="button secondary"
            disabled={pending}
            onClick={() => setVisibleCount((n) => n + 100)}
          >
            {pending ? "Loading matches…" : "Show more documents"}
          </button>
        )}
        <AttachmentsPanel revision={index.id} />
        {workspaceFiles.length > 0 && (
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
          ← Back to documents
        </button>
      )}
      {children}
    </div>
  );
}
