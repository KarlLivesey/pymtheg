// SPDX-License-Identifier: MIT
import { PlanVersionsPanel } from "./PlanVersionsPanel";
import type { PlanItem } from "../../src/architecture/schema";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useEntityLookup } from "./useEntityLookup";
import { useChanged } from "./useChanged";
import { useArchitectureDraft } from "./useArchitectureDraft";
import { api, ApiError } from "./api";
import { shownRecordId } from "./display";
import { PlanEditor } from "./PlanEditor";
import {
  recordIdentity,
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
import {
  ArchitectureViewBrowser,
  useDocumentSearch,
} from "./ArchitectureViewBrowser";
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
  openRecord,
  openView,
}: {
  refresh?: number;
  /** Each planning store change seen by Studio, with its head revision. */
  planningChange?: { count: number; revision: string | null; at: number };
  onOpenSource?: ((file: string) => void) | undefined;
  /** A record another screen asked to open (`plan:R1`), counted per ask. */
  openRecord?: { id: string; count: number } | undefined;
  /** A tab another screen asked to show (the Overview), with the record
   * kind or state to filter by, counted per ask. */
  openView?:
    | { view: string; kind?: string; state?: string; count: number }
    | undefined;
} = {}) {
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
    [importing, setImporting] = useState(false),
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
    cancelSelection,
  } = useArchitectureOverview({ refresh, setError });
  const query = queries[view] ?? "";
  const setQuery = (value: string) =>
    setQueries((previous) => ({ ...previous, [view]: value }));
  const imports = useArchitectureImport({
    label,
    sources,
    setBusy,
    setError,
    setNotice,
    setImporting,
    load,
    refreshDraft: draft.refresh,
  });
  const [visibleCount, setVisibleCount] = useState(100);
  if (useChanged([query, owner, kind, stateFilter, view, index?.id]))
    setVisibleCount(100);
  const [planTarget, setPlanTarget] = useState<PlanTarget | undefined>();
  const [planning, setPlanning] = useState(false),
    [planInitial, setPlanInitial] = useState<PlanItem | undefined>();
  // An unsaved in-place edit of the shown record is an open edit: leaving
  // the record or the page asks first (`mayLeave`). Each selection a user
  // makes, and each form opened, is counted (`selections`), so an in-place
  // save's completion knows whether anything happened since it began.
  const [inlineDirty, setInlineDirty] = useState(false);
  const dirty = useRef(false);
  const onInlineDirty = useCallback((value: boolean) => {
    dirty.current = value;
    setInlineDirty(value);
  }, []);
  useEffect(() => {
    if (!inlineDirty) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [inlineDirty]);
  const selections = useRef(0);
  function mayLeave() {
    if (
      dirty.current &&
      !window.confirm("Discard your unsaved changes to this record?")
    )
      return false;
    dirty.current = false;
    selections.current++;
    return true;
  }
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
  const planningDocuments = new Set(summary?.planningDocuments ?? []);
  const designDocumentCount = summary?.designDocumentCount ?? 0;
  function clearFilters() {
    cancelSelection();
    setOwner("");
    setKind("");
    setStateFilter("");
    setConflictsOnly(false);
    setQuery("");
    setDetail(null);
  }
  const [workspaceFileLimit, setWorkspaceFileLimit] = useState(100);
  const search = useDocumentSearch({ index, view, query, setError });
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
  ) {
    setDraftBase(base);
    setPlanInitial(initial);
    setPlanTarget(target);
    setPlanning(true);
  }
  // Starts a planning record based on the shown revision, or on the one
  // an edit of a shown record began from.
  function startPlanning(
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    base = index?.id ?? "",
  ) {
    openPlanEditor(base, initial, target);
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
        clearFilters();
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
      : planning || editing || naming || inlineDirty
        ? "Finish or close the current edit before adding another planning record."
        : "";
  // The planning store moved past the shown head revision (a CLI, MCP or
  // other Studio write): reload it, keeping the open record or document,
  // once no edit, save or load is running.
  const behind =
    !!planningChange.revision &&
    planningChange.revision !== activeRevision &&
    (!index || index.id === activeRevision);
  const formOpen = planning || editing || naming || importing;
  const editOpen = formOpen || inlineDirty;
  useEffect(() => {
    if (formOpen) selections.current++;
  }, [formOpen]);
  // A record saved in place is read again only while it is still the one
  // shown and nothing was selected or opened since the save began: then a
  // completion only says it saved (the store's change reloads the rest).
  const shown = useRef("");
  useEffect(() => {
    shown.current = detail ? recordIdentity(detail) : "";
  });
  function beginInlineSave(identity: string, entity: string) {
    const began = selections.current;
    return () => {
      setNotice("Planning record saved in a new revision.");
      setError("");
      if (began === selections.current && shown.current === identity)
        void showSavedRecord(entity);
    };
  }
  async function showSavedRecord(entity: string) {
    setBusy(true);
    try {
      const loaded = await load();
      await inspect(entity, loaded.index);
    } catch (error) {
      setError(
        "The record was saved, but this view could not refresh. Reload to view it. " +
          String(error),
      );
    } finally {
      setBusy(false);
    }
  }
  // The record a user is opening, until it is shown: a reload meanwhile
  // restores it rather than the record it replaces.
  const opening = useRef<string | null>(null);
  useEffect(() => {
    if (detail?.entity.id === opening.current) opening.current = null;
  }, [detail]);
  // What a user selects, through `mayLeave`.
  const user = {
    inspect: (id: string) => {
      if (detail?.entity.id !== id && !mayLeave()) return Promise.resolve();
      opening.current = id;
      return inspect(id);
    },
    openDocument: (path: string, fragment?: string) => {
      if (!mayLeave()) return Promise.resolve();
      opening.current = null;
      return openDocument(path, fragment);
    },
    setDetail: (value: typeof detail) => {
      if (!mayLeave()) return;
      opening.current = null;
      setDetail(value);
    },
    clearFilters: () => {
      if (mayLeave()) clearFilters();
    },
    // Records and documents keep the shown record beside them.
    setView: (next: string) => {
      if (next === "records" || next === "documents" || mayLeave())
        setView(next);
    },
  };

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
    const open = {
      record: opening.current ?? detail?.entity.id,
      document: openedDocument,
    };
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
          (
            await api(
              "architecture/entities?revision=" +
                encodeURIComponent(loaded.index.id) +
                "&id=" +
                encodeURIComponent(record),
            ).then((raw) => (raw as { entities: { id: string }[] }).entities)
          ).some((e) => e.id === record)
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
  const showAsked = useEffectEvent(() => {
    if (!openRecord || openRecord.count === openedAsk.current || !index) return;
    openedAsk.current = openRecord.count;
    clearFilters();
    setView("records");
    void inspect(openRecord.id, index);
  });
  useEffect(() => {
    if (!editOpen && atHead) showAsked();
  }, [openRecord?.count, index, editOpen, atHead]);
  // A tab another screen asked for (the Overview), with its filters:
  // applied as the ask arrives, once no edit is open.
  const [viewAsk, setViewAsk] = useState(0);
  if (openView && openView.count !== viewAsk && !editOpen) {
    setViewAsk(openView.count);
    setOwner("");
    setKind(openView.kind ?? "");
    setStateFilter(openView.state ?? "");
    setConflictsOnly(false);
    setQuery("");
    setDetail(null);
    setView(openView.view);
  }
  const formBlocked = !draft.ready || !!draft.restored || planning || editing;
  const planBlocked = formBlocked || inlineDirty;
  return (
    <section className="architecture-workspace" aria-busy={overviewPending}>
      <ArchitectureViewHeader
        index={index}
        activeRevision={activeRevision}
        draft={draft}
        planning={planning}
        editing={editing}
        naming={naming}
        recordEdited={inlineDirty}
        busy={busy}
        planningActionHelp={planningActionHelp}
        startPlanning={startPlanning}
        editDocument={editDocument}
        setImporting={setImporting}
        setNaming={setNaming}
        setVersionName={setVersionName}
        moreButton={moreButton}
        detailShown={!!detail && (view === "records" || view === "documents")}
        setError={setError}
      />
      {planningActionHelp && (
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
      {(planning || editing) && (
        <p>Closing the editor keeps your unfinished draft for recovery.</p>
      )}
      {behind && editOpen && (
        <p role="status" className="message notice-message">
          Planning records changed elsewhere (CLI, MCP or another Studio). This
          view refreshes when you close the editor; saving checks your edit
          against the newest records.
        </p>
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
      {notice && (
        <p className="message notice-message" role="status">
          {notice}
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
      {(planning || editing) && <p role="status">{draft.status}</p>}
      {conflictCount > 0 && (
        <p className="message error-message" role="alert">
          {conflictCount} conflicting record{" "}
          {conflictCount === 1 ? "identity" : "identities"}. All definitions are
          shown; references to those identities are unresolved.{" "}
          <button
            onClick={() => {
              if (!mayLeave()) return;
              clearFilters();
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
          onOpenSource={onOpenSource}
          revision={draftBase}
          entitiesRevision={index?.id ?? draftBase}
          revisions={revisions}
          lookup={lookup}
          initial={planInitial}
          targetRecord={planTarget}
          onBaseChanged={setDraftBase}
          onCancel={() => {
            draft.keep();
            setPlanning(false);
          }}
          onDraft={(item) =>
            draft.persist({
              kind: "plan",
              baseRevision: draftBase,
              item,
              ...(planTarget ? { target: planTarget } : {}),
            })
          }
          onSaved={(id) =>
            finishSavedEdit("Planning record saved in a new revision.", id)
          }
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
                  user.setView(id!);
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
                clearFilters={user.clearFilters}
                setKind={setKind}
                setView={user.setView}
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
              clearFilters={user.clearFilters}
              setKind={setKind}
              setView={user.setView}
              inspect={user.inspect}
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
              mayLeave={mayLeave}
              setDetail={setDetail}
              setDocument={setDocument}
            />
          )}
          {view === "versions" ? (
            <PlanVersionsPanel
              changes={planningChange.count}
              changedAt={planningChange.at}
              onChanged={() => {
                void load().catch((e) => setError(String(e)));
              }}
            />
          ) : view === "work" ? (
            <ArchitectureViewWork
              work={work}
              byId={byId}
              need={lookup.need}
              setView={user.setView}
              inspect={user.inspect}
              openDocument={user.openDocument}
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
              clearFilters={user.clearFilters}
              setDetail={user.setDetail}
              visibleCount={visibleCount}
              setVisibleCount={setVisibleCount}
              search={search}
              planningDocuments={planningDocuments}
              localDocuments={localDocuments}
              planningChanges={planningChange.count}
              workspaceFileLimit={workspaceFileLimit}
              setWorkspaceFileLimit={setWorkspaceFileLimit}
              inspect={user.inspect}
              openDocument={user.openDocument}
            >
              <ArchitectureViewDetail
                index={index}
                view={view}
                detail={detail}
                openedDocument={openedDocument}
                byId={byId}
                need={lookup.need}
                impactCount={impactCount}
                setImpactCount={setImpactCount}
                inspect={user.inspect}
                openDocument={user.openDocument}
                onOpenSource={onOpenSource}
                planningChanges={planningChange.count}
                planBlocked={planBlocked}
                editBlocked={planBlocked || naming}
                startPlanning={startPlanning}
                editDocument={editDocument}
                current={!!detail && detail.revision === activeRevision}
                inlineBlocked={formBlocked}
                onInlineDirty={onInlineDirty}
                beginInlineSave={beginInlineSave}
                onRecordRemoved={(id) => {
                  setDetail(null);
                  setError("");
                  setNotice(
                    `Deleted planning record ${shownRecordId(id)} in a new revision; earlier revisions keep it.`,
                  );
                  void load().catch((e) => setError(String(e)));
                }}
              />
            </ArchitectureViewBrowser>
          )}
        </>
      )}
    </section>
  );
}
