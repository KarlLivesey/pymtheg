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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
import { AnalysisPane, AnalysisTabs } from "./AnalysisPane";
import { api, openingView, rememberView, run as readRun } from "./api";
import {
  absolutePath,
  basename,
  callGraph,
  object,
  reachableOperations,
  relativePath,
  scenarioLimits,
} from "./app-helpers";
import { ArchitectureWorkspace, SourcePane } from "./WorkspaceViews";
import type { RecordAction, RecordRequest } from "./useGraphEditor";
import { CodeGraphView } from "./CodeGraphView";
import type { GraphStart } from "./code-graph-history";
import { DesignGraphView } from "./DesignGraphView";
import {
  afterDesignEdit,
  restoredDesignPosition,
  followRecord,
  type DesignPosition,
} from "./design-position";
import { DiskConflictDialog } from "./DiskConflictDialog";
import { FileExplorer } from "./FileExplorer";
import { FirstUse } from "./FirstUse";
import { Overview, type OverviewTarget } from "./Overview";
import { FormDialogs } from "./FormDialogs";
import { ProjectSetup } from "./ProjectSetup";
import type { RecipeDraft } from "./RecipeForm";
import { useReportImport } from "./useReportImport";
import { runContext } from "./run-context";
import {
  runNavigation,
  type SourceRange,
  useRunSelection,
} from "./run-navigation";
import { ScenarioDialog } from "./ScenarioDialog";
import { BackgroundRun, StatusBar } from "./StatusBar";
import { TopBar } from "./TopBar";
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
import {
  AgentConnectionDialog,
  GuideDialog,
  RecoveryReviewDialog,
} from "./WorkspaceDialogs";
import { WorkspaceNotices } from "./WorkspaceNotices";
import {
  useRunCancellation,
  useRunScopes,
  WorkspaceToolbar,
} from "./WorkspaceToolbar";
import "./style.css";
import { Button } from "./ui/Button";
import { UndoLine } from "./ui/UndoLine";

