// SPDX-License-Identifier: MIT
// Studio entry point. App owns the workspace state shared by the source pane,
// the analysis pane, the notices and the dialogs, and wires their actions;
// each responsibility lives in its own component or hook.
import "./theme.css";
import "./ui/base.css";
import "./schema-config";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { createRoot } from "react-dom/client";
import { scenario } from "../../src/shared/config";
import { parseIntegerJson } from "../../src/shared/integer-json";
import { sourceFileName } from "../../src/shared/identity-values";
import type {
  RunRequest,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { editorOffsets } from "../../src/studio/editor-offsets";
import type { RecoveryView } from "../../src/studio/recovery";
import { mergeRun } from "../../src/studio/state";
import { AnalysisPane } from "./AnalysisPane";
import { api, run as readRun } from "./api";
import {
  absolutePath,
  basename,
  callGraph,
  object,
  reachableOperations,
  relativePath,
  scenarioLimits,
} from "./app-helpers";
import { WorkArea } from "./WorkArea";
import {
  ArchitectureWorkspace,
  fetchAhead,
  SourcePane,
} from "./WorkspaceViews";
import { CodeGraphView } from "./CodeGraphView";
import { MapView } from "./map/MapView";
import { DiskConflictDialog } from "./DiskConflictDialog";
import { FileExplorer } from "./FileExplorer";
import { NoDesigns, NoSuchDesign } from "./NoDesigns";
import { Awaited } from "./ui/Awaited";
import { Home } from "./home/Home";
import { FormDialogs } from "./FormDialogs";
import { ProjectSetup } from "./ProjectSetup";
import type { RecipeDraft } from "./RecipeForm";
import { useReportImport } from "./useReportImport";
import { changedSince, runContext } from "./run-context";
import {
  runNavigation,
  type SourceRange,
  useRunSelection,
  useShownRun,
} from "./run-navigation";
import { ScenarioDialog } from "./ScenarioDialog";
import { useLastPlan } from "./useLastPlan";
import { LastPlanNotice, NoPlanToShow } from "./LastPlan";
import { SavingWaits } from "./SaveButton";
import { TwoVersions } from "./two-versions/TwoVersions";
import { useDesignWaiting } from "./two-versions/useDesignWaiting";
import { useDesignsSides } from "./useDesignsSides";
import { StatusBar } from "./StatusBar";
import { RunMark, useRunSaid, type NotStarted } from "./RunMark";
import { IsYoursHere } from "./plan/is-yours";
import { Shell } from "./Shell";
import { ShownSlots, Slot } from "./Slots";
import { saidByOthers } from "./design-words";
import type { MenuAction } from "./ui/Menu";
import { footSigns, placeNames } from "./Rail";
import { GuideDialog } from "./GuideDialog";
import { EditorPlace } from "./own-editor";
import { ConnectAgent } from "./agents/ConnectAgent";
import { KeysDialog, SettingsDialog } from "./StudioDialogs";
import { HistorySpaceDialog } from "./HistorySpaceDialog";
import { readAddress } from "./address";
import { browsed } from "./useAddress";
import { SayPanel, type Saying } from "./questions/SayPanel";
import {
  aboutHere,
  symbolHere,
  type AskedAbout,
} from "./questions/asked-about";
import { useYourName } from "./questions/your-name";
import { NewWaiting } from "./questions/NewWaiting";
import { useNewWaiting } from "./questions/useNewWaiting";
import { useQuestionsWaiting } from "./questions/useQuestionsWaiting";
import { usePlaces } from "./usePlaces";
import { designFileRow } from "./search/found-rows";
import { SearchEverywhere } from "./search/SearchEverywhere";
import { useDesignsAddress } from "./useDesignsAddress";
import { useScrollMemory } from "./useScrollMemory";
import { usePhone } from "./useCompactArchitecture";
import { useDeclarationForms } from "./useDeclarationForms";
import { useDialogFocus } from "./useDialogFocus";
import { useAppliedFocusReturn, useBlockSaveShortcut } from "./useEditorFocus";
import { useFormDrafts } from "./useFormDrafts";
import { useAnalysisSelection } from "./useAnalysisSelection";
import { settingsOf, useScenarioSettings } from "./useScenarioSettings";
import { useSymbolNavigation } from "./symbol-navigation";
import { useInterfaceForm } from "./useInterfaceForm";
import { ReferencesDialog } from "./ReferencesDialog";
import { useRecovery } from "./useRecovery";
import { useScaffold } from "./useScaffold";
import { useSourceFiles } from "./useSourceFiles";
import { useTypeCatalogue } from "./useTypeCatalogue";
import { useTypeForm } from "./useTypeForm";
import { useWorkspaceSession } from "./useWorkspaceSession";
import { RecoveryReviewDialog } from "./WorkspaceDialogs";
import { WorkspaceNotices } from "./WorkspaceNotices";
import {
  useRunCancellation,
  useRunScopes,
  WorkspaceToolbar,
} from "./WorkspaceToolbar";
import "./style.css";
import { Button } from "./ui/Button";
import { Notice } from "./ui/Notice";
import { ActionGroup } from "./ui/Sheet";
import { session } from "./session";
import { NoSession } from "./NoSession";
import { tellDone } from "./ui/undo";
import { UndoLine } from "./ui/UndoLine";
import { LeftOut } from "./LeftOut";
import { useLeftOut } from "./useLeftOut";
import { isDialogHeld } from "./ui/useStaysOpen";
import { useCheckAsIEdit } from "./useCheckAsIEdit";
import { useChanged } from "./useChanged";

/** Counts the panels in which something was said. */
let panels = 0;

function App() {
  const [tryOpen, setTryOpen] = useState(false);
  const [triesAsked, setTriesAsked] = useState(0);
  const [askedRange, setAskedRange] = useState<{
    file: string;
    key: string;
  } | null>(null);
  const places = usePlaces();
  const { ask, shown } = places;
  const phone = usePhone();
  const editorOpen = shown === "designs";
  const main = useRef<HTMLElement>(null);
  useScrollMemory(main, ask, shown);
  const [codeChanges, setCodeChanges] = useState(0);
  const lastCompletedIndex = useRef<number | undefined>(undefined);
  const [keysOpen, setKeysOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState<boolean | "editor">(
    false,
  );
  const [historySpace, setHistorySpace] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [architectureRefresh, setArchitectureRefresh] = useState(0);
  // Each planning store change, with the head revision it reported and
  // when it was received (a read started later sees it).
  // The design whose line in the list has the focus next.
  const [listFocus, setListFocus] = useState<{ file: string; count: number }>();
  const [planningChange, setPlanningChange] = useState({
    count: 0,
    revision: null as string | null,
    at: 0,
  });
  const runSelection = useRunSelection();
  const { choice, setSelectedRun, showResultOf, beginRun } = runSelection;
  const [runs, setRuns] = useState<StudioRun[]>([]),
    [frozen, setFrozen] = useState(false),
    [range, setRangeState] = useState<SourceRange | null>(null),
    [preferred, setPreferred] = useState({ file: "", name: "" }),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [recoveryNotice, setRecoveryNotice] = useState(""),
    [recoveryReview, setRecoveryReview] = useState<RecoveryView | null>(null),
    [copyPath, setCopyPath] = useState(""),
    /** The last check that was asked for, and whether it was shown. */
    [asked, setAsked] = useState<{ id: string; isShown: boolean }>(),
    [help, setHelp] = useState(false),
    [connectHelp, setConnectHelp] = useState(false),
    [newFile, setNewFile] = useState(false),
    [recipeDraft, setRecipeDraft] = useState<RecipeDraft | null>(null),
    [appliedFocus, setAppliedFocus] = useState<{
      file: string;
      text: string;
      name?: string | undefined;
    } | null>(null),
    [editorCursor, setEditorCursor] = useState(0),
    [snapshotCursor, setSnapshotCursor] = useState(0),
    [referenceSymbol, setReferenceSymbol] = useState<SymbolView | null>(null);
  // What is said of a run, its places in the text and the text itself are all
  // of `current`, also while the chosen one goes on.
  const { chosen, current, isBefore, isHeld } = useShownRun(
    runs,
    runSelection,
    frozen,
  );
  const report = current?.report ?? null;
  const sides = useDesignsSides(editorOpen);
  const { side, form: editorMode, ask: askPlace } = sides;
  /** Where the steps say how the design stands, while the results are shut. */
  const [standsAt, setStandsAt] = useState<HTMLElement | null>(null);
  /** To a place in the text; one the text only goes along to asks for none. */
  const setRange = useCallback(
    (next: SetStateAction<SourceRange | null>) => {
      if (next && typeof next !== "function" && !next.isAlong) askPlace("line");
      setRangeState(next);
    },
    [askPlace],
  );
  const selection = useAnalysisSelection(current?.id, editorOpen, sides);
  const { tab, resetFindingFilters } = selection;
  const scenarioState = useScenarioSettings();
  const { settings, setSettings, settingsOpen, closeScenario } = scenarioState;
  const drafts = useFormDrafts();
  const {
    newDesign,
    setNewDesign,
    interfaceDraft,
    setInterfaceDraft,
    typeDraft,
    declarationDraft,
    operationDraft,
    rangeDrafts,
    setRangeDrafts,
  } = drafts;
  const [clientId] = useState(() => crypto.randomUUID());
  const lastRunRequest = useRef("");
  // Runs asked for: the first event can come before the reply that selects it.
  const [starting, setStarting] = useState(0);
  /** Checks someone asked for that Studio has not answered to yet. */
  const [awaited, setAwaited] = useState(0);
  /** The check that could not be started last, until another one is. */
  const [notStarted, setNotStarted] = useState<NotStarted | null>(null);
  const setEntry = useCallback((name: string, file = "") => {
    setPreferred({ file, name });
  }, []);
  const source = useSourceFiles({
    frozen,
    setFrozen,
    setRange,
    setEntry,
    setSettings,
    setNotice,
    setError,
    setAppliedFocus,
    report,
    onOpen: showResultOf,
    runCheck,
  });
  const {
    project,
    setProject,
    buffers,
    file,
    sourcePath,
    checkedText,
    revision,
    diskConflict,
    setDiskConflict,
    bufferBases,
    revisionRef,
    buffersRef,
    fileRef,
    edit,
    openFile,
    jump,
    save,
    reloadFile,
    dirty,
  } = source;
  const scaffold = useScaffold(chosen, setError, setNotice);
  const root = project?.root;
  const projectName = project
    ? (project.workspace?.name ?? basename(project.root))
    : "";
  const absolute = (name: string) => absolutePath(root, name);
  const relative = (name: string) => relativePath(root, name);
  const { onSnapshotJump, ...navigation } = runNavigation(
    runs,
    { runId: current?.id ?? "", file, frozen },
    range,
    selection,
    askPlace,
    relative,
    (view, location) => {
      setSelectedRun(view.runId);
      source.navigateToFile(view.file);
      setFrozen(view.frozen);
      setRange(location);
    },
  );
  const jumpToSource = onSnapshotJump ?? jump;
  const symbols = useMemo(() => current?.symbols ?? [], [current?.symbols]);
  // A run names its declarations only once it has read them. Until then, and
  // when it is replaced or cancelled before, the file's last finished run
  // does, so that the run controls keep still.
  const declared =
    (current &&
      current.status !== "completed" &&
      !symbols.length &&
      runs.find(
        (r) =>
          r.status === "completed" &&
          r.request.clientId !== "imported" &&
          r.symbols.some((s) => s.span.file === sourcePath),
      )?.symbols) ||
    symbols;
  const entries = useMemo(
    () =>
      declared.filter(
        (s) =>
          (s.kind === "machine" || s.kind === "flow") &&
          s.span.file === sourcePath,
      ),
    [declared, sourcePath],
  );
  // Never transfer an explicit choice's scope to a different entry if the
  // declaration disappears. A jump to another file already clears the scope.
  const { entry, selectedEntry } = useMemo(() => {
    const entry =
      preferred.name &&
      (preferred.file === file ||
        entries.some((e) => e.name === preferred.name))
        ? preferred.name
        : (entries[0]?.name ?? "");
    return { entry, selectedEntry: entries.find((s) => s.name === entry) };
  }, [entries, preferred, file]);
  const scopes = useRunScopes(
    file,
    selectedEntry,
    project?.config.scenarios,
    !!scenarioState.choice || settings.scope !== "{}",
  );
  const chooseEntry = useCallback(
    (name: string) => {
      setEntry(name, file);
      setSettings((old) => ({ ...old, scope: "{}" }));
    },
    [file, setEntry, setSettings],
  );
  const snapshotFiles = report?.snapshot.files;
  const value = frozen
    ? (checkedText ?? "")
    : (buffers[file] ?? source.diskFile?.text ?? "");
  // An external report has its own locations and no local entry list.
  // Following its findings must not move the editor's recovery position.
  const external = file !== source.recoveryFile;
  const cursor = external ? snapshotCursor : editorCursor;
  const editorChoice =
    preferred.file === source.recoveryFile ? preferred.name : "";
  const recoveryPayload = {
    drafts: source.unsavedDrafts,
    context: {
      file: source.recoveryFile,
      entry: external ? editorChoice : entry,
      tab,
      editorMode,
      settings,
      cursor: editorCursor,
      selectedRun: chosen?.id === choice.run ? choice.run : "",
      frozen,
      interfaceDraft,
      typeDraft,
      declarationDraft,
      operationDraft,
      rangeDrafts,
      newDesign,
    },
  };
  const recovery = useRecovery(project, recoveryPayload);
  const hasUnsavedWork = !!recoveryPayload.drafts.length || drafts.unfinished;
  const historical =
    !!current &&
    (current.request.clientId !== clientId ||
      current.request.revision !== revision);
  const changedNow = project?.known.changed;
  const evidence = useMemo(
    () =>
      runContext(
        current,
        root,
        buffers,
        clientId,
        historical,
        current ? changedNow?.[current.id] : undefined,
      ),
    [current, root, buffers, clientId, historical, changedNow],
  );
  const active = runs.find((r) => r.status === "running");
  // A different tab can start a run while this one keeps its selected report.
  const otherRun =
    active &&
    !(starting && active.request.clientId === clientId) &&
    (active.id !== chosen?.id || active.request.file !== file)
      ? active
      : undefined;
  // One that nobody pressed for is told where nothing else is to be seen: beside
  // a result its word would come and go while one types.
  const isStarting = !active && (awaited > 0 || (starting > 0 && !current));
  /** What another file's check found in this one: that of the result shown, if a
   * finding of it leads here, or what is known where this has none. */
  const metHere =
      current &&
      current.request.clientId !== "imported" &&
      current.request.file !== file
        ? [
            ...(current.report?.diagnostics ?? []),
            ...(current.report?.consumers?.diagnostics ?? []),
          ].filter(({ span }) => relative(span.file) === file)
        : [],
    metByOthers = metHere.length
      ? {
          by: [current!.request.file],
          findings: metHere.length,
          faults: metHere.filter(({ severity }) => severity === "error").length,
          run: current!.id,
        }
      : current
        ? undefined
        : project?.known.designs.find((one) => one.file === file),
    metIn = metByOthers && runs.find(({ id }) => id === metByOthers.run),
    // What is known without the run itself is of the file as it is on disk.
    saidOfIt = saidByOthers(
      metByOthers,
      metIn?.report
        ? changedSince(metIn, root, buffers, changedNow?.[metIn.id]).has(file)
        : dirty,
    ),
    byOthers =
      metByOthers?.by && saidOfIt
        ? {
            words: saidOfIt,
            onShow: () => {
              const kept = runs.find(({ id }) => id === metByOthers.run),
                found = [
                  ...(kept?.report?.diagnostics ?? []),
                  ...(kept?.report?.consumers?.diagnostics ?? []),
                ].find(({ span }) => relative(span.file) === file);
              // Where that check is no longer here, its file is opened.
              if (!kept || !found) return void openFile(metByOthers.by![0]!);
              const { file: read, start, end } = found.span,
                text = kept.report?.snapshot.files.find(
                  (one) => one.file === read,
                )?.text;
              setSelectedRun(kept.id);
              setFrozen(text !== buffers[file]);
              setRange({ start, end, focus: true, finding: found.span });
            },
          }
        : undefined;
  const cancellation = useRunCancellation(active, clientId);
  const outgoingCalls = useMemo(() => callGraph(report), [report]);
  const scenarioOperations = useMemo(
    () => reachableOperations(symbols, outgoingCalls, selectedEntry?.id),
    [symbols, outgoingCalls, selectedEntry?.id],
  );
  // An import can list a path more than once. Only look for other copies
  // when the buffer differs from the first, and reuse them across edits.
  const differs = checkedText !== undefined && checkedText !== value;
  const copies = useMemo(
    () =>
      differs ? snapshotFiles?.filter((s) => s.file === sourcePath) : undefined,
    [differs, snapshotFiles, sourcePath],
  );
  const checkedCurrent =
    checkedText === value || !!copies?.some((s) => s.text === value);
  const offsets = useMemo(() => editorOffsets(value), [value]);
  const { authoringSymbol, symbolAt, navigate } = useSymbolNavigation({
    symbols,
    path: sourcePath,
    value,
    sourceOffset: offsets.source,
    cursor,
    selectedEntry,
    resolved: !(historical && !frozen),
    onJump: jumpToSource,
    onReferences: setReferenceSymbol,
    onUnresolved: setNotice,
  });
  async function runCheck(
    kind: "check" | "simulate" | "verify" = "check",
    target = fileRef.current,
    checks?: Pick<RunRequest, "cover" | "deadlockFree">,
  ) {
    showResultOf(target);
    const isLatest = beginRun();
    setStarting((n) => n + 1);
    setError("");
    setNotice("");
    setNotStarted(null);
    setFrozen(false);
    setRange(null);
    try {
      const local = kind === "check";
      if (!local && !selectedEntry)
        throw Error("Select an available flow or machine before running.");
      const request = {
        clientId,
        revision: revisionRef.current,
        buffers: source.runBuffers(),
        kind,
        ...checks,
        ...scenario({
          file: target,
          entry: entry || "local",
          ...(local
            ? { seed: "42", maxSteps: 12, maxSamples: 1000 }
            : scenarioLimits(settings)),
          scope: local ? {} : parseIntegerJson(settings.scope),
        }),
        entry: local ? entry : (selectedEntry?.id ?? entry),
      };
      lastRunRequest.current = target + ":" + request.revision;
      const created = readRun(await api("run", request));
      if (isLatest()) setSelectedRun(created.id);
      setRuns((old) => mergeRun(old, created));
      return created;
    } catch (e) {
      if (isLatest()) {
        setError(String(e));
        setNotStarted({ kind, checks, file: target, reason: String(e) });
      }
    } finally {
      setStarting((n) => n - 1);
    }
  }
  function openTry() {
    setTryOpen(true);
    setTriesAsked((n) => n + 1);
    askPlace({ view: "try" });
  }
  /** A check someone waits for: what it finds is shown at once. */
  async function checkNow(...request: Parameters<typeof runCheck>) {
    setAwaited((n) => n + 1);
    const run = await runCheck(...request);
    setAwaited((n) => n - 1);
    if (run) setAsked({ id: run.id, isShown: false });
  }
  const isAsked = !!current && current.id === asked?.id;
  if (isAsked && !asked.isShown && current.report) {
    setAsked({ ...asked, isShown: true });
    // A fault is never behind another view. Beside the text it is told at its
    // line, and the view that is open stays. What a behaviour run found is
    // looked at in its own.
    if (
      (sides.isOneSided || sides.form !== "text") &&
      current.request.kind === "check" &&
      selection.tab !== "findings" &&
      current.report.diagnostics.some(({ severity }) => severity === "error")
    ) {
      resetFindingFilters();
      askPlace({ behind: { view: "findings" } });
    }
  }
  const { projectTypes, typeCatalogue } = useTypeCatalogue(
    newFile,
    current,
    file,
    root,
  );
  function openNewDesign() {
    setNewFile(true);
    if (file && !active) void runCheck();
  }
  const declarationForms = useDeclarationForms({
    declarationDraft,
    operationDraft,
    symbols,
    relative,
    fileRef,
    runCheck,
    openFile,
    setError,
    setNotice,
  });
  const typeForm = useTypeForm({
    typeDraft,
    file,
    symbols,
    runs,
    relative,
    runCheck,
    setNotice,
    setError,
  });
  const interfaceForm = useInterfaceForm({
    interfaceDraft,
    setInterfaceDraft,
    runs,
    root,
    relative,
    runCheck,
    authoringSymbol,
    setError,
  });
  /** The plan is the same, and what it rests on is not. */
  const readPlanAgain = () =>
    setPlanningChange((old) => ({
      ...old,
      count: old.count + 1,
      at: performance.now(),
    }));
  // The job reply and the workspace notification can arrive in either order.
  // A reconnect or an unfinished run always refreshes and breaks the match.
  function observeCode(completedRevision?: number) {
    if (
      completedRevision !== undefined &&
      completedRevision === lastCompletedIndex.current
    )
      return;
    lastCompletedIndex.current = completedRevision;
    setCodeChanges((count) => count + 1);
    readPlanAgain();
  }
  const {
    connected,
    message: connectionMessage,
    detail: connectionDetail,
    away,
    retry: retryConnection,
    enter: startAnew,
    recordChanges,
  } = useWorkspaceSession({
    source,
    workspaceViewChosen: places.chosen,
    setRuns,
    setRecoveryNotice,
    setSelectedRun,
    showResultOf,
    setFrozen,
    showArchitecture: () => places.openRecords("records"),
    restoreContext: (context) => {
      setEntry(context.entry, context.file);
      askPlace({
        was: { view: context.tab, form: context.editorMode ?? "text" },
      });
      setSettings(context.settings);
      setEditorCursor(context.cursor ?? 0);
      drafts.restore(context);
    },
    runCheck,
    observeExternal: recovery.observeExternal,
    observePlanning: (revision) =>
      setPlanningChange((old) => ({
        count: old.count + 1,
        revision,
        at: performance.now(),
      })),
    observeCode,
    observeDesigns: readPlanAgain,
  });
  const checkAsIEdit = useCheckAsIEdit({
    revision,
    unchecked: () => {
      const target = fileRef.current;
      const key = target + ":" + revisionRef.current;
      return !frozen && target && key !== lastRunRequest.current ? key : null;
    },
    check: () => void runCheck(),
  });
  const {
    projectButton,
    reportInput,
    onImport,
    previousInput,
    message: importMessage,
    importPreviousButton,
  } = useReportImport(
    root,
    current?.id,
    selection.baseline,
    (run, previous) => {
      if (previous && current) {
        setRuns((old) => {
          const next = mergeRun(old, run);
          // Keep the selected run even when it was last in a full history.
          const selected = old.find((item) => item.id === current.id);
          if (selected && !next.includes(selected))
            next[next.length - 1] = selected;
          return next;
        });
        setSelectedRun(current.id);
        selection.setBaseline(run.id);
        return;
      }
      setRuns((old) => mergeRun(old, run));
      setSelectedRun(run.id);
      setFrozen(true);
      source.navigateToFile(run.request.file);
      setRange(null);
      setError("");
      resetFindingFilters();
      askPlace({ view: "findings" });
    },
  );
  async function createRecipe(draft: RecipeDraft) {
    const path = sourceFileName(draft.path);
    draft = {
      ...draft,
      source: await source.createSourceFile(path, draft.source),
    };
    setEntry("");
    setSettings((old) => ({ ...old, scope: "{}" }));
    setRange(null);
    setFrozen(false);
    resetFindingFilters();
    setRecipeDraft({ ...draft, path });
    // What to do next stands beside it, where there is room.
    askPlace(sides.isOneSided ? "new-design" : { view: "next" });
    setNewFile(false);
    setNewDesign(null);
    checkAsIEdit.turnOn();
    await runCheck("check", path);
  }
  /** The line for a new record, above the list. */
  const beginRecord = () => places.requestRecord({ action: "add", title: "" });
  const { refused, asks, isLater, noPlan } = useLastPlan(
    planningChange.count,
    () =>
      setPlanningChange((old) => ({
        ...old,
        count: old.count + 1,
        at: performance.now(),
      })),
  );
  /** Whether whoever looks is the one to answer a question. */
  const isYours = (one: string) =>
    !!waitingQuestions.list.value?.yours?.some(
      ({ question }) => question === one,
    );
  const waitingQuestions = useQuestionsWaiting(
    planningChange.count,
    shown === "home",
  );
  const newWaiting = useNewWaiting(
    waitingQuestions.list.value,
    shown === "home" || (shown === "records" && places.seesQuestions),
  );
  const waiting = useDesignWaiting(refused, planningChange.count);
  const [versionsOpen, setVersionsOpen] = useState(false);
  if (versionsOpen && !waiting) setVersionsOpen(false);
  /** What is being said, and what it is about, as far as one sees it. */
  const [saying, setSaying] = useState<{
    as: Saying;
    about: AskedAbout | null;
    /** The declaration that is chosen in Code. */
    symbol: string;
    /** Which panel it is: one that was closed closes no other. */
    opened: number;
    call: number;
    from: HTMLElement | null;
  } | null>(null);
  const yourName = useYourName();
  // While the questions are awaited Git may still have a name.
  const { value: questionsRead, error: questionsUnread } =
    waitingQuestions.list;
  const isUnknown =
    !yourName && !questionsRead?.you && !!(questionsRead || questionsUnread);
  const say = (as: Saying) =>
    setSaying((now) => ({
      ...(now ?? {
        about: aboutHere(
          relativePath(project?.root, file),
          dirty ? null : value,
          cursor,
        ),
        from: document.activeElement as HTMLElement | null,
        symbol: symbolHere(),
        opened: ++panels,
      }),
      as,
      call: (now?.call ?? 0) + 1,
    }));
  const saySomething = () => say("feedback");
  const openDialogs = {
    setupOpen,
    help,
    newFile,
    settingsOpen,
    referenceSymbol,
    diskConflict,
    connectHelp,
    interfaceSession: interfaceForm.interfaceSession,
    typeSession: typeForm.typeSession,
    pendingType: typeForm.pendingType,
    declarationOpen: declarationForms.declarationOpen,
    operationOpen: !!declarationForms.operationSession,
    interfaceConflict: interfaceForm.interfaceConflict,
    recoveryReview,
    keysOpen,
    preferencesOpen: !!preferencesOpen,
    versionsOpen,
  };
  const modalOpen = Object.values(openDialogs).some(Boolean);
  const editDifference = useCallback(
    (offset: number) => {
      setDiskConflict(null);
      setRange({ start: offset, end: offset, focus: true });
      askPlace("text");
    },
    [setDiskConflict, setRange, askPlace],
  );
  const closeDialogs = () => {
    setHelp(false);
    setSetupOpen(false);
    setConnectHelp(false);
    setNewFile(false);
    interfaceForm.setInterfaceSession(null);
    typeForm.setTypeSession(null);
    typeForm.cancelTypeOpening();
    declarationForms.closeDeclaration();
    declarationForms.closeOperation();
    interfaceForm.setInterfaceConflict(null);
    closeScenario();
    setReferenceSymbol(null);
    setDiskConflict(null);
    setRecoveryReview(null);
    setKeysOpen(false);
    setPreferencesOpen(false);
    setVersionsOpen(false);
  };
  /** By Escape or by Back: not while one is at something. */
  const leaveDialogs = () => {
    if (modalOpen && !isDialogHeld()) closeDialogs();
  };
  const goOnFromDialog = useDialogFocus(openDialogs, leaveDialogs);
  // Back and Forward leave a dialog as Escape does: its form is kept. In Designs
  // it is a step of its own (useDesignsAddress): one stays there.
  const onBrowsed = useEffectEvent(leaveDialogs);
  useEffect(() => {
    const went = () => onBrowsed();
    window.addEventListener(browsed, went);
    return () => window.removeEventListener(browsed, went);
  }, []);
  useDesignsAddress({
    places,
    file: source.recoveryFile,
    files: project?.files,
    missing: source.missing,
    onMissing: source.setMissing,
    listAgain: source.listAgain,
    sides,
    isDialogOpen: modalOpen,
    openFile,
  });
  useEffect(() => {
    document.title = [placeNames[places.place], projectName]
      .filter(Boolean)
      .join(" · ");
  }, [places.place, projectName]);
  const designRows = useMemo(
    () =>
      (project?.files ?? [])
        .filter((f) => f.exists !== false)
        .map((f) => designFileRow(f.path)),
    [project?.files],
  );
  /** A declaration as the saved file has it; in a file with unsaved changes
   * the same place, which may have moved a little. */
  async function openDeclaration(path: string, start: number) {
    places.openDesigns();
    if (path !== file || frozen) {
      if (!(await openFile(path))) return;
    }
    setRange({ start, end: start, focus: true });
    askPlace("text");
  }
  async function formatBuffer() {
    try {
      const formatted = await api("format", { file, text: value });
      if (object(formatted) && typeof formatted.text === "string")
        edit(formatted.text);
    } catch (e) {
      setError(String(e));
    }
  }
  useBlockSaveShortcut({
    editorMode,
    modalOpen,
    architectureOpen: shown === "records",
    file,
    frozen,
    save,
  });
  useAppliedFocusReturn({
    appliedFocus,
    setAppliedFocus,
    modalOpen,
    isTextHidden: side === "results",
    file,
    path: sourcePath,
    value,
    editorMode,
    current,
  });
  function inspectRun(run: StudioRun, view: "findings" | "compare") {
    if (!editorOpen) places.openDesigns();
    navigation.onHistoryInspect(run);
    if (view === "compare")
      selection.setBaseline(editorOpen && current?.report ? current.id : "");
    else resetFindingFilters();
    selection.selectTab(view, true);
  }
  const fileActions: MenuAction[] = [
    {
      label: dirty ? "Revert to saved…" : "Read again from disk",
      disabled: frozen || !!source.missing,
      onSelect: () => void reloadFile(),
    },
    {
      label: "Import check report",
      onSelect: () => reportInput.current?.click(),
    },
  ];
  // What is shown first comes first.
  useEffect(() => {
    if (connected) fetchAhead();
  }, [connected]);
  const asksTrust = project?.trust === "unanswered";
  const hasNoDesign = !file && project?.files.length === 0;
  const designList = (
    <FileExplorer
      project={project}
      file={source.missing ? "" : file}
      draftPaths={source.unsavedPaths}
      focus={listFocus}
      modalOpen={modalOpen}
      architectureOpen={false}
      onNewDesign={openNewDesign}
      onOpen={(path) => {
        sides.closeOver();
        void openFile(path);
      }}
      onClose={
        sides.isListBehind && !source.missing ? sides.closeOver : undefined
      }
    />
  );
  // On a phone under the text, where there is one.
  const statusBar = (
    <StatusBar
      current={current}
      active={active}
      isStarting={isStarting}
      previous={!!evidence?.warning && !isBefore}
      recovery={recovery}
      hasUnsavedWork={hasUnsavedWork}
    />
  );
  // Who was in Designs has seen there why a check did not start.
  if (useChanged([editorOpen]) && !editorOpen && notStarted)
    setNotStarted(null);
  // Studio checks the first design by itself. Who has not been in Designs asked
  // for nothing, and is told of no file that they never opened.
  const [wasInDesigns, setWasInDesigns] = useState(editorOpen);
  if (editorOpen && !wasInDesigns) setWasInDesigns(true);
  const run = useRunSaid({
    place: editorOpen ? "designs" : "elsewhere",
    active: wasInDesigns ? active : undefined,
    runs,
    root,
    // The editor says it over its text.
    notStarted: editorOpen ? null : notStarted,
    onSeen: () => setNotStarted(null),
    onDesigns: places.openDesigns,
    editor: editorOpen ? { selectedId: current?.id } : undefined,
    cancellation,
    onOpen: inspectRun,
  });
  const isRunInBar = phone && !editorOpen;
  const notInGit = useLeftOut(project, `${places.place} ${recordChanges}`),
    leftOut = notInGit && { ...notInGit, root: root ?? "" };
  const page = (
    <LeftOut value={leftOut}>
      <SavingWaits
        value={
          refused
            ? `The plan cannot be saved${isLater ? "" : ` until ${asks ? "you have chosen which of two texts goes on" : "the design files are mended"}`}. ${refused}`
            : undefined
        }
      >
        <Shell
          lower={
            <>
              <NewWaiting
                news={newWaiting.news}
                onGone={newWaiting.forget}
                onLook={(question) =>
                  places.open({ view: "plan", show: "questions", question })
                }
              />
              <UndoLine blocked={modalOpen} />
            </>
          }
          sheet={
            editorOpen && project
              ? {
                  label: "More",
                  isUnder: !phone,
                  isOpen: sides.over === "actions",
                  onOpen: () => sides.setOver("actions"),
                  onClose: sides.closeOver,
                  buttonRef: projectButton,
                }
              : undefined
          }
          project={projectName}
          projectTitle={project?.root}
          place={places.place}
          waits={waitingQuestions.count}
          runInDesigns={isRunInBar ? run : undefined}
          connected={connected}
          blocked={modalOpen}
          isCovered={
            editorOpen &&
            sides.isListBehind &&
            sides.over === "list" &&
            !source.missing
          }
          main={main}
          onGo={places.go}
          onKeys={() => setKeysOpen(true)}
          onSay={say}
          away={away}
          foot={[
            // A phone has it in its first row.
            ...(phone
              ? []
              : [
                  {
                    label: "Say something",
                    key: "F",
                    icon: footSigns.say,
                    onSelect: saySomething,
                  },
                ]),
            // On a phone the header has no room for it.
            ...(asksTrust && phone
              ? [
                  {
                    label: "Trust this repository?",
                    icon: footSigns.guide,
                    asks: true,
                    onSelect: () => setSetupOpen(true),
                  },
                ]
              : []),
            {
              label: "Connect agent",
              icon: footSigns.agent,
              onSelect: () => setConnectHelp(true),
            },
            {
              label: "Settings",
              icon: footSigns.settings,
              onSelect: () => setPreferencesOpen(true),
            },
            {
              label: "Guide",
              icon: footSigns.guide,
              onSelect: () => setHelp(true),
            },
          ]}
          search={
            <SearchEverywhere
              blocked={modalOpen}
              main={main}
              designs={designRows}
              place={places.place}
              act={{
                go: places.go,
                showInPlan: places.openRecords,
                showMap: places.openMap,
                newRecord: beginRecord,
                newDesign: openNewDesign,
                check:
                  file && connected && !active
                    ? () => {
                        places.openDesigns();
                        void runCheck();
                      }
                    : undefined,
                save: dirty && !frozen ? () => void save() : undefined,
                // The code's own screen shows how the index goes on.
                reindex: () =>
                  void api("code-index", {}).then(
                    () => places.openCode("project"),
                    (e) => setError(String(e)),
                  ),
                settings: () => setPreferencesOpen(true),
                setup: project ? () => setSetupOpen(true) : undefined,
                connect: () => setConnectHelp(true),
                keys: () => setKeysOpen(true),
                guide: () => setHelp(true),
              }}
              codeChanges={codeChanges}
              isYours={isYours}
              onAddress={places.open}
              onDeclaration={(path, start) => void openDeclaration(path, start)}
              onNewRecord={(title) =>
                places.requestRecord({ action: "add", title })
              }
            />
          }
          end={
            <>
              {asksTrust && !phone && (
                // D22: a checkout with no trust answer on this machine (a clone)
                // runs nothing until the question is answered.
                <Button
                  bar
                  className="trust-unanswered"
                  title="No build tool runs on this repository until you answer."
                  onClick={() => setSetupOpen(true)}
                >
                  Trust this repository?
                </Button>
              )}
              {project && !connected && (
                <span className="connection">Offline</span>
              )}
              {run &&
                (isRunInBar ? (
                  // Its sign is on Designs, whose name says it when one gets there.
                  <span className="sr-only" role="status">
                    {run.whole}
                  </span>
                ) : (
                  <RunMark
                    said={run}
                    content={editorOpen ? selection.contentRef : undefined}
                  />
                ))}
            </>
          }
          side={
            editorOpen &&
            (!sides.isListBehind ||
              (sides.over === "list" && !source.missing)) &&
            designList
          }
        >
          {cancellation?.error && (
            <Notice level="danger" role="alert">
              The check could not be stopped. {cancellation.error} Try again.
            </Notice>
          )}
          {source.readProgress && (
            <Notice
              role="status"
              actions={
                <Button bar onClick={source.readProgress.cancel}>
                  Cancel file load
                </Button>
              }
            >
              {source.readProgress.message}
            </Notice>
          )}
          <input
            ref={reportInput}
            hidden
            type="file"
            accept=".json"
            onChange={onImport}
          />
          {previousInput}
          {refused && !noPlan && (
            <LastPlanNotice
              refused={refused}
              isLater={isLater}
              questions={waiting?.questions.length ?? 0}
              onLook={() => setVersionsOpen(true)}
            />
          )}
          {importMessage}
          {/* Where the designs should stand it is said already. */}
          {connectionMessage && !(editorOpen && !project && away) && (
            <Notice
              role="status"
              actions={
                <>
                  {retryConnection && (
                    <Button bar onClick={retryConnection}>
                      Try again
                    </Button>
                  )}
                  {startAnew && (
                    <Button bar onClick={startAnew}>
                      Start here again
                    </Button>
                  )}
                </>
              }
            >
              <span title={connectionDetail || undefined}>
                {connectionMessage}
              </span>
            </Notice>
          )}
          {!!project?.inventoryWarnings?.length && (
            <details className="message notice-message">
              <summary>
                Source inventory notes ({project.inventoryWarnings.length})
              </summary>
              {project.inventoryWarnings.map((note, i) => (
                <p key={i}>{note}</p>
              ))}
            </details>
          )}
          {refused && noPlan && ["home", "map", "records"].includes(shown) && (
            <NoPlanToShow refused={refused} isLater={isLater} />
          )}
          {shown === "home" && !noPlan && (
            <Home
              address={places.home}
              onAddress={places.onHome}
              changes={planningChange.count}
              waiting={waitingQuestions}
              onQuestion={(question) =>
                places.open({ view: "plan", show: "questions", question })
              }
              isSetUp={project ? !!project.workspace : undefined}
              onSetup={() => setSetupOpen(true)}
              onConnect={() => setConnectHelp(true)}
              onRecord={(id) => places.requestRecord({ id })}
              onPlan={places.openRecords}
              designs={project?.known.designs ?? []}
              cleanDesigns={project?.known.clean.length ?? 0}
              onDesign={({ file, run }) => {
                const kept = runs.find(({ id }) => id === run);
                if (kept) inspectRun(kept, "findings");
                else {
                  askPlace({ view: "findings" });
                  places.openDesigns();
                  void openFile(file);
                }
              }}
              onDesigns={({ file }) => {
                places.openDesigns();
                void openFile(file).then(() =>
                  setListFocus((old) => ({
                    file,
                    count: (old?.count ?? 0) + 1,
                  })),
                );
              }}
              onCodeRead={observeCode}
              onFirstRecord={beginRecord}
            />
          )}
          {shown === "code" && (
            <EditorPlace
              value={{ root, onSettings: () => setPreferencesOpen("editor") }}
            >
              <CodeGraphView
                start={places.code}
                ask={ask}
                onShown={places.onShown}
                codeChanges={codeChanges}
                saidRound={waitingQuestions.saidRound}
                isYours={isYours}
                onIndexed={observeCode}
                planningChanges={planningChange.count}
                onOpenRecord={(item) =>
                  places.requestRecord({ id: "plan:" + item })
                }
                onVersions={() => places.openRecords("versions")}
              />
            </EditorPlace>
          )}
          {shown === "map" && !noPlan && (
            <MapView
              start={places.design}
              ask={ask}
              onShown={places.onShown}
              onOpenView={places.openRecords}
              waits={waitingQuestions.count}
              isYours={isYours}
              recordChanges={recordChanges}
              planningChanges={planningChange.count}
              symbols={symbols}
              dependencies={report?.dependencies ?? []}
              onOpenDeclaration={(span) => {
                places.openDesigns();
                jump(span);
              }}
              onOpenRecord={places.openRecordFromMap}
              onFirstRecord={beginRecord}
            />
          )}
          {places.visited && (
            <div hidden={shown !== "records" || noPlan}>
              <ShownSlots
                shown={shown === "records" && !noPlan}
                inPlan={places.place === "plan"}
              >
                <ArchitectureWorkspace
                  ask={places.due}
                  visible={shown === "records"}
                  onShown={places.onShown}
                  onOpenMap={places.openMap}
                  moves={places.moves}
                  onReturn={() => places.openRecords("records")}
                  onGraphEditorClosed={places.graphEditorClosed}
                  onReturnToDesign={
                    places.design ? places.returnToMap : undefined
                  }
                  fromMap={places.fromMap}
                  onRecordEdited={places.recordEdited}
                  onOpenCode={(file, id, opener) =>
                    places.openCodeFrom({ file, id }, opener)
                  }
                  refresh={architectureRefresh}
                  planningChange={planningChange}
                  openRecord={places.openRecord}
                  onOpenPlanRecord={(item) =>
                    places.requestRecord({ id: "plan:" + item })
                  }
                  openView={places.openView}
                  onOtherLine={places.onOtherLine}
                  questions={waitingQuestions}
                  onAsk={saySomething}
                  onOpenSource={(file) => {
                    askPlace("line");
                    void openFile(file);
                    places.openDesigns();
                  }}
                />
              </ShownSlots>
            </div>
          )}
          {editorOpen && (
            <>
              {!project ? (
                // What stands there needs the project; its place is kept.
                <Slot name="filter">
                  <span className="filter-place" />
                </Slot>
              ) : (
                <ActionGroup
                  title="This file"
                  order={5}
                  items={fileActions}
                  onDone={sides.closeOver}
                />
              )}
              {project && file && !source.missing && (
                <WorkspaceToolbar
                  sides={sides}
                  file={file}
                  modalOpen={modalOpen}
                  saving={source.saving}
                  lastSave={source.lastSave}
                  dirty={dirty}
                  frozen={frozen}
                  entry={entry}
                  entries={entries}
                  selectedEntry={selectedEntry}
                  onEntry={chooseEntry}
                  tryOpen={selection.tab === "try" && side !== "text"}
                  onTryToggle={() => {
                    if (selection.tab === "try" && side !== "text")
                      return askPlace("alone");
                    openTry();
                  }}
                  onScenario={scenarioState.openScenario}
                  scopes={scopes}
                  scopeName={
                    scenarioState.choice?.configHash === project?.configHash
                      ? scenarioState.choice?.name
                      : undefined
                  }
                  onScope={(name) => {
                    const chosen =
                      name !== undefined && project?.config.scenarios[name];
                    setEntry(entry, file);
                    scenarioState.applyScenario(
                      chosen
                        ? settingsOf(chosen)
                        : scenarioState.customSettings(
                            project?.configHash ?? null,
                          ),
                      name,
                      project?.configHash ?? null,
                    );
                  }}
                  isStale={source.staleBuffer}
                  isStarting={isStarting}
                  hasFailed={source.hasFailedSave}
                  onSave={() => void save()}
                  onCompare={() => void reloadFile()}
                  onRun={(kind) => void checkNow(kind)}
                  onCheckDeadlocks={() =>
                    void runCheck("verify", fileRef.current, {
                      deadlockFree: true,
                    })
                  }
                  connected={connected}
                  isRunning={!!active && !otherRun}
                />
              )}
              <WorkspaceNotices
                recoveryError={
                  recovery.status === "error" ? recovery.error : null
                }
                project={project}
                onRecoveryReview={setRecoveryReview}
                onError={setError}
                persistenceError={current?.persistenceError}
                drafts={drafts}
                newFile={newFile}
                onResumeNewDesign={openNewDesign}
                interfaceForm={interfaceForm}
                typeForm={typeForm}
                declarationForms={declarationForms}
                onOpenRange={(draft) => {
                  askPlace("blocks");
                  setAskedRange(draft);
                  void openFile(draft.file);
                }}
                recoveryNotice={recoveryNotice}
                onDismissRecoveryNotice={() => setRecoveryNotice("")}
                staleFile={source.staleBuffer ? file : null}
                onCompareSaved={() => void reloadFile()}
                error={error}
                notice={notice}
                onDismissMessage={() => {
                  setError("");
                  setNotice("");
                }}
              />
              {!project ? (
                // What is written before it is read would have no file to go to.
                <section className="no-designs" aria-label="Design">
                  <Awaited
                    what="the designs"
                    rows={8}
                    error=""
                    onRetry={() => {}}
                  />
                </section>
              ) : source.missing ? (
                <NoSuchDesign path={source.missing}>
                  {sides.isListBehind && designList}
                </NoSuchDesign>
              ) : hasNoDesign ? (
                <NoDesigns onNew={openNewDesign} />
              ) : (
                <WorkArea
                  side={side}
                  text={
                    <SourcePane
                      side={side}
                      isOneSided={sides.isOneSided}
                      standsAt={setStandsAt}
                      onPlace={askPlace}
                      onAllFound={() => askPlace({ view: "findings" })}
                      over={sides.over}
                      onOver={sides.setOver}
                      below={phone && statusBar}
                      file={file}
                      path={sourcePath}
                      saidOf={{
                        file:
                          shown === "designs" && project
                            ? relativePath(project.root, file)
                            : null,
                        round: waitingQuestions.saidRound,
                        disk: source.diskFile?.hash,
                      }}
                      deleted={source.diskFile?.exists === false}
                      current={current}
                      clientId={clientId}
                      value={value}
                      offsets={offsets}
                      frozen={frozen}
                      checkedText={checkedText}
                      checkedCurrent={checkedCurrent}
                      isUnstarted={notStarted?.file === file}
                      editorMode={editorMode}
                      cursor={cursor}
                      setCursor={external ? setSnapshotCursor : setEditorCursor}
                      range={range}
                      setRange={setRange}
                      auto={checkAsIEdit.isOn}
                      setAuto={checkAsIEdit.choose}
                      onUnfreeze={() => {
                        setFrozen(false);
                        setRange(null);
                      }}
                      symbols={symbols}
                      hover={(offset) => symbolAt(offset)?.signature ?? null}
                      onChange={edit}
                      onCheck={() => void runCheck()}
                      onCheckNow={() => void checkNow()}
                      asked={isAsked ? current.id : undefined}
                      onSave={() => void save()}
                      onNavigate={navigate}
                      onJump={jumpToSource}
                      onTrace={selection.openTrace}
                      onFormat={() => void formatBuffer()}
                      onReviewDeleted={() => source.reviewGone(file)}
                      hintSymbol={authoringSymbol}
                      onEditInterface={
                        !frozen && !interfaceForm.pendingInterface
                          ? () => void interfaceForm.openInterface()
                          : undefined
                      }
                      rangeDrafts={rangeDrafts}
                      askedRange={
                        askedRange?.file === file ? askedRange.key : undefined
                      }
                      onRangeShown={() => setAskedRange(null)}
                      setRangeDrafts={setRangeDrafts}
                      onInterface={(id) => void interfaceForm.openInterface(id)}
                      onType={(id) => void typeForm.openType(id)}
                      onResource={(id) =>
                        void declarationForms.openResource(id)
                      }
                      onOperation={(id) =>
                        void declarationForms.openOperation(id)
                      }
                      onCreate={() => void declarationForms.openDeclaration()}
                      appliedFocus={
                        !modalOpen ? (appliedFocus ?? undefined) : undefined
                      }
                      onAppliedFocus={() => setAppliedFocus(null)}
                    />
                  }
                  results={
                    <AnalysisPane
                      isAlone={side !== "both"}
                      headAt={side === "results" ? null : standsAt}
                      isPanelOpen={side !== "text"}
                      isOfText={editorMode === "text"}
                      onOpen={() => askPlace("results")}
                      onClose={() => askPlace("alone")}
                      onDone={sides.closeOver}
                      project={project}
                      file={file}
                      value={value}
                      frozen={frozen}
                      checkedCurrent={checkedCurrent}
                      runs={runs}
                      current={current}
                      chosen={chosen}
                      isBefore={isBefore}
                      isUnstarted={notStarted?.file === file}
                      isStarting={isStarting}
                      byOthers={byOthers}
                      onNewer={
                        isHeld
                          ? () => {
                              setFrozen(false);
                              setRange(null);
                            }
                          : undefined
                      }
                      active={otherRun ? undefined : active}
                      otherRun={otherRun}
                      cancellation={cancellation}
                      evidence={evidence}
                      symbols={symbols}
                      selectedEntry={selectedEntry}
                      scenarioScope={settings.scope}
                      onDraftScenario={scenarioState.draftScenario}
                      onDraftFromRun={scenarioState.draftFromRun}
                      scenarioOperations={scenarioOperations}
                      tryOpen={tryOpen}
                      triesAsked={triesAsked}
                      onTryOpen={openTry}
                      recipeDraft={recipeDraft}
                      onRecipeDraft={setRecipeDraft}
                      selection={selection}
                      scaffold={scaffold}
                      importPreviousButton={importPreviousButton}
                      runCheck={runCheck}
                      onRecheck={() => {
                        // What was asked for, and could not start.
                        if (notStarted?.file === file)
                          return void checkNow(
                            notStarted.kind,
                            file,
                            notStarted.checks,
                          );
                        // Changed on disk, it is read anew first: what is found
                        // is of the text that is shown.
                        if (current && changedNow?.[current.id]?.includes(file))
                          void openFile(file);
                        else void checkNow();
                      }}
                      onVerify={
                        connected && !scopes.needsScope
                          ? () => void checkNow("verify")
                          : undefined
                      }
                      onVerifyEvent={
                        connected && !active && !scopes.needsScope
                          ? (name) =>
                              void runCheck("verify", file, { cover: name })
                          : undefined
                      }
                      edit={edit}
                      onJump={jumpToSource}
                      goneTo={range}
                      onOpenSnapshot={(path) => {
                        if (!current) return;
                        navigation.onHistoryInspect(current, path);
                        askPlace("text");
                      }}
                      {...navigation}
                    />
                  }
                />
              )}
              {project && (!phone || hasNoDesign) && statusBar}
            </>
          )}
        </Shell>
        {saying && !modalOpen && (
          <SayPanel
            key={saying.opened}
            as={saying.as}
            about={saying.about}
            symbol={saying.symbol}
            call={saying.call}
            from={saying.from}
            isUnknown={isUnknown}
            list={waitingQuestions.list.value}
            onTurn={say}
            onClose={() =>
              setSaying((now) => (now?.opened === saying.opened ? null : now))
            }
            onFailed={(why) =>
              tellDone({
                text: why,
                here: () => false,
              })
            }
            onSaid={({ said, question, undo }, as) => {
              const from = places.moves();
              waitingQuestions.readAgain();
              tellDone({
                text: said,
                look: () =>
                  places.open({ view: "plan", show: "questions", question }),
                undo:
                  undo &&
                  (async () => {
                    await undo();
                    waitingQuestions.readAgain();
                    if (as === "feedback") say(as);
                  }),
                here: () => places.moves() === from,
              });
            }}
          />
        )}
        {versionsOpen && waiting && (
          <TwoVersions
            waiting={waiting}
            onClose={() => setVersionsOpen(false)}
            onAnswered={waiting.readAgain}
          />
        )}
        {keysOpen && <KeysDialog onClose={() => setKeysOpen(false)} />}
        {preferencesOpen && (
          <SettingsDialog
            isForEditor={preferencesOpen === "editor"}
            root={root}
            // The one that is shown, or else any.
            file={
              readAddress(location.hash)?.file ||
              project?.files.find(({ exists }) => exists !== false)?.path
            }
            trust={project?.trust}
            onSetup={
              project
                ? () => {
                    setPreferencesOpen(false);
                    setSetupOpen(true);
                  }
                : undefined
            }
            onHistorySpace={() => {
              setPreferencesOpen(false);
              setHistorySpace(true);
            }}
            onKeys={() => {
              setPreferencesOpen(false);
              setKeysOpen(true);
            }}
            onClose={() => setPreferencesOpen(false)}
          />
        )}
        {historySpace && (
          <HistorySpaceDialog
            activeRevision={planningChange.revision ?? ""}
            close={() => setHistorySpace(false)}
          />
        )}
        {connectHelp && <ConnectAgent onClose={() => setConnectHelp(false)} />}
        {referenceSymbol && (
          <ReferencesDialog
            root={root}
            symbol={referenceSymbol}
            report={report}
            onJump={jumpToSource}
            onClose={() => setReferenceSymbol(null)}
          />
        )}
        {recoveryReview && (
          <RecoveryReviewDialog
            review={recoveryReview}
            buffers={buffers}
            onClose={() => setRecoveryReview(null)}
            onResume={recovery.resume}
          />
        )}
        {diskConflict && (
          <DiskConflictDialog
            conflict={diskConflict}
            bufferBases={bufferBases}
            buffers={buffers}
            readBuffer={(path) => buffersRef.current[path]}
            rangeDraftCount={rangeDrafts.length}
            copyPath={copyPath}
            onCopyPath={setCopyPath}
            onError={setError}
            onNotice={setNotice}
            onSaved={source.acknowledgeSave}
            onUseDisk={(...taken) => {
              goOnFromDialog();
              return source.takeDiskVersion(...taken);
            }}
            onEdit={
              !frozen && file === diskConflict.path ? editDifference : undefined
            }
            onClose={() => setDiskConflict(null)}
          />
        )}
        {settingsOpen && (
          <ScenarioDialog
            runs={runs}
            file={file}
            entry={entry}
            selectedEntry={selectedEntry}
            scenarioOperations={scenarioOperations}
            scenarios={project?.config.scenarios ?? {}}
            configHash={project?.configHash ?? null}
            scenarioState={scenarioState}
            checking={!!active}
            onChooseScenario={async (file, entry, signal) => {
              if (buffersRef.current[file] !== undefined)
                source.selectFile(file);
              else if (!(await openFile(file, false, signal))) return false;
              setEntry(entry, file);
              void runCheck("check", file);
              return true;
            }}
            onApply={(settings, name) => {
              // The current entry may only be selected because it is first.
              // Keep its scope with it if the declarations are reordered.
              setEntry(entry, file);
              scenarioState.applyScenario(
                settings,
                name,
                project?.configHash ?? null,
              );
              closeScenario();
            }}
            onConfigSaved={(config, configHash) =>
              setProject((old) => (old ? { ...old, config, configHash } : old))
            }
            onClose={closeScenario}
          />
        )}
        {setupOpen && project && (
          <ProjectSetup
            name={basename(project.root)}
            workspace={project.workspace ?? null}
            trust={project.trust ?? null}
            trustAnswered={project.trustAnswered}
            isBound={project.config.graph?.trust === "source-only"}
            onClose={() => setSetupOpen(false)}
            onUpdate={(value) => {
              setProject((old) =>
                old
                  ? {
                      ...old,
                      workspace: value.workspace,
                      ...(value.trust ? { trust: value.trust } : {}),
                      architectureAvailable:
                        old.architectureAvailable ||
                        value.documentation.status === "imported" ||
                        value.documentation.status === "unchanged",
                    }
                  : old,
              );
              if (value.documentation.status === "imported") {
                places.openRecords("records");
                setArchitectureRefresh((old) => old + 1);
              }
            }}
          />
        )}
        {help && (
          <GuideDialog
            onKeys={() => {
              setHelp(false);
              setKeysOpen(true);
            }}
            onClose={() => setHelp(false)}
          />
        )}
        <FormDialogs
          project={project}
          runs={runs}
          relative={relative}
          absolute={absolute}
          recoverySaved={recovery.currentAcknowledged}
          applySourcePreview={source.applySourcePreview}
          showBlocks={() => askPlace({ behind: { form: "blocks" } })}
          drafts={drafts}
          interfaceForm={interfaceForm}
          typeForm={typeForm}
          declarationForms={declarationForms}
          newFile={newFile}
          onCloseNewDesign={() => setNewFile(false)}
          typeCatalogue={typeCatalogue}
          projectTypes={projectTypes}
          onReloadTypes={() => {
            void runCheck();
          }}
          onCreateDesign={createRecipe}
        />
      </SavingWaits>
    </LeftOut>
  );
  return <IsYoursHere value={isYours}>{page}</IsYoursHere>;
}
const page = createRoot(document.getElementById("root")!);
page.render(session ? <App /> : <NoSession />);
