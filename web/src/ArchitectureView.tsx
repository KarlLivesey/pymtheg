// SPDX-License-Identifier: MIT
import type { OpenCode } from "./CodeLinkActions";
import { PlanVersionsPanel } from "./PlanVersionsPanel";
import type { PlanItem } from "../../src/architecture/schema";
import { useGraphEditor, type RecordRequest } from "./useGraphEditor";
import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";
import { lookupEntity, useEntityLookup } from "./useEntityLookup";
import { useChanged } from "./useChanged";
import { useArchitectureDraft } from "./useArchitectureDraft";
import { api, ApiError } from "./api";
import { shownRecordId } from "./display";
import { PlanEditor } from "./PlanEditor";
import {
  useArchitectureOverview,
  type PlanTarget,
} from "./ArchitectureViewData";
import { useArchitectureImport } from "./ArchitectureViewImportData";
import { ArchitectureViewHeader } from "./ArchitectureViewHeader";
import { ArchitectureViewRecovery } from "./ArchitectureViewRecovery";
import {
  ArchitectureViewDocumentEditor,
  ArchitectureViewNaming,
} from "./ArchitectureViewForms";
import { ArchitectureViewImport } from "./ArchitectureViewImport";
import {
  ArchitectureViewEmpty,
  ArchitectureViewOverview,
  PlanningKinds,
} from "./ArchitectureViewOverview";
import {
  ArchitectureViewRevisions,
  useBranchAudit,
} from "./ArchitectureViewRevisions";
import {
  ArchitectureViewWork,
  useArchitectureWork,
} from "./ArchitectureViewWork";
import { ArchitectureViewChanges } from "./ArchitectureViewChanges";
import { ArchitectureViewBrowser } from "./ArchitectureViewBrowser";
import { ReadStatus } from "./ReadStatus";
import { ArchitectureViewDetail } from "./ArchitectureViewDetail";

/**
 * The architecture workspace. This component owns the edit, filter and view
 * state that its panels share and the actions that save an edit; loading and
 * each panel live in the ArchitectureView* modules beside it.
 */
