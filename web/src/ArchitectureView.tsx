// SPDX-License-Identifier: MIT
import { keepDraftPlace, type NewPlace } from "./plan/draft-place";
import type { OpenCode } from "./CodeLinkActions";
import { isNotKnown } from "./api";
import { PlanVersionsPanel } from "./PlanVersionsPanel";
import type { PlanItem } from "../../src/architecture/schema";
import { useGraphEditor, type RecordRequest } from "./useGraphEditor";
import {
  useContext,
  Activity,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { useEntityLookup, whoHas } from "./useEntityLookup";
import { useChanged } from "./useChanged";
import { toTop } from "./useScrollMemory";
import { useArchitectureDraft } from "./useArchitectureDraft";
import { shownRecordId } from "./display";
import { PlanEditor } from "./PlanEditor";
import {
  useArchitectureOverview,
  type PlanTarget,
} from "./ArchitectureViewData";
import { useBringing } from "./documents/useBringing";
import { ArchitectureViewHeader } from "./ArchitectureViewHeader";
import { KeptElsewhere, KeptWords } from "./kept/KeptWords";
import { keptName, useKept } from "./kept/useKept";
import { ArchitectureViewNaming } from "./ArchitectureViewForms";
import { BringDocuments } from "./documents/BringDocuments";
import {
  ArchitectureViewUnread,
  NoDocuments,
  ArchitectureViewOverview,
} from "./ArchitectureViewOverview";
import { BranchReview } from "./BranchReview";
import { BranchPage } from "./history/BranchPage";
import { PlanHistory } from "./history/PlanHistory";
import { PastBand } from "./history/PastBand";
import { ArchitectureViewBrowser } from "./ArchitectureViewBrowser";
import { planListViews } from "../../src/shared/plan-list";
import { PlanRecords } from "./plan/PlanRecords";
import { addressOf, everyRecord, filtersAt } from "./plan/plan-filters";
import type { PlanFilters } from "./plan/usePlanList";
import { ReadStatus } from "./ReadStatus";
import { ArchitectureViewDetail } from "./ArchitectureViewDetail";
import { Button } from "./ui/Button";
import { Notice } from "./ui/Notice";
import { useArchitectureAddress } from "./useArchitectureAddress";
import { NewLine } from "./plan/NewLine";
import { NoRecords } from "./plan/NoRecords";
import { beginNewDraft, leaveNewDraft } from "./plan/new-draft";
import { showOf, viewOf, type ViewRequest } from "./usePlaces";
import { readAddress, type Address } from "./address";
import { nextMoment } from "./moments";
import { untilKnown } from "./plan/edit-drafts";
import type { How } from "./useAddress";
import type { Ask } from "./useAddress";
import { PlanViews } from "./PlanViews";
import type { QuestionsWaiting } from "./questions/useQuestionsWaiting";
import { QuestionsView } from "./questions/QuestionsView";
import { Slot } from "./Slots";
import { PlanUnread } from "./plan-unread";
import { StudioAway } from "./StudioAway";
import { saidId } from "../../src/shared/said-id";
import { GoneDocument } from "./documents/GoneDocument";
import {
  DocumentEditor,
  isChanged,
  revisionName,
  type WrittenDocument,
} from "./documents/DocumentEditor";
import { listed } from "./documents/documents-of";
import { noTitles, useDocumentTitles } from "./documents/useDocumentTitles";

/** A document that was saved, with what was written since it was sent. */
interface SavedDocument {
  path: string;
  rest?: WrittenDocument;
}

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
  fromMap,
  onGraphEditorClosed,
  onRecordEdited,
  onOpenCode,
  openRecord,
  onOpenPlanRecord,
  openView,
  onOtherLine,
  questions,
  onAsk,
  ask,
  visible,
  onShown,
  onOpenMap,
  moves,
  onReturn,
}: {
  refresh?: number;
  /** Each planning store change seen by Studio, with its head revision. */
  planningChange?: { count: number; revision: string | null; at: number };
  onOpenCode: OpenCode;
  onReturnToDesign?: (() => void) | undefined;
  /** The open record was opened from the map itself. */
  fromMap?: boolean;
  onGraphEditorClosed: (
    request: RecordRequest,
    id?: string,
    left?: boolean,
  ) => void;
  /** How often someone went somewhere (`usePlaces`). */
  moves: () => number;
  /** Shows the plan with the form that is open in it. */
  onReturn: () => void;
  onRecordEdited: (original: string, id: string, title: string) => void;
  onOpenSource?: ((file: string) => void) | undefined;
  onOpenPlanRecord: (item: string) => void;
  /** A record to open at the current revision (`plan:R1`), counted per ask. */
  openRecord?: RecordRequest | undefined;
  /** A view another screen asked to show, counted per ask. */
  openView?: ViewRequest | undefined;
  /** Which other line of the plan is shown, by its version; none is "". */
  onOtherLine: (version: string) => void;
  /** What waits for whoever is here, as all of Studio reads it. */
  questions: QuestionsWaiting;
  onAsk: () => void;
  /** The address still to be shown here, of any place. */
  ask: Ask | undefined;
  /** This view is the one on the screen. */
  visible: boolean;
  onShown: (address: Address, more?: unknown, how?: How) => void;
  onOpenMap: () => void;
}) {
  /** What was opened by the button of an empty place was closed again here:
   * the focus goes back to it. */
  const [isBack, setIsBack] = useState(false);
  /** A new record is written, in a line above the list. */
  const [isNew, setIsNew] = useState<{
    beside: string | undefined;
    /** The map asked for it, and is gone back to. */
    ofMap?: RecordRequest | undefined;
    /** Where someone was as it began (`moves`). */
    at: number;
  } | null>(null);
  const isYours = (one: string) =>
    !!questions.list.value?.yours?.some(({ question }) => question === one);
  const saidWaits = (record: string) =>
    !!questions.list.value?.yours?.some(
      ({ isFeedback, records }) => isFeedback && records?.includes(record),
    );
  const questionsOn = (record: string) =>
    (questions.list.value?.yours ?? []).filter(
      ({ isFeedback, records }) => !isFeedback && records?.includes(record),
    ).length;
  const draft = useArchitectureDraft();
  const [naming, setNaming] = useState(false),
    [versionName, setVersionName] = useState("");
  const [recoveryWarning, setRecoveryWarning] = useState("");
  const [draftBase, setDraftBase] = useState("");
  /** Said of the version that is shown: it goes when one leaves it. */
  const [ofVersion, setOfVersion] = useState<{ id: string; said: string }>();
  /** The time whose changes are shown, by its address. */
  const [historyTime, setHistoryTime] = useState(
    ask?.address.show === "history" ? (ask.address.time ?? "") : "",
  );
  /** The record whose changes stand beside them. */
  const [changed, setChanged] = useState(
    ask?.address.show === "history" ? (ask.address.changed ?? "") : "",
  );
  /** An earlier version is shown because one looked at a change of `changed`:
   * the history stays the chosen place. */
  const [cameByChange, setCameByChange] = useState(false);
  /** The one that is open in the questions; none is the list. */
  const [question, setQuestion] = useState(
    ask?.address.show === "questions" ? (ask.address.question ?? "") : "",
  );
  const [query, setQuery] = useState(""),
    [filters, setFilters] = useState<PlanFilters>(() =>
      filtersAt(ask?.address.view === "plan" ? ask.address : { view: "plan" }),
    ),
    [view, setView] = useState(() =>
      ask?.address.view === "documents"
        ? "documents"
        : viewOf(ask?.address.view === "plan" ? ask.address.show : undefined),
    ),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    /** The document that is being written. */
    [written, setWritten] = useState<WrittenDocument>();
  const editing = !!written;
  const {
    index,
    summary,
    overviewPending,
    overviewLoaded,
    overviewUnread,
    unread,
    revisions,
    revisionSummary,
    activeRevision,
    activeSince,
    sources,
    localDocuments,
    privateConflicts,
    detail,
    openedDocument,
    gone,
    closeOpened,
    hideOpened,
    wanted,
    unclear,
    impactCount,
    setImpactCount,
    load,
    loadAndInspect,
    loadDocument,
    refreshLatest,
    inspect,
    openDocument,
    opening,
    finishSelection,
    cancelSelection,
  } = useArchitectureOverview({ refresh, setError, onRead: draft.retry });
  /** Says why something failed; a read that a newer one ended has not. */
  const failed = (e: unknown) => {
    if (!(e instanceof Error && e.name === "AbortError")) setError(String(e));
  };
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  /** To what opened the form, once that is there again. */
  const backToAdd = () =>
    requestAnimationFrame(() =>
      (addButton.current ?? moreButton.current)?.focus(),
    );
  const bring = useBringing({
    sources,
    setBusy,
    load: () => load().catch(failed),
    refreshDraft: draft.refresh,
    onAdded: backToAdd,
    revision: activeRevision,
  });
  const importing = bring.isOpen;
  /** It stands with the documents alone. */
  const openBringing = () => {
    bring.open();
    if (view !== "documents") setView("documents");
  };
  const [visibleCount, setVisibleCount] = useState(100);
  if (useChanged([query, view])) setVisibleCount(100);
  if (useChanged([view])) setIsBack(false);
  const [planTarget, setPlanTarget] = useState<PlanTarget | undefined>();
  /** The last request of the map that was answered: opened, or dropped. */
  const [graphAsk, setGraphAsk] = useState(0);
  const [planning, setPlanning] = useState(false),
    [planInitial, setPlanInitial] = useState<PlanItem | undefined>(),
    [planRecovered, setPlanRecovered] = useState(false),
    [planPlace, setPlanPlace] = useState<NewPlace>();
  /** What is written by now, for an answer that comes after more words. */
  const newest = useRef<WrittenDocument>(undefined);
  /** The number of the edit that was begun last, and of the one that was sent
   * last: an answer is about that one, and leaves any other alone. */
  const lastBegun = useRef(0);
  const sent = useRef(0);
  useEffect(() => {
    if (written) newest.current = written;
  }, [written]);
  const persistWritten = (written: WrittenDocument) => {
    const { path, text, from, isNew } = written;
    draft.persist(
      isChanged(written)
        ? {
            kind: "document",
            createOnly: isNew,
            baseRevision: from.revision,
            label: revisionName(written, nameOf(written)),
            document: { path, text },
          }
        : null,
    );
  };
  const keepWritten = useEffectEvent(persistWritten);
  useEffect(() => {
    if (written && draft.ready) keepWritten(written);
  }, [written, draft.ready]);
  const indexId = index?.id;
  if (ofVersion && ofVersion.id !== indexId) setOfVersion(undefined);
  const conflictCount = summary?.conflictCount ?? 0;
  const selectedRevision = revisions.find((r) => r.id === index?.id);
  const displayedBranch =
    revisionSummary.displayedBranch?.lineage === "recorded"
      ? revisionSummary.displayedBranch
      : undefined;
  const designDocumentCount = summary?.designDocumentCount ?? 0;
  /** How often the plan was taken from another version here. */
  const [taken, setTaken] = useState(0);
  /** The plan is another version now: that is the last of its changes. */
  function showWhatWasTaken() {
    setTaken((n) => n + 1);
    setChanged("");
    setHistoryTime("");
    backToChanges();
  }
  function closeSelection() {
    cancelSelection();
    // A refresh may still be checking whether to reopen this record.
    reloads.current++;
    setRenewing(false);
    closeOpened();
  }
  function clearRecordFilters(change: Partial<PlanFilters> = {}) {
    closeSelection();
    setFilters({ ...everyRecord, ...change });
  }
  const [workspaceFileLimit, setWorkspaceFileLimit] = useState(100);
  // Records are paged and looked up by ID: the overview carries counts.
  const lookup = useEntityLookup(index?.id);
  const byId = lookup.byId;
  /** What it is called: a new one by its path. */
  const nameOf = ({ path, isNew }: WrittenDocument) =>
    isNew ? path : listed(path, titles ?? noTitles).title;
  /** Opens the editor, in the place of the documents where there is one. */
  function write(document: Omit<WrittenDocument, "edit">) {
    setWritten({ ...document, edit: ++lastBegun.current });
    if (index) setView("documents");
  }
  /** Begins an edit of a document of the shown revision, or a new one. */
  const editDocument = (path: string, text: string, isNew: boolean) =>
    write({
      path,
      text,
      isNew,
      from: { revision: index?.id ?? "", path, text },
    });
  function openPlanEditor(
    base: string,
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    recovered = false,
    place?: NewPlace,
  ) {
    lastBegun.current++;
    setDraftBase(base);
    setPlanInitial(initial);
    setPlanRecovered(recovered);
    setPlanTarget(target);
    setPlanPlace(place);
    setPlanning(true);
  }
  // Starts a planning record based on the shown revision.
  function startPlanning(
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    revision = index?.id ?? "",
  ) {
    openPlanEditor(revision, initial, target);
  }
  /** What someone last asked to see, by its name: a reload opens it again. */
  const wantedName = () => {
    const target = wanted();
    return target?.kind === "record" ? target.id : target?.path;
  };
  // Where the form was saved from. Someone who has gone on by the time of the
  // answer stays where they are, and hears of a refusal there.
  const savedAt = useRef(0);
  const [refused, setRefused] = useState<{
    title: string;
    reason: unknown;
  } | null>(null);
  const openAtSave = useRef<string>(undefined);
  /** The form was left since it was sent, also for what lay under it. */
  const isFormLeft = useRef(false);
  /** Another place, or another record or document in this one. */
  const isLeft = () => {
    const open = wantedName();
    return (
      isFormLeft.current ||
      moves() !== savedAt.current ||
      (!!open && open !== openAtSave.current)
    );
  };
  function setSaving(saving: boolean) {
    setBusy(saving);
    if (!saving) return;
    savedAt.current = moves();
    openAtSave.current = wantedName();
    isFormLeft.current = false;
    sent.current = lastBegun.current;
    setRefused(null);
  }
  async function finishSavedEdit(
    message: string,
    id?: string,
    left = isLeft(),
    doc?: SavedDocument,
  ) {
    // Busy until the saved revision is shown: a reload for a planning change
    // (this save's, announced before its answer, or the draft cleared below)
    // would otherwise replace the load below and the saved record would
    // never open. Once no longer busy, a newer change reloads as usual.
    setBusy(true);
    try {
      await showSavedEdit(message, id, left, doc);
    } finally {
      setBusy(false);
    }
  }
  // Whoever saved a document reads on in it.
  const readOn = useRef<string>(undefined);
  useEffect(() => {
    if (!openedDocument || openedDocument.path !== readOn.current) return;
    readOn.current = undefined;
    if (document.activeElement === document.body)
      document.querySelector<HTMLElement>(".document-reader")?.focus();
  }, [openedDocument]);
  /** The document that was just saved, until it is open again. */
  const [saved, setSaved] = useState<string>();
  async function showSavedEdit(
    message: string,
    id: string | undefined,
    left: boolean,
    doc: SavedDocument | undefined,
  ) {
    // Persistence is already confirmed. Close the saved form regardless of
    // follow-up recovery/network failures, and never label it an unsaved edit.
    if (sent.current !== lastBegun.current) {
      // Another edit was begun since. The plan is read again once it is done.
      setNotice(message);
      return;
    }
    const before = moves();
    const rest = doc?.rest;
    setPlanning(false);
    setWritten(left ? undefined : rest);
    if (rest && left) {
      persistWritten(rest);
      draft.keep();
    }
    // Who has opened another by now keeps it.
    const isElsewhere = left && !!wantedName();
    if (openedDocument && !isElsewhere) closeSelection();
    if (!left) setSaved(doc?.path);
    readOn.current = left ? undefined : doc?.path;
    setNotice(message);
    setError("");
    setRecoveryWarning("");
    if (isElsewhere) {
      const warning = rest ? null : await draft.afterCommit();
      if (warning) setRecoveryWarning(warning);
      return showNewest();
    }
    // Read at once: what is on screen is the revision before, and an edit
    // begun there would open the record as it was.
    const reading = load();
    reading.catch(() => {}); // said below
    const warning = rest ? null : await draft.afterCommit();
    try {
      const loaded = await reading;
      // Someone who has gone on meanwhile, or chosen another, stays there.
      if (id && !left && moves() === before && !wanted()) {
        clearRecordFilters();
        setView("records");
        await inspect(id, loaded.index);
      }
      if (doc && !left && moves() === before && !wanted())
        await openDocument(doc.path, undefined, loaded.index);
      if (warning) setRecoveryWarning(warning);
    } catch (error) {
      setError(
        "The design was saved, but this view could not refresh. Reload to view it. " +
          String(error),
      );
    } finally {
      setSaved(undefined);
    }
  }
  const atHead = !index || !activeRevision || index.id === activeRevision;
  const isFromHistory = cameByChange && !atHead && view === "records";
  /** What is chosen above is of the plan of today. */
  function leavePast(next: string) {
    setCameByChange(false);
    leaveSelection(next);
    setView(next);
    goToCurrent();
  }
  /** To the line one came from, in the plan of today. */
  function backToChanges() {
    setCameByChange(false);
    closeSelection();
    setView("changes");
    void load().catch(failed);
  }
  // What the documents read stays while the plan moves on, and is never that
  // of another version that was chosen.
  const versionOf = atHead ? "current" : index.id;
  const names = useDocumentTitles(
    view === "documents" || draft.restored?.kind === "document"
      ? index?.id
      : undefined,
    versionOf,
  );
  const titles = names?.titles ?? null;
  const words = useKept({
    draft,
    titles,
    index,
    activeRevision,
    readCurrent: async () => {
      setBusy(true);
      try {
        return (await load()).index;
      } finally {
        setBusy(false);
      }
    },
    isSaving: busy,
    isWriting: planning || editing,
    write,
    openPlanEditor,
    failed,
  });
  const keptFirst = words.name
    ? `First go on with ${words.name}, or discard it.`
    : "";
  const planningActionHelp = !draft.ready
    ? "Loading draft recovery before starting another record."
    : draft.restored
      ? keptFirst
      : planning || editing || naming
        ? "Finish or close the current edit before adding another planning record."
        : importing
          ? "First add the documents you chose, or cancel that."
          : index && index.id !== activeRevision
            ? "Go back to the current version of the plan to add a record."
            : "";
  /** When the last answer came to a save on a record's page: what was being
   * read by then need not have it. */
  const [answeredAt, setAnsweredAt] = useState(0);
  // The planning store moved past the shown head revision (a CLI, MCP or
  // other Studio write): reload it, keeping the open record or document,
  // once no edit, save or load is running.
  const isCurrent = !index || index.id === activeRevision;
  const hasMoved =
    isCurrent &&
    !!planningChange.revision &&
    planningChange.revision !== activeRevision;
  const behind = hasMoved || (isCurrent && answeredAt > activeSince);
  /** A form for one thing is open. The one for an import stands above the
   * others and is in nobody's way. */
  const isEditing = planning || editing || naming;
  const editOpen = isEditing || importing;
  /** A record was to be begun where none can be: it is not, now or later. Why
   * not is said as long as that is so. */
  const [isHeld, setHeld] = useState(false);
  if (isHeld && !planningActionHelp) setHeld(false);
  /** What was open, or being opened, as a new record was sent. */
  const openAtAdd = useRef<string>(undefined);
  /** Begins a new record, in the line above the list: now, or not at all. */
  function begin(ofMap?: RecordRequest) {
    if (planningActionHelp) return setHeld(true);
    // A document that is open stays with the documents.
    const isElsewhere = view === "documents";
    if (isElsewhere) closeSelection();
    setIsNew({
      beside: isElsewhere || ofMap ? undefined : detail?.entity.id,
      ofMap,
      at: moves(),
    });
    // Where a record lies over the list it would lie over the line.
    leaveSelection("records");
    setView("records");
  }
  // Each reload restores the record or document that is open or to be opened
  // when it is done; a newer one supersedes one still restoring, which then
  // does nothing.
  const reloads = useRef(0);
  // The More menu's button: focus goes back to it when naming a version ends.
  /** The newest is being read, to be shown in place of what there is. */
  const [renewing, setRenewing] = useState<false | "again" | "back">(false);
  /** Shows the newest version, with what is open open again. */
  function showNewest(back = false, loadFolder = false) {
    const generation = ++reloads.current;
    setRenewing(back ? "back" : "again");
    void refreshLatest(() => showNewest(back, true), loadFolder)
      .then(async (loaded) => {
        if (!loaded) return;
        const { target, index: at } = loaded;
        // Someone may have opened another since, or closed it.
        const before = wanted(),
          since = reloads.current;
        const goneOn = () => wanted() !== before || since !== reloads.current;
        // An ID that several had can be of one by now, or of none.
        const asked = unclear();
        if (asked && at) {
          const has = await whoHas(at.id, asked.id);
          if (goneOn()) return;
          if (asked === unclear()) {
            if (has === "one") return inspect(asked.id, at, asked.label);
            if (has === "none") cancelSelection();
          }
        }
        const again = target ?? before;
        // One that is there no more says so itself.
        if (again?.kind === "document" && at)
          return openDocument(again.path, again.fragment, at);
        if (again?.kind === "record" && at) {
          const has = again === target ? "one" : await whoHas(at.id, again.id),
            kept = has === "one";
          if (goneOn()) return;
          // A version does not change: the record of it is there already.
          if (kept && again !== target && again.revision === at.id) return;
          if (kept) return inspect(again.id, at, again.label, again !== target);
          // Not gone if a save of one's own is giving it another ID: then the
          // address names that one by the time the save is known.
          await untilKnown();
          const named = readAddress(location.hash)?.record;
          if (goneOn() || (named && named !== again.id)) return;
          // Another came to have its ID: neither has it now, and that is said.
          if (has === "several") {
            closeOpened();
            return inspect(again.id, at, again.label);
          }
        }
        if (target) cancelSelection();
        if (again) closeOpened();
      })
      .catch(failed)
      .finally(() => {
        if (generation === reloads.current) setRenewing(false);
      });
  }
  /** A terminal and an agent name a version by it. */
  function copyVersionId() {
    const { id } = index!;
    navigator.clipboard.writeText(id).then(
      () => setOfVersion({ id, said: "The ID of this version is copied." }),
      () =>
        setOfVersion({
          id,
          said: `It could not be copied. The ID of this version is ${id}`,
        }),
    );
  }
  /** Back from an earlier version. The button for it goes with it. */
  function goToCurrent() {
    moreButton.current?.focus();
    showNewest(true);
  }
  const reloadFromStore = useEffectEvent(() => showNewest());
  useEffect(() => {
    if (behind && !isEditing && !busy && !overviewPending) reloadFromStore();
  }, [
    behind,
    answeredAt,
    isEditing,
    busy,
    overviewPending,
    planningChange.count,
  ]);
  // A repair that brings back the very same design changes no revision.
  const readAgain = useEffectEvent(() => {
    if (overviewUnread() && !editOpen && !busy) readPlanAgain();
  });
  useEffect(() => readAgain(), [planningChange.count]);
  // Another screen's ask (a record, or the Overview's tab) is about the
  // current architecture: a historical revision on show gives way to it.
  const toHead = useEffectEvent(() => {
    if (!atHead) void load().catch(failed);
  });
  // From the plan to its documents and back one stays in another line of it.
  const toView = useEffectEvent(() => {
    if (!openView?.line || openView.line !== index?.id) toHead();
  });
  useEffect(() => {
    if (openRecord) toHead();
  }, [openRecord]);
  useEffect(() => {
    if (openView) toView();
  }, [openView]);
  const otherLine = displayedBranch?.id ?? "";
  useEffect(() => onOtherLine(otherLine), [onOtherLine, otherLine]);
  // A record another screen asked for: shown once the current records are
  // loaded and no edit is open: going there closes that and keeps its draft.
  const [recordAsk, setRecordAsk] = useState(0);
  // A graph save returns to the graph before this view finishes refreshing.
  // The next edit waits for that revision. Only an existing edit takes priority.
  const blockedByEdit = editOpen || !!draft.restored;
  const graphDue = !!openRecord?.action && openRecord.count !== graphAsk;
  const shownNotice =
    graphDue && (busy || hasMoved || overviewPending) && !blockedByEdit
      ? "The line for it opens once the plan is read again…"
      : isHeld
        ? planningActionHelp
        : ofVersion
          ? ofVersion.said
          : notice;
  useGraphEditor(
    openRecord,
    atHead &&
      !hasMoved &&
      overviewLoaded &&
      !overviewPending &&
      !busy &&
      draft.ready
      ? (indexId ?? "")
      : undefined,
    blockedByEdit,
    (request, { words, kind, parent }) => {
      setNotice("");
      setGraphAsk(request.count);
      const isOfMap = request.action !== "add";
      if (words || isOfMap) beginNewDraft(words, kind, { parent });
      begin(isOfMap ? request : undefined);
    },
    setError,
    (request) => {
      setGraphAsk(request.count);
      if (planningActionHelp) setHeld(true);
    },
  );
  const showAsked = useEffectEvent(() => {
    if (
      !openRecord ||
      openRecord.action ||
      openRecord.count === recordAsk ||
      !index
    )
      return;
    clearRecordFilters();
    setRecordAsk(openRecord.count);
    setView("records");
    void inspect(openRecord.id, index);
  });
  useEffect(() => {
    if (isEditing || !atHead) return;
    let live = true;
    void Promise.resolve().then(() => live && showAsked());
    return () => {
      live = false;
    };
  }, [openRecord, index, isEditing, atHead]);
  // A view another screen asked for. With filters it starts afresh, once no
  // edit is open: going there closes that and keeps its draft; without, it is shown as it was left, as by its own tab.
  const [viewAsk, setViewAsk] = useState(0);
  const viewDue = !!openView && openView.count !== viewAsk;
  if (viewDue && (!openView.filter || !isEditing)) {
    setViewAsk(openView.count);
    const { view: asked, filter } = openView;
    // Next, Attention and Built are filters of the one list.
    const list = planListViews.find((name) => name === asked);
    if (filter || list) {
      if (asked === "documents") {
        setQuery("");
      } else setFilters({ ...everyRecord, view: list ?? "all", ...filter });
      hideOpened();
    } else if (window.matchMedia("(max-width: 1100px)").matches) {
      // Where it has the page it is left with it, at once: a stop between,
      // of the one place with what the other showed, is none to come back to.
      hideOpened();
    }
    setView(list ? "records" : asked);
  }
  function leaveSelection(next: string) {
    if (window.matchMedia("(max-width: 1100px)").matches) closeSelection();
    else if (view !== next) cancelSelection();
  }
  const leftForView = useEffectEvent(() => {
    if (openView && !openView.filter) leaveSelection("");
  });
  useEffect(() => {
    if (viewAsk) leftForView();
  }, [viewAsk]);

  // Going back from an editor closes it as Cancel does: its draft is kept.
  const leaveEditors = () => {
    if (planning || editing) draft.keep();
    isFormLeft.current = true;
    setPlanning(false);
    setWritten(undefined);
    setNaming(false);
  };
  // Written where the documents are read, it is left with them.
  const leaveWritten = useEffectEvent(() => {
    if (written && index && view !== "documents") leaveEditors();
  });
  useEffect(() => {
    void Promise.resolve().then(leaveWritten);
  }, [view]);
  const returning = useRef(false);
  // Going along the list with a record open is one step, not one for each.
  const following = useRef(false);
  /** What is read beside the talk's list became the chosen one: no step. */
  const isBegun = useRef(false);
  const mine =
    ask?.address.view === "documents" ||
    (ask?.address.view === "plan" && ask.address.show !== "map");
  // Back to the map from the line it opened: what was written waits there.
  const leaveGraphEditor = useEffectEvent(() => {
    if (readAddress(location.hash)?.show !== "map" || !isNew?.ofMap) return;
    leaveNewDraft();
    setIsNew(null);
  });
  useEffect(() => {
    const went = () => leaveGraphEditor();
    window.addEventListener("popstate", went);
    return () => window.removeEventListener("popstate", went);
  }, []);
  // One that is gone keeps its address: Back leads to where one came from.
  const shownDocument = openedDocument ?? (view === "documents" ? gone : null);
  async function showAddress(to: Address, first: boolean, loadFolder = false) {
    // Going back is a change of mind about a record still waiting to open.
    if (!first && openRecord && !openRecord.action)
      setRecordAsk(openRecord.count);
    // An editor that is still open is what its address asks for.
    if (!first && !to.edit) leaveEditors();
    const next = to.view === "documents" ? "documents" : viewOf(to.show);
    setView(next);
    if (next === "records") setFilters(filtersAt(to));
    if (next === "questions") setQuestion(to.question ?? "");
    const isPast = next === "records" && !!to.rev && !!(to.changed || to.time);
    setCameByChange(isPast);
    if (isPast) {
      setHistoryTime(to.time ?? "");
      setChanged(to.changed ?? "");
    }
    if (next === "changes") {
      setHistoryTime(to.time ?? "");
      setChanged(to.changed ?? "");
    }
    if (next === "documents") {
      setQuery(to.q ?? "");
    }
    // What changed is told of the plan of today.
    const rev = next === "changes" ? undefined : to.rev,
      wanted = rev ?? activeRevision;
    const at =
      wanted && index && wanted !== index.id
        ? (await load(rev, loadFolder, () => showAddress(to, false, true)))
            .index
        : index;
    if (!at) return;
    if (to.record) {
      if (detail?.entity.id !== to.record || at !== index)
        await inspect(to.record, at);
    } else if (to.doc) {
      if (
        at !== index ||
        shownDocument?.path !== to.doc ||
        (shownDocument.fragment ?? "") !== (to.at ?? "")
      )
        await openDocument(to.doc, to.at, at);
    } else if (detail || openedDocument || opening || gone) {
      returning.current = true;
      closeSelection();
    }
  }
  const recordDue =
    !!openRecord && !openRecord.action && openRecord.count !== recordAsk;
  // What is open is only read again: it is here, and its address with it.
  const onlyAgain =
    !!opening &&
    !opening.error &&
    (opening.target.kind === "record"
      ? opening.target.id === detail?.entity.id
      : opening.target.path === openedDocument?.path &&
        opening.target.fragment === (openedDocument.fragment ?? ""));
  useArchitectureAddress({
    ask: mine ? ask : undefined,
    visible,
    ready: overviewLoaded && !overviewPending && !busy,
    // Back from an earlier version: said once it is known what stays open.
    settled:
      renewing !== "back" &&
      (!opening || onlyAgain) &&
      !viewDue &&
      !recordDue &&
      !graphDue,
    address: {
      view: view === "documents" ? "documents" : "plan",
      show: showOf(view) ?? "",
      ...(view === "records" ? addressOf(filters) : {}),
      ...(view === "documents" ? { q: query } : {}),
      ...(view === "records" || view === "documents"
        ? {
            record: detail?.entity.id ?? "",
            // A new record is not of the document that was open.
            doc: planning ? "" : (shownDocument?.path ?? ""),
            at: planning ? "" : (shownDocument?.fragment ?? ""),
          }
        : {}),
      ...(isFromHistory ? { changed, time: historyTime || "visit" } : {}),
      ...(view === "changes" ? { time: historyTime, changed } : {}),
      ...(view === "questions" ? { question } : {}),
      rev:
        index && activeRevision && index.id !== activeRevision ? index.id : "",
      edit: planning || editing ? "1" : "",
    },
    apply: (address, first) => void showAddress(address, first).catch(failed),
    onShown: (address) => {
      const along = following.current;
      const how = along ? "done" : isBegun.current ? "same" : undefined;
      following.current = isBegun.current = false;
      onShown(address, undefined, how);
    },
  });
  // Each part of this place starts at its top.
  const workspace = useRef<HTMLElement>(null);
  useLayoutEffect(() => toTop(workspace.current?.closest("main")), [view]);
  const openError = opening?.error;
  const openTarget = opening?.target;
  /** The ID that more than one was given, where that was to be opened. */
  const several = opening?.several;
  /** By its title, where that is on the page: some only have its ID. */
  const openName =
    openTarget?.kind !== "record"
      ? openTarget?.path
      : openTarget.label !== openTarget.id
        ? openTarget.label
        : detail?.entity.id === openTarget.id
          ? detail.entity.name
          : shownRecordId(openTarget.id);
  const planBlocked = !draft.ready || !!draft.restored || planning || editing;
  /** Its own document is on the page, or what is said in its place. */
  const isKeptOpen =
    view === "documents" && !!words.path && shownDocument?.path === words.path;
  /** Words on a document are said with the documents, those on a record in the
   * plan; where there is neither yet, anywhere. */
  const isKeptPlace = ({ kind }: { kind: "document" | "plan" }) =>
    !index || (view === "documents") === (kind === "document");
  const saysWhy = !!words.kept && !isKeptPlace(words.kept);
  const other = draft.elsewhere;
  const isChangedSince =
    atHead &&
    words.from !== undefined &&
    !!openedDocument &&
    openedDocument.text !== words.from;
  const keptLine = words.kept && isKeptPlace(words.kept) && (
    <KeptWords
      waits={words.waits}
      onGoOn={() => words.goOn(isKeptOpen && !gone && isChangedSince)}
      onDiscard={words.discard}
      more={[
        ...(words.path && !words.isNew
          ? [
              {
                label: "Go on as a new document",
                reason: words.waits,
                onSelect: words.asNew,
              },
            ]
          : []),
        { label: "Download it", onSelect: draft.download },
      ]}
    >
      {isKeptOpen
        ? `What you wrote is kept.${
            gone
              ? " The document was removed meanwhile; saving puts it back."
              : isChangedSince
                ? " Somebody changed the document since."
                : ""
          }`
        : `${words.name!.replace(/^./, (first) => first.toUpperCase())} is kept.`}
    </KeptWords>
  );
  /** What was not read yet says so itself. */
  const isAway = !!useContext(StudioAway);
  const isUnread = overviewPending || !!unread || !!draft.restored;
  /** How many parts of the page say that the plan could not be read. */
  const [tellers, setTellers] = useState(0);
  const [onTell] = useState(
    () => (change: 1 | -1) => setTellers((n) => n + change),
  );
  /** Asks for what could not be read, not for the plan of today in its place. */
  function readPlanAgain() {
    setError("");
    const again = unread?.again ?? (() => load(undefined, true));
    void Promise.resolve(again()).catch(failed);
  }
  /** Opens another line of the plan, on its page wherever one was. */
  const openLine = (id: string, loadFolder = false): Promise<void> =>
    load(id, loadFolder, () => openLine(id, true)).then(() =>
      setView("records"),
    );
  const newLine = isNew &&
    view === "records" &&
    !editOpen &&
    (atHead || !index) && (
      <NewLine
        revision={index?.id ?? ""}
        beside={isNew.beside}
        asked={isNew}
        round={planningChange.count}
        onAdd={() => {
          openAtAdd.current = wantedName();
        }}
        onAdded={(id, goesOn) => {
          if (isNew.ofMap && !goesOn) {
            setIsNew(null);
            // Who has gone on by the time of the answer stays where they are.
            const open = wantedName();
            const hasOpened = !!open && open !== openAtAdd.current;
            onGraphEditorClosed(
              isNew.ofMap,
              id,
              hasOpened || moves() !== isNew.at,
            );
            // And keep what they opened there.
            showNewest();
            return;
          }
          // Beside the list it opens; in its place it would take the line away
          // from whoever writes the next.
          const opens =
            goesOn || !window.matchMedia("(max-width: 1100px)").matches;
          if (goesOn) setIsNew(null);
          // The notice of this change reads the plan anew, and would end a
          // read begun here, and with it what opens after it.
          if (!opens) void load().catch(failed);
          else if (index) void inspect(id);
          else void loadAndInspect(id).catch(failed);
        }}
        onOpen={(id) => void inspect(id)}
        onClose={() => {
          cancelSelection();
          setIsNew(null);
          // From the Map one goes back there, and not to an empty place here.
          if (isNew.ofMap) onGraphEditorClosed(isNew.ofMap);
          else setIsBack(true);
        }}
      />
    );
  /** Where a form is open the empty place is not there: its button would do
   * something to that, or nothing. */
  const offers = !editOpen &&
    !newLine && {
      autoFocus: isBack,
      // Nothing is added to an earlier version of the plan.
      past: atHead ? undefined : () => goToCurrent(),
    };
  // Where the documents are listed it stands where they are read.
  const isInPlace = !!index && view === "documents";
  const beingWritten = isInPlace
    ? written
      ? // The path of a new one is still being typed.
        written.isNew
        ? ""
        : written.path
      : saved
    : undefined;
  const documentEditor = written && (
    <DocumentEditor
      written={written}
      title={nameOf(written)}
      changes={hasMoved ? planningChange.count : 0}
      onChange={(change) =>
        setWritten((old) =>
          old?.edit === written.edit ? { ...old, ...change } : old,
        )
      }
      draftStatus={draft.status}
      busy={busy}
      setBusy={setSaving}
      setError={setError}
      onRefused={(reason, isSaidHere) => {
        if (isLeft()) setRefused({ title: written.path, reason });
        else if (!isSaidHere) setError(String(reason));
      }}
      activeRevision={activeRevision}
      onSaved={(saved, revision) => {
        const { path, text, edit } = saved;
        const now = newest.current?.edit === edit ? newest.current.text : text;
        return finishSavedEdit(`${path} is saved.`, undefined, undefined, {
          path,
          // What was written since stays, as a change of what is saved.
          ...(now !== text && {
            rest: {
              path,
              text: now,
              isNew: false,
              edit,
              from: { revision, path, text },
            },
          }),
        });
      }}
      onCancel={leaveEditors}
    />
  );
  const page = (
    <section
      ref={workspace}
      className="architecture-workspace"
      aria-busy={overviewPending}
      data-form={planning || editing ? "" : undefined}
    >
      <ArchitectureViewHeader
        index={index}
        onAsk={onAsk}
        empty={!index && !draft.restored}
        noDocuments={!index || !designDocumentCount}
        activeRevision={activeRevision}
        draft={draft}
        planning={planning}
        editing={editing}
        naming={naming}
        busy={busy}
        planningActionHelp={planningActionHelp}
        saysWhy={saysWhy}
        isNew={!!newLine}
        onNew={() => begin()}
        importing={importing}
        onBring={openBringing}
        addButton={addButton}
        onShowPart={(id) => {
          // On a narrow page the list stands behind what is open.
          if (window.matchMedia("(max-width: 1100px)").matches)
            closeSelection();
          requestAnimationFrame(() => {
            const part = document.getElementById(id);
            if (part instanceof HTMLDetailsElement) part.open = true;
            const name = part?.querySelector("summary");
            name?.focus({ preventScroll: true });
            // As far as it takes: at the end of the list more would move
            // the whole page.
            part?.scrollIntoView({ block: "nearest" });
          });
        }}
        setNaming={setNaming}
        setVersionName={setVersionName}
        moreButton={moreButton}
        view={view}
        setView={(next) =>
          // What changed is told of the plan of today.
          next === "changes" && !atHead ? leavePast(next) : setView(next)
        }
        onCopyId={copyVersionId}
      />
      {planningActionHelp && (
        <p id="planning-action-help" className="sr-only">
          {planningActionHelp}
        </p>
      )}
      {index && index.id !== activeRevision && !visible && (
        <Notice slot="planNotice" level="look" role="status">
          The list and the documents show an earlier version of the plan. This
          is the current one.
        </Notice>
      )}
      {index && index.id !== activeRevision && visible && (
        <PastBand
          revision={index.id}
          saved={selectedRevision?.created}
          branch={displayedBranch?.label}
          isFromHistory={isFromHistory}
          onBack={() => {
            if (isFromHistory) backToChanges();
            else goToCurrent();
          }}
          onTakenBack={showWhatWasTaken}
        />
      )}
      {refused && (
        <Notice
          slot="anywhere"
          level="danger"
          role="alert"
          actions={
            <>
              {!visible && (
                <Button bar onClick={onReturn}>
                  Go to it
                </Button>
              )}
              <Button bar onClick={() => setRefused(null)}>
                Dismiss
              </Button>
            </>
          }
        >
          {isNotKnown(refused.reason)
            ? `“${refused.title}”: ${String(refused.reason)} Its text is kept.`
            : `“${refused.title}” was not saved, its text is kept. ${String(refused.reason)}`}
        </Notice>
      )}
      {privateConflicts.length > 0 && (
        <Notice role="status" label="Private source conflicts">
          The shared design and a private source both hold
          {privateConflicts
            .map((c) => `${c.path} (private source “${c.source}”)`)
            .join(", ")}
          . The shared text is kept; the private text stays in this
          machine&apos;s history. To resolve this, rename the document in the
          private source and import that source again.
        </Notice>
      )}
      {hasMoved && isEditing && !written && (
        <Notice role="status">
          Planning records changed elsewhere (CLI, MCP or another Studio). This
          view refreshes when you close the editor; saving checks your edit
          against the newest records.
        </Notice>
      )}
      {opening && openTarget && !editOpen && (
        <ReadStatus
          placement={opening.above ? "top" : "bottom"}
          label={
            openError === undefined
              ? `Opening ${openTarget.kind} “${openName}”…`
              : several
                ? `${saidId(several)} is there more than once`
                : `Couldn’t open “${openName}”`
          }
          failure={
            several
              ? {
                  reason: "It cannot be opened by its ID alone.",
                  retry: () => {
                    clearRecordFilters({
                      conflicts: true,
                      query: several.slice(several.indexOf(":") + 1),
                    });
                    setView("records");
                  },
                  retryLabel: "Show them",
                  retryWord: "Show them",
                }
              : openError !== undefined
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
      {error && !(tellers && error === unread?.why) && (index || !isAway) && (
        <Notice
          level="danger"
          role="alert"
          actions={
            <>
              <Button bar onClick={readPlanAgain}>
                Load again
              </Button>
            </>
          }
        >
          {error}
        </Notice>
      )}
      {shownNotice && (
        <Notice
          // What someone has to act on is said whole, on a phone too.
          level={isHeld && saysWhy ? "look" : "info"}
          role="status"
          actions={
            isHeld &&
            saysWhy && (
              <>
                <Button bar reason={words.waits} onClick={() => words.goOn()}>
                  Go on with it
                </Button>
                <Button bar reason={words.waits} onClick={words.discard}>
                  Discard
                </Button>
              </>
            )
          }
        >
          {shownNotice}
        </Notice>
      )}
      {recoveryWarning && (
        <Notice
          level="look"
          role="status"
          label="Recovery cleanup warning"
          actions={
            <>
              <Button
                bar
                aria-label="Dismiss recovery note"
                onClick={() => setRecoveryWarning("")}
              >
                Dismiss
              </Button>
            </>
          }
        >
          <strong>Recovery note: </strong>
          {recoveryWarning}
        </Notice>
      )}
      {conflictCount > 0 && (
        <Notice
          level="danger"
          role="alert"
          actions={
            <>
              <Button
                bar
                onClick={() => {
                  clearRecordFilters({ conflicts: true });
                  setView("records");
                }}
              >
                Show them
              </Button>
            </>
          }
        >
          {conflictCount === 1
            ? "1 ID is there more than once, so what names it is not connected."
            : `${conflictCount} IDs are there more than once, so what names them is not connected.`}
        </Notice>
      )}
      {draft.error && (draft.ready || !isAway) && (
        <Notice
          level="danger"
          role="alert"
          actions={
            <>
              <Button bar onClick={draft.download}>
                Download local draft
              </Button>
            </>
          }
        >
          {draft.error}
        </Notice>
      )}
      {/* At what it is of, where that is open; elsewhere above the list. */}
      {!isEditing && !isKeptOpen && keptLine}
      {!isEditing && !words.kept && other && isKeptPlace(other.draft) && (
        <KeptElsewhere
          waits={words.waits}
          onTake={() => {
            // What this tab kept was chosen for another record.
            keepDraftPlace();
            setBusy(true);
            draft
              .takeOver()
              .catch(failed)
              .finally(() => setBusy(false));
          }}
        >
          Another tab keeps{" "}
          {keptName(other.draft, titles).replace("you wrote", "was written")}.
        </KeptElsewhere>
      )}
      {planning && (
        <PlanEditor
          onOpenSource={onOpenSource}
          revision={draftBase}
          entitiesRevision={index?.id ?? draftBase}
          revisions={revisions}
          lookup={lookup}
          initial={planInitial}
          recovered={planRecovered}
          targetRecord={planTarget}
          place={planPlace}
          onPlace={setPlanPlace}
          round={planningChange.count}
          draftStatus={draft.status}
          isRepair={planRecovered || !!detail?.entity.conflictOf}
          busy={busy}
          onSaving={setSaving}
          onRefused={(title, reason) => {
            if (isLeft()) setRefused({ title, reason });
          }}
          onBaseChanged={setDraftBase}
          onCancel={() => {
            draft.keep();
            setPlanning(false);
          }}
          onDraft={(item) => {
            keepDraftPlace(item ? planPlace : undefined);
            draft.persist(
              item && {
                kind: "plan",
                baseRevision: draftBase,
                item,
                ...(planTarget ? { target: planTarget } : {}),
              },
            );
          }}
          onSaved={(id, title) => {
            keepDraftPlace();
            // Asked before the map is shown again, which is a move too.
            const left = isLeft();
            if (planTarget)
              onRecordEdited("plan:" + planTarget.originalId, id, title);
            return finishSavedEdit(
              "Planning record saved in a new revision.",
              id,
              left,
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
      {importing && view === "documents" && (
        <BringDocuments
          bring={bring}
          sources={sources}
          paths={new Set(index?.documents.map(({ path }) => path))}
          busy={busy}
          whyNoWriting={
            draft.ready ? keptFirst || undefined : "Your draft is still read"
          }
          onWrite={(path, text) => {
            bring.close();
            editDocument(path, text, true);
          }}
          onCancel={() => {
            bring.close();
            // Where there are documents, or come now, the bar has what opened
            // it.
            const isInBar = !!designDocumentCount || behind;
            setIsBack(!isInBar);
            if (isInBar) backToAdd();
          }}
        />
      )}
      {!isInPlace && documentEditor}
      <PlanViews
        current={isFromHistory ? "changes" : view}
        waits={questions.count}
        onChoose={(next) => {
          if (next === "map") return onOpenMap();
          if (isFromHistory)
            return next === "changes" ? undefined : leavePast(next);
          leaveSelection(next);
          setView(next);
        }}
      />
      {/* Without a plan there is no list yet to stand above. */}
      {!index && newLine}
      {!index &&
        (overviewPending || error) &&
        (view === "records" || view === "documents") && (
          // The filters come with the plan: their place is kept.
          <Slot name="filter">
            <span className="filter-place" />
          </Slot>
        )}
      {/* They need no plan here: another worktree may have asked them. */}
      {view === "questions" && (
        <QuestionsView
          selected={question}
          onSelect={setQuestion}
          onBegun={(one) => {
            isBegun.current = true;
            setQuestion(one);
          }}
          onLeave={(gone) => setQuestion((now) => (now === gone ? "" : now))}
          round={questions.round}
          onAgain={questions.readAgain}
          onAsk={onAsk}
          onOpenRecord={onOpenPlanRecord}
        />
      )}
      {/* Keep drafts and page positions while inspecting a record. The
              panel's read effects stop while hidden and restart on return. */}
      <Activity
        mode={
          view === "versions" && (index || !isUnread) ? "visible" : "hidden"
        }
      >
        <PlanVersionsPanel
          onOpenRecord={onOpenPlanRecord}
          onOpenCode={onOpenCode}
          changes={planningChange.count}
          changedAt={planningChange.at}
          isYours={isYours}
          onOpenGroup={(group) => {
            setFilters({ ...everyRecord, group });
            setView("records");
          }}
          isCovered={!offers}
          goTo={openView?.at && { at: openView.at, count: openView.count }}
          onChanged={() => {
            void load().catch(failed);
          }}
        />
      </Activity>
      {!index ? (
        view === "questions" || !offers ? null : isUnread ? (
          <ArchitectureViewUnread
            what={view === "documents" ? "the documents" : "the plan"}
            overviewPending={overviewPending}
          />
        ) : view === "versions" ? null : view === "documents" ? (
          <NoDocuments {...offers} disabled={busy} onClick={openBringing} />
        ) : (
          <NoRecords
            {...offers}
            look="primary"
            disabled={!!planningActionHelp}
            title={planningActionHelp || undefined}
            onClick={() => begin()}
          />
        )
      ) : (
        <>
          {/* The planning overview belongs to the record and document views,
              the stored-revision picker to the views that read a stored
              revision; Plan versions has its own and starts under the tabs. */}
          {view !== "versions" && view !== "questions" && (
            <BranchReview
              branches={revisionSummary.branches}
              isOnBranch={!!displayedBranch}
              onOpen={(id) => void openLine(id).catch(failed)}
            />
          )}
          {view === "records" && displayedBranch && (
            <BranchPage
              key={displayedBranch.id}
              branch={displayedBranch}
              round={planningChange.count}
              onChanged={() => load(displayedBranch.id)}
              onTaken={showWhatWasTaken}
            />
          )}
          {view === "versions" || view === "questions" ? null : view ===
            "changes" ? (
            <PlanHistory
              time={historyTime}
              round={planningChange.count}
              you={questions.list.value?.readAs ?? null}
              active={activeRevision}
              onTime={setHistoryTime}
              chosen={changed}
              onChoose={setChanged}
              taken={taken}
            />
          ) : (
            <Browser
              shared={{
                selected:
                  beingWritten ?? detail?.entity.id ?? shownDocument?.path,
                wentBack: () => {
                  const back = returning.current;
                  returning.current = false;
                  return back;
                },
              }}
              records={
                view === "records" && {
                  revision: index.id,
                  past: !atHead,
                  isOther: !!displayedBranch,
                  filters,
                  onFilter: (change) =>
                    setFilters((old) => ({ ...old, ...change })),
                  kindCounts: summary?.kinds ?? {},
                  changes: planningChange.count,
                  onOpen: (id, label) => void inspect(id, index, label),
                  onFollow: (id, label) => {
                    following.current = true;
                    void inspect(id, index, label);
                  },
                  onClose: () => {
                    returning.current = true;
                    closeSelection();
                  },
                  onReturnToMap: fromMap ? onReturnToDesign : undefined,
                  isYours,
                  yours: questions.list.value
                    ? questions.list.value.yours?.flatMap((one) =>
                        one.isFeedback ? [] : one.question,
                      )
                    : questions.list.error
                      ? undefined
                      : null,
                  saidWaits,
                  questionsOn,
                  above: newLine,
                  offers: offers && { ...offers, onClick: () => begin() },
                }
              }
              documents={{
                of: versionOf,
                titles,
                beginnings: names?.beginnings ?? noTitles,
                past: !atHead,
                changes: planningChange.count,
                isYours,
                onOpenRecord: onOpenPlanRecord,
                onBack: () => {
                  leaveEditors();
                  closeSelection();
                },
                offers: offers && {
                  ...offers,
                  disabled: busy,
                  reason: keptFirst || undefined,
                  onClick: openBringing,
                },
                index,
                query,
                setQuery,
                clearFilters: () => {
                  closeSelection();
                  setQuery("");
                },
                visibleCount,
                setVisibleCount,
                planningDocuments: summary?.planningDocuments,
                localDocuments,
                workspaceFileLimit,
                setWorkspaceFileLimit,
                openDocument: (path) => {
                  if (editing) leaveEditors();
                  return openDocument(path);
                },
                end: (
                  <ArchitectureViewOverview
                    index={index}
                    summary={summary}
                    designDocumentCount={designDocumentCount}
                    browse={(kind) => {
                      clearRecordFilters({ kind });
                      setView("records");
                    }}
                    setView={setView}
                    inspect={inspect}
                  />
                ),
              }}
            >
              {(row, offers) =>
                isInPlace && documentEditor ? (
                  <div className="architecture-detail">{documentEditor}</div>
                ) : (
                  <ArchitectureViewDetail
                    offers={offers}
                    revisions={revisions}
                    past={!atHead}
                    began={
                      detail?.revision === activeRevision ? activeSince : 0
                    }
                    onAnswer={() => setAnsweredAt(nextMoment())}
                    rowStatus={row?.status}
                    drifted={!!row?.trouble?.drift}
                    onReturnToDesign={onReturnToDesign}
                    index={index}
                    view={view}
                    detail={detail}
                    openedDocument={openedDocument}
                    gone={
                      gone && (
                        <GoneDocument
                          gone={gone}
                          kept={isKeptOpen && keptLine}
                          onShow={() => void loadDocument(gone).catch(failed)}
                          onList={() => {
                            returning.current = true;
                            closeSelection();
                          }}
                        />
                      )
                    }
                    reading={!!renewing || (!!opening && !opening.error)}
                    titles={titles}
                    documentQuery={view === "documents" ? query : ""}
                    byId={byId}
                    namesDue={lookup.waits}
                    need={lookup.need}
                    impactCount={impactCount}
                    setImpactCount={setImpactCount}
                    inspect={inspect}
                    openDocument={openDocument}
                    onOpenSource={onOpenSource}
                    onOpenCode={onOpenCode}
                    planningChanges={planningChange.count}
                    planBlocked={planBlocked}
                    isSaving={busy}
                    editWaits={
                      busy
                        ? "Saving…"
                        : words.kept && !isKeptOpen
                          ? keptFirst
                          : (planBlocked && !isKeptOpen) || naming
                            ? "Finish or close what is open first."
                            : undefined
                    }
                    startPlanning={startPlanning}
                    onPropose={({ id, key, owner }) => {
                      // Refused, it leaves no words for the next one.
                      if (planningActionHelp) return begin();
                      beginNewDraft(`Change ${key}`, "decision", {
                        changes: { id, name: key, owner, revision: index.id },
                      });
                      begin();
                    }}
                    kept={isKeptOpen && keptLine}
                    editDocument={
                      isKeptOpen
                        ? () => words.goOn(isChangedSince)
                        : editDocument
                    }
                    isYours={isYours}
                    you={questions.list.value?.readAs ?? null}
                    said={{ waits: saidWaits, round: questions.saidRound }}
                    onSay={onAsk}
                    onRecordRemoved={(id) => {
                      closeSelection();
                      setError("");
                      setNotice(
                        `Deleted planning record ${shownRecordId(id)} in a new revision; earlier revisions keep it.`,
                      );
                      void load().catch(failed);
                    }}
                  />
                )
              }
            </Browser>
          )}
        </>
      )}
    </section>
  );
  return (
    <PlanUnread
      value={{ unread: unread && { ...unread, again: readPlanAgain }, onTell }}
    >
      {page}
    </PlanUnread>
  );
}

type Common = Pick<
  ComponentProps<typeof PlanRecords>,
  "selected" | "wentBack" | "children"
>;
/** The list of records or of documents, with what is open beside it. */
function Browser({
  shared,
  records,
  documents,
  children,
}: {
  shared: Omit<Common, "children">;
  records: Omit<ComponentProps<typeof PlanRecords>, keyof Common> | false;
  documents: Omit<ComponentProps<typeof ArchitectureViewBrowser>, keyof Common>;
  children: Common["children"];
}) {
  return records ? (
    <PlanRecords {...shared} {...records}>
      {children}
    </PlanRecords>
  ) : (
    <ArchitectureViewBrowser {...shared} {...documents}>
      {children(undefined, { owners: [], groups: [], parents: [] })}
    </ArchitectureViewBrowser>
  );
}
