// SPDX-License-Identifier: MIT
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
import { usePhone } from "./useCompactArchitecture";
import { useRecordNavigation } from "./useRecordNavigation";
import { Slot } from "./Slots";
import {
  beginningOf,
  documentsNamed,
  documentsOf,
  listed,
} from "./documents/documents-of";
import { BeginHere } from "./documents/BeginHere";
import { ChangedSince } from "./documents/ChangedSince";
import { RestingRecords } from "./documents/RestingRecords";
import {
  DocumentRows,
  type DocumentRow,
  type ChangedUnder,
  type InPlan,
} from "./documents/DocumentRows";
import { useRead } from "./home/useRead";
import type { IsYours } from "./plan/slates";
import { noTitles, type Titles } from "./documents/useDocumentTitles";
import { WhileUnread } from "./StudioAway";
import type { ComponentProps } from "react";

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

const noneInPlan: InPlan = {},
  noneChanged: ChangedUnder = {};
/** Where Pymtheg's own files stand in the list. */
export const ownFiles = "own-files";

/** Filters and lists the documents, beside the one that is open. */
export function ArchitectureViewBrowser({
  selected,
  wentBack,
  onBack,
  index,
  of,
  titles,
  beginnings,
  past,
  changes,
  isYours,
  onOpenRecord,
  query,
  setQuery,
  clearFilters,
  visibleCount,
  setVisibleCount,
  planningDocuments,
  localDocuments,
  workspaceFileLimit,
  setWorkspaceFileLimit,
  openDocument,
  offers,
  end,
  children,
}: {
  /** The import, for where there is none yet; none where a form is open. */
  offers: ComponentProps<typeof NoDocuments> | false;
  index: ArchitectureIndex;
  /** What `index` is a version of: what was read stays while this does. */
  of: string;
  titles: Titles | null;
  /** How each begins, by its path. */
  beginnings: Readonly<Record<string, string>>;
  /** An earlier version: how its records stood then is not kept. */
  past: boolean;
  /** Counts the changes of the plan or its code. */
  changes: number;
  isYours: IsYours;
  /** Opens a record in the plan, by its ID there. */
  onOpenRecord: (item: string) => void;
  query: string;
  setQuery: (query: string) => void;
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
  /** What stands at the end of the list. */
  end: React.ReactNode;
  /** The open document. */
  children: React.ReactNode;
}) {
  // Which has no "/" to press.
  const onPhone = usePhone();
  const documentResults = useDocumentSearch(index.id, of, query, visibleCount);
  const { page: documentPage } = documentResults;
  const { error, pending, retry, setSubmittedKey } = documentResults;
  const { workspaceFiles, documents, counts, begins } = useMemo(() => {
    const workspaceFiles: string[] = [];
    const paths: string[] = [];
    const planning = new Set(planningDocuments);
    for (const { path } of index.documents)
      if (path.startsWith(".pymtheg") || planning.has(path))
        workspaceFiles.push(path);
      else paths.push(path);
    const documents = documentsOf(paths, titles ?? noTitles);
    const counts = new Map<string, number>();
    for (const { folder } of documents)
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
    const begins = documents.length > 1 ? beginningOf(documents) : undefined;
    return { workspaceFiles, documents, counts, begins };
  }, [index.documents, planningDocuments, titles]);
  const [again, setAgain] = useState(0);
  const inPlan = useRead<InPlan>(
    past ? null : "architecture/documents-in-plan",
    `${changes} ${again}`,
  );
  // It takes longer, as the design files are read for it: nothing waits for it.
  const changedUnder = useRead<ChangedUnder>(
    past || !inPlan.last ? null : "architecture/documents-changed",
    `${changes} ${again}`,
  );
  const searching = !!query.trim();
  // What a title or a path says is known here, and stands first; what the
  // texts say comes after it.
  const { rows, named } = useMemo((): {
    rows: DocumentRow[];
    named: number;
  } => {
    if (!searching) return { rows: documents, named: 0 };
    const named = documentsNamed(documents, query);
    const known = new Set(named.map(({ path }) => path));
    const byPath = new Map(documents.map((one) => [one.path, one]));
    return {
      named: named.length,
      rows: [
        ...named,
        ...(documentPage?.matches ?? []).flatMap(({ path, ...found }) => {
          if (known.has(path)) return [];
          // Pymtheg's own files are looked through as well.
          return [{ ...(byPath.get(path) ?? listed(path, noTitles)), found }];
        }),
      ],
    };
  }, [documents, query, searching, documentPage]);
  /** Nothing can be said yet of what is there: a key waits for the rows. */
  const isAwaited =
    !titles || (searching && !named && !documentPage && pending);
  const { back, search, results, navigate, remember, returnToList } =
    useRecordNavigation(
      selected,
      onBack,
      { ...documentResults, isAwaited },
      wentBack,
    );
  const inPlanNow = (past ? null : inPlan.last) ?? noneInPlan;
  const changedNow = (past ? null : changedUnder.last) ?? noneChanged;
  const openResting = (id: string) => onOpenRecord(id.replace(/^plan:/, ""));
  const restingFailed = past ? "" : inPlan.error || changedUnder.error;
  // It stands above the others, where nothing is looked for and none is open.
  const isWholeList = !searching && selected === undefined,
    others =
      isWholeList && begins ? rows.filter((one) => one !== begins) : rows;
  const visibleDocuments = titles ? others.slice(0, visibleCount) : [];
  /** With the one above them. */
  const shownCount = visibleDocuments.length + rows.length - others.length;
  const isWhole = !searching || documentPage?.nextOffset === null;
  const documentCount = isWhole
    ? rows.length
    : Math.max(rows.length, documentPage?.total ?? 0);
  // Where the texts cannot be searched, the titles are all there.
  const moreAvailable =
    others.length > visibleCount || (!error && !isWhole && !!documentPage);
  const hasNoMatch =
    searching && !rows.length && !pending && !error && !!documentPage;
  return (
    <div
      className="architecture-browser documents-mode"
      // What is open stands beside the list; nothing does before.
      data-alone={selected === undefined ? "" : undefined}
    >
      <div className="architecture-list">
        {documents.length > 0 && (
          <Slot name="filter">
            <input
              className="search"
              data-filter
              title="Find in the documents (/)"
              ref={search}
              enterKeyHint="search"
              aria-keyshortcuts="ArrowDown Enter"
              onKeyDown={navigate}
              onBlur={() => setSubmittedKey(null)}
              aria-label="Find in the documents"
              placeholder={`Find in the documents${onPhone ? "" : "  /"}`}
              value={query}
              onChange={(e) => {
                documentResults.delaySearch();
                setQuery(e.target.value);
              }}
            />
            {searching && !hasNoMatch && (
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
              {hasNoMatch ? (
                // The page says it.
                <span className="sr-only">No matching documents.</span>
              ) : (
                (!searching || !!documentPage || rows.length > 0) &&
                `${
                  titles && shownCount < documentCount
                    ? `${shownCount.toLocaleString("en")} of `
                    : ""
                }${documentCount.toLocaleString("en")} ${documentCount === 1 ? "document" : "documents"}`
              )}
              {pending &&
                (documentPage ? " · Loading more…" : " · Searching the texts…")}
            </p>
          </Slot>
        )}
        {!documents.length
          ? offers && <NoDocuments {...offers} />
          : hasNoMatch && (
              <Empty title={`Nothing matches “${query.trim()}”`}>
                <p>Titles, paths and texts were looked through.</p>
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
        {titles && !searching && (
          <div className="documents-top" hidden={!isWholeList}>
            {begins && (
              <BeginHere
                document={begins}
                beginning={beginnings[begins.path] ?? ""}
                isLocal={localDocuments.has(begins.path)}
                onOpen={(row) => {
                  remember(row);
                  void openDocument(begins.path);
                }}
              >
                {Object.hasOwn(inPlanNow, begins.path) && (
                  <RestingRecords
                    path={begins.path}
                    round={changes}
                    records={inPlanNow[begins.path]!}
                    changed={changedNow[begins.path] ?? 0}
                    title={begins.title}
                    isYours={isYours}
                    onOpen={openResting}
                  />
                )}
              </BeginHere>
            )}
            {!past && (
              <ChangedSince
                round={changes}
                titles={titles}
                onOpen={(path, from) => {
                  remember(from);
                  void openDocument(path);
                }}
              />
            )}
          </div>
        )}
        <ul
          className="architecture-rows"
          ref={results}
          onKeyDown={navigate}
          role="list"
          aria-label="Documents"
        >
          <DocumentRows
            rows={visibleDocuments}
            beginnings={beginnings}
            query={query}
            inPlan={inPlanNow}
            changedUnder={changedNow}
            round={changes}
            isFound={searching}
            counts={
              isWholeList && begins
                ? new Map(counts).set(
                    begins.folder,
                    counts.get(begins.folder)! - 1,
                  )
                : counts
            }
            selected={selected}
            local={localDocuments}
            isYours={isYours}
            onOpenRecord={openResting}
            onOpen={(path, row) => {
              remember(row);
              void openDocument(path);
            }}
          />
        </ul>
        {restingFailed && (
          <ReadStatus
            label={
              inPlan.error
                ? "What of the plan rests on them could not be read."
                : "Which of them changed since could not be read."
            }
            failure={{
              reason: restingFailed,
              retry: () => setAgain((n) => n + 1),
              retryLabel: "Try again to read what rests on them",
              retryWord: "Try again",
            }}
          />
        )}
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
            className="button secondary documents-more"
            disabled={pending}
            onClick={() => setVisibleCount((n) => n + 100)}
          >
            {pending ? "Loading matches…" : "Show more documents"}
          </button>
        )}
        {!titles && <WhileUnread />}
        <div className="documents-end">
          <AttachmentsPanel revision={index.id} />
          {workspaceFiles.length > 0 && (
            <details id={ownFiles}>
              <summary>Pymtheg’s own files ({workspaceFiles.length})</summary>
              <section aria-label="Pymtheg’s own files">
                <p>
                  Planning records and import metadata are kept here. These
                  files are also included in workspace exports.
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
          {end}
        </div>
      </div>
      {selected !== undefined && (
        <button
          className="button way-back architecture-back"
          ref={back}
          aria-label="Back to documents"
          onClick={returnToList}
        >
          ← <span className="back-words">Documents</span>
        </button>
      )}
      {children}
    </div>
  );
}