function App() {
  const [editorMode, setEditorMode] = useState<"text" | "blocks">("text");
  const [tryOpen, setTryOpen] = useState(false);
  // The first screen is the Overview unless the address names another
  // (`#view=`); the editor, the architecture workspace and the code graph
  // are opened from it or from the top bar.
  const [overviewOpen, setOverviewOpen] = useState(openingView === "overview");
  const [architectureOpen, setArchitectureOpen] = useState(
    openingView === "architecture",
  );
  const workspaceViewChosen = useRef(openingView !== "editor");
  const [architectureVisited, setArchitectureVisited] = useState(
    openingView === "architecture",
  );
  const [codeGraph, setCodeGraph] = useState<GraphStart | null>(
    openingView === "code-graph" ? "project" : null,
  );
  const [codeChanges, setCodeChanges] = useState(0);
  const lastCompletedIndex = useRef<number | undefined>(undefined);
  const codeGraphOpen = codeGraph !== null;
  const [designGraphOpen, setDesignGraphOpen] = useState(
    openingView === "design-graph",
  );
  const [designPosition, setDesignPosition] = useState<DesignPosition | null>(
    () => (openingView === "design-graph" ? restoredDesignPosition() : null),
  );
  function openDesignGraph() {
    workspaceViewChosen.current = true;
    setOverviewOpen(false);
    setCodeGraph(null);
    setDesignGraphOpen(true);
  }
  function leaveDesignGraph(position: DesignPosition | null = null) {
    setDesignPosition(position);
    setDesignGraphOpen(false);
  }
  const graphOpen = codeGraphOpen || designGraphOpen;
  const editorOpen = !overviewOpen && !architectureOpen && !graphOpen;
  function openDesignEditor() {
    workspaceViewChosen.current = true;
    setOverviewOpen(false);
    setCodeGraph(null);
    leaveDesignGraph();
    setArchitectureOpen(false);
  }
  // The record stays mounted behind the graph. A refresh may have
  // replaced its button, in which case focus stays on the view switch.
  const graphOpener = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (codeGraphOpen) return;
    const opener = graphOpener.current;
    graphOpener.current = null;
    if (architectureOpen && !designGraphOpen && opener?.isConnected)
      opener.focus();
  }, [architectureOpen, codeGraphOpen, designGraphOpen]);
  // Opening the architecture workspace or the code graph leaves the Overview.
  const openArchitectureScreen = () => {
    setOverviewOpen(false);
    setArchitectureOpen(true);
  };
  const openCodeGraphScreen = () => {
    setOverviewOpen(false);
    setCodeGraph("project");
  };
  // The screen this tab shows, kept for a reload, in the address and the
  // tab's storage alike: a reload opens the screen that was showing.
  useEffect(() => {
    // The design graph writes its own screen and position together.
    if (designGraphOpen) return;
    rememberView(
      codeGraphOpen
        ? "code-graph"
        : architectureOpen
          ? "architecture"
          : overviewOpen
            ? "overview"
            : "editor",
      true,
    );
  }, [overviewOpen, architectureOpen, codeGraphOpen, designGraphOpen]);
  // An Architecture tab the Overview asked for.
  const [openView, setOpenView] = useState<{
    view: string;
    kind?: string;
    state?: string;
    count: number;
  }>();
  const [setupOpen, setSetupOpen] = useState(false);
  const [architectureRefresh, setArchitectureRefresh] = useState(0);
  // Each request to open a record in Architecture, even the same one again.
  const [openRecord, setOpenRecord] = useState<RecordRequest>();
  function requestRecord(action: RecordAction) {
    setOpenRecord((ask) => ({
      ...action,
      count: (ask?.count ?? 0) + 1,
    }));
  }
  // Leaving while a save is in flight must not pull the user back.
  const activeRequest =
    openRecord?.action && (!architectureOpen || graphOpen || !designPosition)
      ? undefined
      : openRecord;
  const graphEditor = useRef<RecordRequest | undefined>(undefined);
  useLayoutEffect(() => {
    graphEditor.current = activeRequest;
  }, [activeRequest]);
  // Each planning store change, with the head revision it reported and
  // when it was received (a read started later sees it).
  const [planningChange, setPlanningChange] = useState({
    count: 0,
    revision: null as string | null,
    at: 0,
  });
  const { selectedRun, setSelectedRun, beginRun } = useRunSelection();
  const [runs, setRuns] = useState<StudioRun[]>([]),
    [frozen, setFrozen] = useState(false),
    [range, setRange] = useState<SourceRange | null>(null),
    [preferred, setPreferred] = useState({ file: "", name: "" }),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [recoveryNotice, setRecoveryNotice] = useState(""),
    [recoveryReview, setRecoveryReview] = useState<RecoveryView | null>(null),
    [copyPath, setCopyPath] = useState(""),
    [auto, setAuto] = useState(false),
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
  const current = runs.find((r) => r.id === selectedRun) ?? runs[0] ?? null,
    report = current?.report ?? null;
  const selection = useAnalysisSelection(current?.id, editorOpen);
  const { tab, setTab, resetFindingFilters } = selection;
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
  const scaffold = useScaffold(current, setError, setNotice);
  const root = project?.root;
  const absolute = (name: string) => absolutePath(root, name);
  const relative = (name: string) => relativePath(root, name);
  const { onSnapshotJump, ...navigation } = runNavigation(
    runs,
    { runId: current?.id ?? "", file, frozen },
    range,
    selection,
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
      selectedRun,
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
  const evidence = useMemo(
    () => runContext(current, root, buffers, clientId, historical),
    [current, root, buffers, clientId, historical],
  );
  const active = runs.find((r) => r.status === "running");
  // A different tab can start a run while this one keeps its selected report.
  const otherRun =
    active &&
    !(starting && active.request.clientId === clientId) &&
    (active.id !== current?.id || active.request.file !== file)
      ? active
      : undefined;
  const cancellation = useRunCancellation(active);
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
    const isLatest = beginRun();
    setStarting((n) => n + 1);
    setError("");
    setNotice("");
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
      if (isLatest()) setError(String(e));
    } finally {
      setStarting((n) => n - 1);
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
    setPlanningChange((old) => ({
      ...old,
      count: old.count + 1,
      at: performance.now(),
    }));
  }
  const {
    connected,
    message: connectionMessage,
    retry: retryConnection,
    recordChanges,
  } = useWorkspaceSession({
    source,
    workspaceViewChosen,
    setRuns,
    setRecoveryNotice,
    setSelectedRun,
    setFrozen,
    showArchitecture: () => {
      setArchitectureVisited(true);
      openArchitectureScreen();
    },
    restoreContext: (context) => {
      setEntry(context.entry, context.file);
      setTab(context.tab);
      setEditorMode(context.editorMode ?? "text");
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
  });
  // Recheck the edit when the timer fires. A manual run may have started
  // in the meantime, or the user may be inspecting another file or snapshot.
  const editToCheck = useEffectEvent(() => {
    const target = fileRef.current;
    const key = target + ":" + revisionRef.current;
    return !frozen && target && key !== lastRunRequest.current ? key : null;
  });
  const checkAfterEdit = useEffectEvent(() => void runCheck());
  useEffect(() => {
    const edit = auto && editToCheck();
    if (!edit) return;
    const timer = setTimeout(() => {
      if (editToCheck() === edit) checkAfterEdit();
    }, 300);
    return () => clearTimeout(timer);
  }, [revision, auto]);
  const reportImport = useReportImport(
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
      setTab("findings");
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
    setTab("findings");
    setRecipeDraft({ ...draft, path });
    setNewFile(false);
    setNewDesign(null);
    setAuto(true);
    await runCheck("check", path);
  }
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
  };
  const modalOpen = Object.values(openDialogs).some(Boolean);
  const editDifference = useCallback(
    (offset: number) => {
      setDiskConflict(null);
      setEditorMode("text");
      setRange({ start: offset, end: offset, focus: true });
    },
    [setDiskConflict],
  );
  useDialogFocus(openDialogs, () => {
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
  });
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
    architectureOpen,
    file,
    frozen,
    project,
    save,
  });
  useAppliedFocusReturn({
    appliedFocus,
    setAppliedFocus,
    modalOpen,
    file,
    path: sourcePath,
    value,
    editorMode,
    current,
  });
  return (
    <div className={`app-shell ${editorOpen ? "" : "architecture-mode"}`}>
      <TopBar
        project={project}
        connected={connected}
        overviewOpen={overviewOpen}
        architectureOpen={architectureOpen}
        codeGraphOpen={codeGraphOpen}
        designGraphOpen={designGraphOpen}
        modalOpen={modalOpen}
        onSetup={() => setSetupOpen(true)}
        projectButton={reportImport.projectButton}
        reportInput={reportImport.reportInput}
        onImport={reportImport.onImport}
        onConnect={() => setConnectHelp(true)}
        onOverview={() => {
          workspaceViewChosen.current = true;
          setCodeGraph(null);
          leaveDesignGraph();
          setArchitectureOpen(false);
          setOverviewOpen(true);
        }}
        onDesignEditor={openDesignEditor}
        onArchitecture={() => {
          workspaceViewChosen.current = true;
          setCodeGraph(null);
          if (designGraphOpen) leaveDesignGraph();
          setArchitectureVisited(true);
          openArchitectureScreen();
        }}
        onCodeGraph={() => {
          workspaceViewChosen.current = true;
          leaveDesignGraph();
          openCodeGraphScreen();
        }}
        onDesignGraph={openDesignGraph}
        onGuide={() => setHelp(true)}
      />
      <FileExplorer
        project={project}
        file={file}
        draftPaths={source.unsavedPaths}
        modalOpen={modalOpen}
        architectureOpen={architectureOpen}
        onNewDesign={openNewDesign}
        onOpen={(path) => void openFile(path)}
      />
      <main className="main-workspace" inert={modalOpen} tabIndex={-1}>
        <BackgroundRun
          key={editorOpen ? "editor" : "background"}
          active={active}
          runs={runs}
          editor={
            editorOpen
              ? { selectedId: current?.id, content: selection.contentRef }
              : undefined
          }
          cancellation={cancellation}
          onOpen={(run, view) => {
            if (!editorOpen) openDesignEditor();
            navigation.onHistoryInspect(run);
            if (view === "compare") {
              selection.setBaseline(
                editorOpen && current?.report ? current.id : "",
              );
            } else {
              resetFindingFilters();
            }
            selection.selectTab(view, true);
          }}
        />
        {cancellation?.error && (
          <div className="message error-message" role="alert">
            Could not cancel the design run. {cancellation.error} Try again.
          </div>
        )}
        {source.readProgress && (
          <div className="message" role="status">
            <span>{source.readProgress.message}</span>
            <Button bar onClick={source.readProgress.cancel}>
              Cancel file load
            </Button>
          </div>
        )}
        {reportImport.previousInput}
        {reportImport.message}
        {connectionMessage && (
          <div className="message notice-message" role="status">
            <span>{connectionMessage}</span>
            {retryConnection && (
              <Button bar onClick={retryConnection}>
                Retry now
              </Button>
            )}
          </div>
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
        {overviewOpen && !architectureOpen && !graphOpen && (
          <Overview
            designFiles={project?.files.length ?? 0}
            symbols={symbols}
            report={report}
            evidence={evidence}
            onCheck={
              file && connected && !active
                ? () => {
                    setOverviewOpen(false);
                    void runCheck();
                  }
                : undefined
            }
            changes={planningChange.count}
            onSetup={
              project && !project.workspace
                ? () => setSetupOpen(true)
                : undefined
            }
            onConnect={() => setConnectHelp(true)}
            onOpen={(target: OverviewTarget) => {
              workspaceViewChosen.current = true;
              if (target.to === "editor") {
                if (target.view) selection.openOverviewResults(target.view);
                setOverviewOpen(false);
                return;
              }
              if (target.to === "code-graph") {
                openCodeGraphScreen();
                return;
              }
              if (target.to === "design-graph") {
                openDesignGraph();
                return;
              }
              if (target.to === "record") requestRecord({ id: target.id });
              else
                setOpenView((ask) => ({
                  view: target.view,
                  ...(target.kind ? { kind: target.kind } : {}),
                  ...(target.state ? { state: target.state } : {}),
                  count: (ask?.count ?? 0) + 1,
                }));
              setArchitectureVisited(true);
              openArchitectureScreen();
            }}
          />
        )}
        {codeGraphOpen && (
          <CodeGraphView
            start={codeGraph}
            codeChanges={codeChanges}
            onIndexed={observeCode}
            planningChanges={planningChange.count}
            onOpenRecord={(item) => {
              // Opening a specific record is a new destination.
              graphOpener.current = null;
              workspaceViewChosen.current = true;
              requestRecord({ id: "plan:" + item });
              setCodeGraph(null);
              setArchitectureVisited(true);
              openArchitectureScreen();
            }}
          />
        )}
        {designGraphOpen && (
          <DesignGraphView
            start={designPosition}
            recordChanges={recordChanges}
            planningChanges={planningChange.count}
            symbols={symbols}
            dependencies={report?.dependencies ?? []}
            onOpenDeclaration={(span) => {
              workspaceViewChosen.current = true;
              leaveDesignGraph();
              setArchitectureOpen(false);
              jump(span);
            }}
            onOpenRecord={(action, position) => {
              workspaceViewChosen.current = true;
              requestRecord(action);
              leaveDesignGraph(position);
              setArchitectureVisited(true);
              setArchitectureOpen(true);
            }}
            onOpenCode={() => {
              leaveDesignGraph();
              setCodeGraph("project");
            }}
          />
        )}
        {(architectureVisited || architectureOpen) && (
          <div hidden={!architectureOpen || graphOpen}>
            <ArchitectureWorkspace
              onGraphEditorClosed={(request, id) => {
                if (graphEditor.current !== request) return;
                if (id)
                  setDesignPosition((position) =>
                    position
                      ? { ...position, trail: followRecord(position.trail, id) }
                      : null,
                  );
                openDesignGraph();
              }}
              onReturnToDesign={designPosition ? openDesignGraph : undefined}
              onRecordEdited={(original, id, title) =>
                setDesignPosition((position) =>
                  afterDesignEdit(position, original, id, title),
                )
              }
              onOpenCode={(file, id, opener) => {
                graphOpener.current = opener;
                setCodeGraph({ file, id });
              }}
              refresh={architectureRefresh}
              planningChange={planningChange}
              openRecord={activeRequest}
              onOpenPlanRecord={(item) => requestRecord({ id: "plan:" + item })}
              openView={openView}
              onOpenSource={(file) => {
                void openFile(file);
                setDesignPosition(null);
                setArchitectureOpen(false);
              }}
            />
          </div>
        )}
        {editorOpen && (
          <>
            {(!!file || !project || project.files.length > 0) && (
              <AnalysisTabs
                selection={selection}
                backToComparison={navigation.backToComparison}
              />
            )}
            {file && (
              <WorkspaceToolbar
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
                tryOpen={tryOpen}
                onTryToggle={() => setTryOpen((v) => !v)}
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
                onSave={() => void save()}
                onRun={(kind) => void runCheck(kind)}
                onCheckDeadlocks={() =>
                  void runCheck("verify", fileRef.current, {
                    deadlockFree: true,
                  })
                }
                connected={connected}
                otherRun={otherRun}
                cancellation={cancellation}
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
                setEditorMode("blocks");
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
            {!file && project && project.files.length === 0 ? (
              <FirstUse
                onArchitecture={() => {
                  openArchitectureScreen();
                  setArchitectureVisited(true);
                }}
                onNewDesign={openNewDesign}
                onSetup={
                  project.workspace ? undefined : () => setSetupOpen(true)
                }
              />
            ) : (
              <div className="work-area">
                <SourcePane
                  file={file}
                  path={sourcePath}
                  deleted={source.diskFile?.exists === false}
                  current={current}
                  clientId={clientId}
                  value={value}
                  offsets={offsets}
                  frozen={frozen}
                  dirty={dirty}
                  checkedText={checkedText}
                  checkedCurrent={checkedCurrent}
                  editorMode={editorMode}
                  setEditorMode={setEditorMode}
                  cursor={cursor}
                  setCursor={external ? setSnapshotCursor : setEditorCursor}
                  range={range}
                  setRange={setRange}
                  auto={auto}
                  setAuto={setAuto}
                  onUnfreeze={() => {
                    setFrozen(false);
                    setRange(null);
                  }}
                  symbols={symbols}
                  hover={(offset) => symbolAt(offset)?.signature ?? null}
                  onChange={edit}
                  onCheck={() => void runCheck()}
                  onSave={() => void save()}
                  onNavigate={navigate}
                  onTrace={selection.openTrace}
                  onFormat={() => void formatBuffer()}
                  onReload={() => void reloadFile()}
                  onReviewDeleted={() => source.rememberDeletedFile(file)}
                  hintSymbol={authoringSymbol}
                  onEditInterface={
                    !frozen && !interfaceForm.pendingInterface
                      ? () => void interfaceForm.openInterface()
                      : undefined
                  }
                  rangeDrafts={rangeDrafts}
                  setRangeDrafts={setRangeDrafts}
                  onInterface={(id) => void interfaceForm.openInterface(id)}
                  onType={(id) => void typeForm.openType(id)}
                  onResource={(id) => void declarationForms.openResource(id)}
                  onOperation={(id) => void declarationForms.openOperation(id)}
                  onCreate={() => void declarationForms.openDeclaration()}
                  appliedFocus={
                    !modalOpen ? (appliedFocus ?? undefined) : undefined
                  }
                  onAppliedFocus={() => setAppliedFocus(null)}
                />
                <AnalysisPane
                  project={project}
                  file={file}
                  value={value}
                  frozen={frozen}
                  checkedCurrent={checkedCurrent}
                  runs={runs}
                  current={current}
                  active={otherRun ? undefined : active}
                  evidence={evidence}
                  symbols={symbols}
                  selectedEntry={selectedEntry}
                  scenarioScope={settings.scope}
                  onDraftScenario={scenarioState.draftScenario}
                  onDraftFromRun={scenarioState.draftFromRun}
                  scenarioOperations={scenarioOperations}
                  tryOpen={tryOpen}
                  onTryOpen={() => setTryOpen(true)}
                  recipeDraft={recipeDraft}
                  onRecipeDraft={setRecipeDraft}
                  selection={selection}
                  scaffold={scaffold}
                  importPreviousButton={reportImport.importPreviousButton}
                  runCheck={runCheck}
                  onVerifyEvent={
                    connected && !active && !scopes.needsScope
                      ? (name) => void runCheck("verify", file, { cover: name })
                      : undefined
                  }
                  edit={edit}
                  onJump={jumpToSource}
                  onOpenSnapshot={(path) => {
                    if (!current) return;
                    setEditorMode("text");
                    navigation.onHistoryInspect(current, path);
                  }}
                  {...navigation}
                />
              </div>
            )}
            <StatusBar
              current={current}
              active={active}
              previous={!!evidence?.warning}
              revision={revision}
              recovery={recovery}
              hasUnsavedWork={hasUnsavedWork}
            />
          </>
        )}
      </main>
      <UndoLine blocked={modalOpen} />
      {connectHelp && (
        <AgentConnectionDialog
          agentConnection={project?.agentConnection}
          onClose={() => setConnectHelp(false)}
        />
      )}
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
          onUseDisk={source.takeDiskVersion}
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
            if (buffersRef.current[file] !== undefined) source.selectFile(file);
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
              setArchitectureVisited(true);
              openArchitectureScreen();
              setArchitectureRefresh((old) => old + 1);
            }
          }}
        />
      )}
      {help && <GuideDialog onClose={() => setHelp(false)} />}
      <FormDialogs
        project={project}
        runs={runs}
        relative={relative}
        absolute={absolute}
        recoverySaved={recovery.currentAcknowledged}
        applySourcePreview={source.applySourcePreview}
        showBlocks={() => setEditorMode("blocks")}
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
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