export function ArchitectureView({
  refresh = 0,
  planningChange = { count: 0, revision: null, at: 0 },
  onOpenSource,
  onReturnToDesign,
  onGraphEditorClosed,
  onRecordEdited,
  onOpenCode,
  openRecord,
  onOpenPlanRecord,
  openView,
}: {
  refresh?: number;
  /** Each planning store change seen by Studio, with its head revision. */
  planningChange?: { count: number; revision: string | null; at: number };
  onOpenCode: OpenCode;
  onReturnToDesign?: (() => void) | undefined;
  onGraphEditorClosed: (request: RecordRequest, id?: string) => void;
  onRecordEdited: (original: string, id: string, title: string) => void;
  onOpenSource?: ((file: string) => void) | undefined;
  onOpenPlanRecord: (item: string) => void;
  /** A record to open at the current revision (`plan:R1`), counted per ask. */
  openRecord?: RecordRequest | undefined;
  /** A tab another screen asked to show (the Overview), with the record
   * kind or state to filter by, counted per ask. */
  openView?:
    | { view: string; kind?: string; state?: string; count: number }
    | undefined;
}) {
  const draft = useArchitectureDraft();
  const [naming, setNaming] = useState(false),
    [versionName, setVersionName] = useState("");
  const [documentConflict, setDocumentConflict] = useState(false);
  const [recoveryWarning, setRecoveryWarning] = useState("");
  const [draftBase, setDraftBase] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [reviewReason, setReviewReason] = useState("");
  const [queries, setQueries] = useState<Record<string, string>>({}),
    [owner, setOwner] = useState(""),
    [kind, setKind] = useState(""),
    [stateFilter, setStateFilter] = useState(""),
    [conflictsOnly, setConflictsOnly] = useState(false),
    [view, setView] = useState("records"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [label, setLabel] = useState("Architecture snapshot"),
    [editing, setEditing] = useState(false),
    [createOnly, setCreateOnly] = useState(true),
    [path, setPath] = useState("notes/decision.md"),
    [text, setText] = useState(
      "# New decision\n\nStatus: proposed\n\nReason and consequences:\n",
    );
  const {
    index,
    summary,
    overviewPending,
    overviewLoaded,
    revisions,
    revisionSummary,
    loadOlderRevisions,
    activeRevision,
    sources,
    localDocuments,
    privateConflicts,
    detail,
    setDetail,
    openedDocument,
    setDocument,
    baseline,
    difference,
    impactCount,
    setImpactCount,
    load,
    refreshLatest,
    inspect,
    openDocument,
    compareWith,
    opening,
    finishSelection,
    cancelSelection,
  } = useArchitectureOverview({ refresh, setError });
  const query = queries[view] ?? "";
  const setQuery = (value: string, target = view) =>
    setQueries((previous) => ({ ...previous, [target]: value }));
  const imports = useArchitectureImport({
    label,
    sources,
    setBusy,
    setError,
    setNotice,
    load,
    refreshDraft: draft.refresh,
  });
  const { importing, setImporting } = imports;
  const [visibleCount, setVisibleCount] = useState(100);
  if (useChanged([query, owner, kind, stateFilter, view, index?.id]))
    setVisibleCount(100);
  const [planTarget, setPlanTarget] = useState<PlanTarget | undefined>();
  const [graphRequest, setGraphRequest] = useState<RecordRequest>();
  const [planning, setPlanning] = useState(false),
    [planInitial, setPlanInitial] = useState<PlanItem | undefined>(),
    [planRecovered, setPlanRecovered] = useState(false);
  const persistDraft = useEffectEvent(draft.persist);
  useEffect(() => {
    if (editing && draft.ready)
      persistDraft({
        kind: "document",
        createOnly,
        baseRevision: draftBase,
        label,
        document: { path, text },
      });
  }, [editing, path, text, label, draft.ready, draftBase, createOnly]);
  const indexId = index?.id;
  const work = useArchitectureWork(indexId, view);
  const conflictCount = summary?.conflictCount ?? 0;
  const selectedRevision = revisions.find((r) => r.id === index?.id);
  // Branches come from the store; the picker lists a page of revisions.
  const otherBranches = revisionSummary.branches.unreviewed;
  const unknownHistory = revisionSummary.branches.unknown;
  const displayedBranch =
    revisionSummary.displayedBranch?.lineage === "recorded"
      ? revisionSummary.displayedBranch
      : undefined;
  const displayedBranchId = displayedBranch?.id;
  const [branchAudit, setBranchAudit] = useBranchAudit(
    selectedRevision,
    displayedBranchId,
    setError,
  );
  const designDocumentCount = summary?.designDocumentCount ?? 0;
  function closeSelection() {
    cancelSelection();
    // A refresh may still be checking whether to reopen this record.
    reloads.current++;
    restoring.current = null;
    setDetail(null);
    setDocument(null);
  }
  // A shortcut can open a different list. Only reset the destination.
  function resetFilters(target: string, nextKind = "", nextState = "") {
    if (target === "records") {
      setOwner("");
      setKind(nextKind);
      setStateFilter(nextState);
      setConflictsOnly(false);
    }
    if (target === "records" || target === "documents") setQuery("", target);
  }
  function clearRecordFilters() {
    closeSelection();
    resetFilters("records");
  }
  const [workspaceFileLimit, setWorkspaceFileLimit] = useState(100);
  // Records are paged and looked up by ID: the overview carries counts.
  const lookup = useEntityLookup(index?.id);
  const byId = lookup.byId;
  // Opens the document editor on the given text and base revision.
  function openDocumentEditor(
    path: string,
    text: string,
    label: string,
    base: string,
    createOnly: boolean,
  ) {
    setPath(path);
    setText(text);
    setLabel(label);
    setDraftBase(base);
    setCreateOnly(createOnly);
    setEditing(true);
  }
  // Starts editing a document of the shown revision.
  function editDocument(
    path: string,
    text: string,
    label: string,
    createOnly: boolean,
  ) {
    setDocumentConflict(false);
    openDocumentEditor(path, text, label, index?.id ?? "", createOnly);
  }
  function openPlanEditor(
    base: string,
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    recovered = false,
    request?: RecordRequest,
  ) {
    setGraphRequest(request);
    setDraftBase(base);
    setPlanInitial(initial);
    setPlanRecovered(recovered);
    setPlanTarget(target);
    setPlanning(true);
  }
  // Starts a planning record based on the shown revision.
  function startPlanning(
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
  ) {
    openPlanEditor(index?.id ?? "", initial, target);
  }
  async function finishSavedEdit(message: string, id?: string) {
    // Busy until the saved revision is shown: a reload for a planning change
    // (this save's, announced before its answer, or the draft cleared below)
    // would otherwise replace the load below and the saved record would
    // never open. Once no longer busy, a newer change reloads as usual.
    setBusy(true);
    try {
      await showSavedEdit(message, id);
    } finally {
      setBusy(false);
    }
  }
  async function showSavedEdit(message: string, id?: string) {
    // Persistence is already confirmed. Close the saved form regardless of
    // follow-up recovery/network failures, and never label it an unsaved edit.
    setPlanning(false);
    setEditing(false);
    setDocument(null);
    setNotice(message);
    setError("");
    setRecoveryWarning("");
    const warning = await draft.afterCommit();
    try {
      const loaded = await load();
      if (id) {
        clearRecordFilters();
        setView("records");
        await inspect(id, loaded.index);
      }
      if (warning) setRecoveryWarning(warning);
    } catch (error) {
      setError(
        "The design was saved, but this view could not refresh. Reload to view it. " +
          String(error),
      );
    }
  }
  async function saveDocument() {
    setBusy(true);
    setError("");
    try {
      await api("architecture/document", {
        revision: draftBase,
        label,
        path,
        text,
        createOnly,
        answer: "saved",
      });
      await finishSavedEdit(
        "Saved a new architecture revision. The previous revision remains available.",
      );
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setError(String(e));
      if (e instanceof ApiError && e.status === 409) setDocumentConflict(true);
    } finally {
      setBusy(false);
    }
  }
  const planningActionHelp = !draft.ready
    ? "Loading draft recovery before starting another record."
    : draft.restored
      ? "Restore or discard the recovered draft below before adding another planning record."
      : planning || editing || naming
        ? "Finish or close the current edit before adding another planning record."
        : "";
  // The planning store moved past the shown head revision (a CLI, MCP or
  // other Studio write): reload it, keeping the open record or document,
  // once no edit, save or load is running.
  const behind =
    !!planningChange.revision &&
    planningChange.revision !== activeRevision &&
    (!index || index.id === activeRevision);
  const editOpen = planning || editing || naming || importing;
  // Each reload restores the record or document open when it starts; a
  // newer reload supersedes one still restoring, which then does nothing.
  // One that starts with nothing open while an older one is restoring (the
  // view is empty only because that one has not finished) restores what the
  // older one would have.
  const reloads = useRef(0);
  // The More menu's button: focus goes back to it when naming a version ends.
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const restoring = useRef<{
    record: string | undefined;
    document: typeof openedDocument;
  } | null>(null);
  const reloadFromStore = useEffectEvent(() => {
    const generation = ++reloads.current,
      current = () => generation === reloads.current;
    const open = { record: detail?.entity.id, document: openedDocument };
    const { record, document } =
      !open.record && !open.document && restoring.current
        ? restoring.current
        : open;
    restoring.current = { record, document };
    void refreshLatest()
      .then(async (loaded) => {
        if (!loaded || !current()) return;
        if (
          record &&
          loaded.index &&
          (await lookupEntity(loaded.index.id, record))
        )
          return current() ? inspect(record, loaded.index) : undefined;
        if (!current()) return;
        if (document && loaded.index)
          return openDocument(document.path, document.fragment, loaded.index);
        setDetail(null);
        setDocument(null);
      })
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "AbortError"))
          setError(String(e));
      })
      .finally(() => {
        if (current()) restoring.current = null;
      });
  });
  useEffect(() => {
    if (behind && !editOpen && !busy && !overviewPending) reloadFromStore();
  }, [behind, editOpen, busy, overviewPending, planningChange.count]);
  // Another screen's ask (a record, or the Overview's tab) is about the
  // current architecture: a historical revision on show gives way to it.
  const atHead = !index || !activeRevision || index.id === activeRevision;
  const toHead = useEffectEvent(() => {
    if (!atHead) void load().catch((e) => setError(String(e)));
  });
  useEffect(() => {
    if (openRecord || openView) toHead();
  }, [openRecord, openView]);
  // A record another screen asked for: shown once the current records are
  // loaded and no edit is open.
  const openedAsk = useRef(0);
  // A graph save returns to the graph before this view finishes refreshing.
  // The next edit waits for that revision. Only an existing edit takes priority.
  const blockedByEdit = editOpen || !!draft.restored;
  const shownNotice =
    openRecord?.action && busy && !blockedByEdit
      ? `Opening the ${openRecord.action === "edit" ? openRecord.kind : openRecord.action === "add-module" ? "module" : "function"} editor after the design refreshes…`
      : notice;
  useGraphEditor(
    openRecord,
    atHead &&
      !behind &&
      overviewLoaded &&
      !overviewPending &&
      !busy &&
      draft.ready
      ? (indexId ?? "")
      : undefined,
    blockedByEdit,
    (request, revision, item, target) => {
      setNotice("");
      openPlanEditor(revision, item, target, false, request);
    },
    setError,
  );
  const showAsked = useEffectEvent(() => {
    if (
      !openRecord ||
      openRecord.action ||
      openRecord.count === openedAsk.current ||
      !index
    )
      return;
    openedAsk.current = openRecord.count;
    clearRecordFilters();
    setView("records");
    void inspect(openRecord.id, index);
  });
  useEffect(() => {
    if (!editOpen && atHead) showAsked();
  }, [openRecord, index, editOpen, atHead]);
  // A tab another screen asked for (the Overview), with its filters:
  // applied as the ask arrives, once no edit is open.
  const [viewAsk, setViewAsk] = useState(0);
  if (openView && openView.count !== viewAsk && !editOpen) {
    setViewAsk(openView.count);
    resetFilters(openView.view, openView.kind, openView.state);
    setDetail(null);
    setDocument(null);
    setView(openView.view);
  }
  const openError = opening?.error;
  const openTarget = opening?.target;
  const openName =
    openTarget?.kind === "record" ? openTarget.label : openTarget?.path;
  const graphForm = planning && !!graphRequest;
  const graphFocus =
    graphRequest?.action === "edit" ? graphRequest.focus : undefined;
  const planBlocked = !draft.ready || !!draft.restored || planning || editing;
  return (
    <section className="architecture-workspace" aria-busy={overviewPending}>
      {!graphForm && (
        <ArchitectureViewHeader
          index={index}
          activeRevision={activeRevision}
          draft={draft}
          planning={planning}
          editing={editing}
          naming={naming}
          busy={busy}
          planningActionHelp={planningActionHelp}
          startPlanning={startPlanning}
          editDocument={editDocument}
          setImporting={setImporting}
          setNaming={setNaming}
          setVersionName={setVersionName}
          moreButton={moreButton}
          detailShown={!!detail && (view === "records" || view === "documents")}
        />
      )}
      {!graphForm && planningActionHelp && (
        <p id="planning-action-help" className="muted">
          {planningActionHelp}
        </p>
      )}
      {index && index.id !== activeRevision && (
        <p role="status" className="message notice-message">
          You are viewing a historical revision. Edits are applied to the
          current architecture only if the edited record has not changed.{" "}
          <button onClick={() => void load().catch((e) => setError(String(e)))}>
            Return to current architecture
          </button>
        </p>
      )}
      {privateConflicts.length > 0 && (
        <p
          role="status"
          aria-label="Private source conflicts"
          className="message notice-message"
        >
          The shared design and a private source both hold{" "}
          {privateConflicts
            .map((c) => `${c.path} (private source “${c.source}”)`)
            .join(", ")}
          . The shared text is kept; the private text stays in this
          machine&apos;s history. To resolve this, rename the document in the
          private source and import that source again.
        </p>
      )}
      {!graphForm && (planning || editing) && (
        <p>Closing the editor keeps your unfinished draft for recovery.</p>
      )}
      {behind && editOpen && (
        <p role="status" className="message notice-message">
          Planning records changed elsewhere (CLI, MCP or another Studio). This
          view refreshes when you close the editor; saving checks your edit
          against the newest records.
        </p>
      )}
      {opening && openTarget && !editOpen && (
        <ReadStatus
          placement={opening.above ? "top" : "bottom"}
          label={
            openError === undefined
              ? `Opening ${openTarget.kind} “${openName}”…`
              : `Couldn’t open “${openName}”`
          }
          failure={
            openError !== undefined
              ? {
                  reason: openError,
                  retry: () => finishSelection(true),
                  retryLabel: "Retry opening",
                }
              : undefined
          }
          onClose={() => finishSelection(false)}
        />
      )}
      {error && (
        <p className="message error-message" role="alert">
          {error}{" "}
          <button
            onClick={() => {
              setError("");
              // The design folder is checked again: a repaired file loads.
              void load(undefined, true).catch((e) => setError(String(e)));
            }}
          >
            Load again
          </button>
        </p>
      )}
      {shownNotice && (
        <p className="message notice-message" role="status">
          {shownNotice}
        </p>
      )}
      {recoveryWarning && (
        <p
          className="message recovery-warning"
          role="status"
          aria-label="Recovery cleanup warning"
        >
          <strong>Recovery note: </strong>
          {recoveryWarning}
          <button
            aria-label="Dismiss recovery note"
            onClick={() => setRecoveryWarning("")}
          >
            Dismiss
          </button>
        </p>
      )}
      {(planning || editing) && (
        <p role="status" className={graphForm ? "graph-draft" : undefined}>
          {draft.status}
          {graphForm && " · Cancel keeps unfinished work for recovery."}
        </p>
      )}
      {conflictCount > 0 && (
        <p className="message error-message" role="alert">
          {conflictCount} conflicting record{" "}
          {conflictCount === 1 ? "identity" : "identities"}. All definitions are
          shown; references to those identities are unresolved.{" "}
          <button
            onClick={() => {
              clearRecordFilters();
              setConflictsOnly(true);
              setView("records");
            }}
          >
            Show conflicting records
          </button>
        </p>
      )}
      {draft.error && (
        <p className="message error-message" role="alert">
          {draft.error}{" "}
          <button onClick={draft.download}>Download local draft</button>
        </p>
      )}
      {!planning && !editing && (
        <ArchitectureViewRecovery
          draft={draft}
          revisions={revisions}
          activeRevision={activeRevision}
          load={load}
          setError={setError}
          setRecoveryWarning={setRecoveryWarning}
          openDocumentEditor={openDocumentEditor}
          openPlanEditor={openPlanEditor}
        />
      )}
      {planning && (
        <PlanEditor
          graphFocus={graphForm ? (graphFocus ?? "title") : undefined}
          onOpenSource={onOpenSource}
          revision={draftBase}
          entitiesRevision={index?.id ?? draftBase}
          revisions={revisions}
          lookup={lookup}
          initial={planInitial}
          recovered={planRecovered}
          targetRecord={planTarget}
          onBaseChanged={setDraftBase}
          onCancel={() => {
            draft.keep();
            setPlanning(false);
            if (graphRequest) onGraphEditorClosed(graphRequest);
          }}
          onDraft={(item) =>
            draft.persist(
              item && {
                kind: "plan",
                baseRevision: draftBase,
                item,
                ...(planTarget ? { target: planTarget } : {}),
              },
            )
          }
          onSaved={(id, title) => {
            if (planTarget)
              onRecordEdited("plan:" + planTarget.originalId, id, title);
            if (graphRequest)
              onGraphEditorClosed(graphRequest, planTarget ? undefined : id);
            return finishSavedEdit(
              "Planning record saved in a new revision.",
              id,
            );
          }}
        />
      )}
      {naming && index && (
        <ArchitectureViewNaming
          revision={index.id}
          versionName={versionName}
          setVersionName={setVersionName}
          busy={busy}
          setBusy={setBusy}
          setError={setError}
          setNotice={setNotice}
          load={load}
          setNaming={(open) => {
            // Back to More only when the closing form had focus (or had
            // already lost it to the page); a user who moved on while a
            // save was pending keeps their place.
            const active = document.activeElement;
            const fromForm =
              !active ||
              active === document.body ||
              !!active.closest('form[aria-label="Name current version"]');
            setNaming(open);
            if (!open && fromForm) moreButton.current?.focus();
          }}
        />
      )}
      {importing && (
        <ArchitectureViewImport
          imports={imports}
          sources={sources}
          label={label}
          onLabel={setLabel}
          busy={busy}
          setError={setError}
        />
      )}
      {editing && (
        <ArchitectureViewDocumentEditor
          path={path}
          setPath={setPath}
          label={label}
          setLabel={setLabel}
          text={text}
          setText={setText}
          createOnly={createOnly}
          setCreateOnly={setCreateOnly}
          draftBase={draftBase}
          setDraftBase={setDraftBase}
          documentConflict={documentConflict}
          setDocumentConflict={setDocumentConflict}
          busy={busy}
          setError={setError}
          saveDocument={saveDocument}
          onCancel={() => {
            draft.keep();
            setEditing(false);
          }}
        />
      )}
      {!index ? (
        <ArchitectureViewEmpty
          overviewPending={overviewPending}
          error={error}
          restored={!!draft.restored}
        />
      ) : (
        <>
          <nav
            className="tabs architecture-tabs"
            aria-label="Architecture views"
          >
            {[
              ["records", "Design records"],
              ["documents", "Documents and decisions"],
              ["changes", "Revision changes"],
              ["work", "Needs attention"],
              ["versions", "Plan versions"],
            ].map(([id, title]) => (
              <button
                key={id}
                aria-pressed={view === id}
                onClick={() => {
                  if (window.matchMedia("(max-width: 1100px)").matches)
                    closeSelection();
                  else if (view !== id) cancelSelection();
                  setView(id!);
                }}
              >
                {title}
              </button>
            ))}
            {/* The records by kind, in the same row as the views. */}
            {(view === "records" || view === "documents") && (
              <PlanningKinds
                summary={summary}
                kind={kind}
                view={view}
                clearFilters={clearRecordFilters}
                setKind={setKind}
                setView={setView}
              />
            )}
          </nav>
          {/* The planning overview belongs to the record and document views,
              the stored-revision picker to the views that read a stored
              revision; Plan versions has its own and starts under the tabs. */}
          {(view === "records" || view === "documents") && (
            <ArchitectureViewOverview
              index={index}
              summary={summary}
              designDocumentCount={designDocumentCount}
              clearFilters={clearRecordFilters}
              setKind={setKind}
              setView={setView}
              inspect={inspect}
            />
          )}
          {view !== "versions" && (
            <ArchitectureViewRevisions
              index={index}
              revisions={revisions}
              activeRevision={activeRevision}
              selectedRevision={selectedRevision}
              revisionSummary={revisionSummary}
              loadOlderRevisions={loadOlderRevisions}
              otherBranches={otherBranches}
              unknownHistory={unknownHistory}
              displayedBranch={displayedBranch}
              reviewer={reviewer}
              setReviewer={setReviewer}
              reviewReason={reviewReason}
              setReviewReason={setReviewReason}
              branchAudit={branchAudit}
              setBranchAudit={setBranchAudit}
              load={load}
              setError={setError}
              setDetail={setDetail}
              setDocument={setDocument}
            />
          )}
          {/* Keep drafts and page positions while inspecting a record. The
              panel's read effects stop while hidden and restart on return. */}
          <Activity mode={view === "versions" ? "visible" : "hidden"}>
            <PlanVersionsPanel
              onOpenRecord={onOpenPlanRecord}
              onOpenCode={onOpenCode}
              changes={planningChange.count}
              changedAt={planningChange.at}
              onChanged={() => {
                void load().catch((e) => setError(String(e)));
              }}
            />
          </Activity>
          {view === "versions" ? null : view === "work" ? (
            <ArchitectureViewWork
              work={work}
              byId={byId}
              need={lookup.need}
              setView={setView}
              inspect={inspect}
              openDocument={openDocument}
            />
          ) : view === "changes" ? (
            <ArchitectureViewChanges
              index={index}
              revisions={revisions}
              baseline={baseline}
              difference={difference}
              byId={byId}
              need={lookup.need}
              compareWith={compareWith}
            />
          ) : (
            <ArchitectureViewBrowser
              selected={detail?.entity.id ?? openedDocument?.path}
              onBack={closeSelection}
              index={index}
              kindCounts={summary?.kinds ?? {}}
              view={view}
              query={query}
              setQuery={setQuery}
              owner={owner}
              setOwner={setOwner}
              kind={kind}
              setKind={setKind}
              stateFilter={stateFilter}
              setStateFilter={setStateFilter}
              conflictsOnly={conflictsOnly}
              clearFilters={() => {
                closeSelection();
                resetFilters(view);
              }}
              visibleCount={visibleCount}
              setVisibleCount={setVisibleCount}
              planningDocuments={summary?.planningDocuments}
              localDocuments={localDocuments}
              planningChanges={planningChange.count}
              workspaceFileLimit={workspaceFileLimit}
              setWorkspaceFileLimit={setWorkspaceFileLimit}
              inspect={(id, label) => inspect(id, index, label)}
              openDocument={openDocument}
            >
              {(rowStatus) => (
                <ArchitectureViewDetail
                  rowStatus={rowStatus}
                  onReturnToDesign={onReturnToDesign}
                  index={index}
                  view={view}
                  detail={detail}
                  openedDocument={openedDocument}
                  documentQuery={view === "documents" ? query : ""}
                  byId={byId}
                  need={lookup.need}
                  impactCount={impactCount}
                  setImpactCount={setImpactCount}
                  inspect={inspect}
                  openDocument={openDocument}
                  onOpenSource={onOpenSource}
                  onOpenCode={onOpenCode}
                  planningChanges={planningChange.count}
                  planBlocked={planBlocked}
                  editBlocked={planBlocked || naming}
                  startPlanning={startPlanning}
                  editDocument={editDocument}
                  onRecordRemoved={(id) => {
                    setDetail(null);
                    setError("");
                    setNotice(
                      `Deleted planning record ${shownRecordId(id)} in a new revision; earlier revisions keep it.`,
                    );
                    void load().catch((e) => setError(String(e)));
                  }}
                />
              )}
            </ArchitectureViewBrowser>
          )}
        </>
      )}
    </section>
  );
}
