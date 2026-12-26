// SPDX-License-Identifier: MIT
// The analysis pane beside the source: run state and summary, the recipe
// coach, input trials and the selected analysis view; and the view tabs.
import { useMemo, useRef, useState, type ReactNode } from "react";
import { reportStatus, uncheckedMachines } from "../../src/reporting/status";
import type { Span } from "../../src/shared/identity";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { api } from "./api";
import {
  analysisViews,
  object,
  reportCounts,
  runProgress,
  type RunCheck,
} from "./app-helpers";
import { CompareView } from "./CompareView";
import type { InspectComparison } from "./run-navigation";
import { CostsView } from "./CostsView";
import { EvidenceView } from "./EvidenceView";
import { FindingsView } from "./FindingsView";
import { useReportExport } from "./useReportExport";
import { HistoryView } from "./HistoryView";
import type { RunContext } from "./run-context";
import { RecipeCoach } from "./RecipeCoach";
import type { RecipeDraft } from "./RecipeForm";
import { ScaffoldView } from "./ScaffoldView";
import { Structure } from "./Structure";
import { traceTargets } from "./TraceLink";
import { TraceView } from "./TraceView";
import { TryInputs } from "./TryInputs";
import {
  useComparisonSettings,
  useEvidenceSettings,
  useResultListSettings,
  useTraceSettings,
  type AnalysisSelection,
} from "./useAnalysisSelection";
import type { Scaffold } from "./useScaffold";
import { useChanged } from "./useChanged";
import { canCopyScenario } from "./useScenarioSettings";
import { useSnapshotLocation } from "./useSnapshotLocation";
import { Button } from "./ui/Button";
import { Tabs } from "./ui/Tabs";

export function AnalysisPane({
  project,
  file,
  value,
  frozen,
  checkedCurrent,
  runs,
  current,
  active,
  evidence,
  symbols,
  selectedEntry,
  scenarioScope,
  onDraftScenario,
  onDraftFromRun,
  scenarioOperations,
  tryOpen,
  onTryOpen,
  recipeDraft,
  onRecipeDraft,
  selection,
  scaffold,
  runCheck,
  onRecheck,
  onVerifyEvent,
  edit,
  onJump,
  onOpenSnapshot,
  onHistoryInspect,
  onCompareInspect,
  importPreviousButton,
  backToComparison,
}: {
  project: ProjectView | null;
  file: string;
  value: string;
  frozen: boolean;
  // The checked snapshot holds the open buffer as it is now.
  checkedCurrent: boolean;
  runs: StudioRun[];
  current: StudioRun | null;
  active: StudioRun | undefined;
  evidence: RunContext;
  symbols: SymbolView[];
  selectedEntry: SymbolView | undefined;
  scenarioScope: string;
  onDraftScenario: (scope: string) => void;
  onDraftFromRun: (run: StudioRun) => void;
  scenarioOperations: SymbolView[];
  tryOpen: boolean;
  onTryOpen: () => void;
  recipeDraft: RecipeDraft | null;
  onRecipeDraft: (draft: RecipeDraft) => void;
  selection: AnalysisSelection;
  scaffold: Scaffold;
  runCheck: RunCheck;
  /** Checks the source as it is now, wherever it was changed. */
  onRecheck: () => void;
  onVerifyEvent: ((name: string) => void) | undefined;
  edit: (text: string) => void;
  onJump: (span: Span) => void;
  onOpenSnapshot: (path: string) => void;
  // Show an earlier run's frozen snapshot, from History or at a compared span.
  onHistoryInspect: (run: StudioRun) => void;
  onCompareInspect: InspectComparison;
  importPreviousButton: ReactNode;
  backToComparison: (() => void) | undefined;
}) {
  const {
    contentRef,
    tab,
    setTab,
    filter,
    setFilter,
    query,
    setQuery,
    baseline,
    setBaseline,
    selectedResult,
    setSelectedResult,
    traceIndex,
    setTraceIndex,
    includeSource,
    setIncludeSource,
  } = selection;
  const cancelExport = useRef<HTMLButtonElement>(null);
  const exporting = useReportExport(
    current,
    selection.originalPaths,
    includeSource,
    () => {
      // Only the banner loses its button. History keeps the same control.
      if (cancelExport.current === document.activeElement)
        contentRef.current?.focus();
    },
  );
  // The default trace and an explicit link to the first trace share settings.
  // Leave the result list untouched until a trace has been selected.
  const firstTrace =
    selectedResult &&
    traceTargets(current?.report?.results).values().next().value?.propertyId;
  const traceSettings = useTraceSettings(
    current?.id,
    selectedResult === firstTrace ? "" : selectedResult,
  );
  const evidenceSettings = useEvidenceSettings(
    current?.id,
    current?.report?.results,
  );
  const workSettings = useResultListSettings(current?.id);
  const [findingStart, setFindingStart] = useState(0);
  if (
    useChanged([
      current?.id,
      filter,
      query,
      selection.findingFile,
      selection.tracedOnly,
    ])
  )
    setFindingStart(0);
  const [summaryVisit, setSummaryVisit] = useState(0);
  function showSummary(view: "findings" | "evidence" | "costs") {
    if (view === "findings") {
      selection.resetFindingFilters();
      setFindingStart(0);
    }
    if (view === "evidence") evidenceSettings.reset("unresolved");
    if (view === "costs") workSettings.reset();
    // Start the counted list on page one, even when it is already open.
    setSummaryVisit((visit) => visit + 1);
    selection.selectTab(view);
  }
  const comparisonSettings = useComparisonSettings(
    tab === "compare",
    current?.id,
    baseline,
  );
  const report = current?.report ?? null;
  const trialRunId =
    current?.status === "completed" &&
    checkedCurrent &&
    !evidence?.warning &&
    !frozen
      ? current.id
      : undefined;
  const currentScenario =
    trialRunId &&
    current &&
    selectedEntry &&
    canCopyScenario(current, file, selectedEntry)
      ? current
      : undefined;
  const locate = useSnapshotLocation(
    project?.root,
    tryOpen || tab === "evidence" ? report : null,
  );
  function sourceLink(span: Span, action: string, preview?: "excerpt") {
    const location = locate(span, preview);
    return location.available ? (
      <>
        <button className="text-link" onClick={() => onJump(span)}>
          {location.label} · {action} ↗
        </button>
        {location.excerpt && <code>{location.excerpt}</code>}
      </>
    ) : (
      <p>{location.label} · source unavailable</p>
    );
  }
  const { findings, issues, pending, estimates } = useMemo(
    () => reportCounts(report),
    [report],
  );
  const unchecked = useMemo(() => {
    if (!report) return [];
    const machines = symbols.filter((s) => s.kind === "machine");
    if (!machines.length) return [];
    const ids = new Set(
      uncheckedMachines(
        report,
        machines.map((s) => s.id),
      ),
    );
    return machines.filter((s) => ids.has(s.id)).map((s) => s.name);
  }, [report, symbols]);
  const result = useMemo(() => report && reportStatus(report), [report]);
  // A check runs no machine events, so a clean check says nothing about behaviour.
  const status =
    evidence?.warning ??
    (unchecked.length && result === "Requested checks finished"
      ? "Behaviour not checked"
      : result);
  return (
    <section className="analysis-pane">
      <AnalysisTabs selection={selection} backToComparison={backToComparison} />
      <div className="analysis-heading">
        <div>
          <h2>{analysisViews.find(([id]) => id === tab)?.[1] ?? "Findings"}</h2>
          {active && <p>{runProgress(active)}</p>}
          {evidence && <p className="run-scope">{evidence.scope}</p>}
        </div>
        <span
          className={`run-state ${current?.status === "running" ? "working" : status && status !== "Requested checks finished" ? "needs-review" : ""}`}
        >
          {current?.status === "running"
            ? "Running"
            : (status ?? current?.status ?? "Ready")}
        </span>
      </div>
      {tab !== "history" && exporting.progress && (
        <div className="snapshot-banner">
          <span role="status">{exporting.progress}</span>{" "}
          <Button bar ref={cancelExport} onClick={exporting.cancel}>
            Cancel export
          </Button>
        </div>
      )}
      {tab !== "history" && exporting.notice && (
        <div className="snapshot-banner" role="alert">
          {exporting.notice}{" "}
          <Button bar onClick={() => selection.selectTab("history", true)}>
            Open History
          </Button>{" "}
          <Button
            bar
            onClick={() => {
              exporting.dismiss();
              contentRef.current?.focus();
            }}
          >
            Dismiss
          </Button>
        </div>
      )}
      {current?.phase === "interrupted" && current.error && (
        <div className="snapshot-banner" role="status">
          {current.error}
        </div>
      )}
      {current?.status === "failed" && current.error && (
        <div className="message error-message" role="alert">
          Run failed: {current.error}
        </div>
      )}
      {report && (
        <>
          {evidence?.warning && (
            <div className="snapshot-banner">
              {evidence.detail}{" "}
              <Button bar onClick={onRecheck}>
                Check current source
              </Button>
            </div>
          )}
          <div className="summary-strip">
            <button onClick={() => showSummary("findings")}>
              <strong
                className={issues ? "issue-number" : findings ? "" : "zero"}
              >
                {findings}
              </strong>
              <span>Findings</span>
            </button>
            <button onClick={() => showSummary("evidence")}>
              <strong className={pending ? "pending-number" : "zero"}>
                {pending}
              </strong>
              <span>Pending checks</span>
            </button>
            <button onClick={() => showSummary("costs")}>
              <strong className={estimates ? "" : "zero"}>{estimates}</strong>
              <span>Work estimates</span>
            </button>
          </div>
          {unchecked.length > 0 && (
            <div className="snapshot-banner">
              Check covers types, effects and outcomes only. Use Verify on{" "}
              {unchecked.join(", ")} to test its invariants.
            </div>
          )}
        </>
      )}
      {recipeDraft?.path === file && !frozen && (
        <RecipeCoach
          draft={recipeDraft}
          report={report}
          current={checkedCurrent}
          editable={value === recipeDraft.source}
          onView={(view) => {
            if (view === "try") onTryOpen();
            else if (view === "scaffold") {
              setTab("code");
              void scaffold.exportScaffold(true);
            } else setTab(view);
          }}
          onSimulate={() => void runCheck("simulate")}
          onUpdate={async (options, source) => {
            const prepared = await api("format", {
              file,
              text: source,
            });
            if (!object(prepared) || typeof prepared.text !== "string")
              throw Error("Could not prepare the recipe source.");
            source = prepared.text;
            edit(source);
            onRecipeDraft({ ...recipeDraft, options, source });
            void runCheck();
          }}
        />
      )}
      {tryOpen && selectedEntry?.kind === "flow" && current && (
        <TryInputs
          entry={selectedEntry}
          runId={current.id}
          current={checkedCurrent}
          scenarioScope={scenarioScope}
          onDraftScenario={trialRunId ? onDraftScenario : undefined}
          sourceLink={sourceLink}
          operations={scenarioOperations}
        />
      )}

      <div
        className="analysis-content"
        id="analysis-content"
        ref={contentRef}
        tabIndex={-1}
        role="region"
        aria-label={`${analysisViews.find(([id]) => id === tab)?.[1] ?? tab} analysis`}
      >
        {backToComparison && (
          <button className="text-link" onClick={backToComparison}>
            Back to comparison
          </button>
        )}
        {tab === "findings" && (
          <FindingsView
            key={summaryVisit}
            paging={{ initialRow: findingStart, onMove: setFindingStart }}
            root={project?.root}
            report={report}
            file={file}
            filter={filter}
            onFilter={setFilter}
            findingFile={selection.findingFile}
            onFindingFile={selection.setFindingFile}
            tracedOnly={selection.tracedOnly}
            onTracedOnly={selection.setTracedOnly}
            onResetFilters={selection.resetFindingFilters}
            query={query}
            onQuery={setQuery}
            onJump={onJump}
            onTrace={selection.openTrace}
            onEditScenario={
              currentScenario
                ? () => onDraftFromRun(currentScenario)
                : undefined
            }
            onReviewResults={() => {
              evidenceSettings.reset();
              selection.selectTab("evidence", true);
            }}
            onCheck={() => void runCheck()}
          />
        )}
        {tab === "costs" && (
          <CostsView
            key={summaryVisit}
            settings={workSettings}
            onJump={onJump}
            root={project?.root}
            current={current}
            runs={runs}
            baseline={baseline}
            onBaseline={setBaseline}
          />
        )}
        {tab === "trace" && (
          <TraceView
            key={current?.id}
            report={report}
            root={project?.root}
            settings={traceSettings}
            selectedResult={selectedResult}
            onSelectResult={setSelectedResult}
            traceIndex={traceIndex}
            onTraceIndex={setTraceIndex}
            onJump={onJump}
          />
        )}
        {tab === "structure" && (
          <Structure symbols={symbols} report={report} onJump={onJump} />
        )}
        {tab === "evidence" && (
          <EvidenceView
            pathSource={{ locate, onOpen: onJump }}
            settings={evidenceSettings}
            priorityCheck={
              current?.request.deadlockFree
                ? "deadlock-free"
                : current?.request.cover
                  ? "state-domains"
                  : undefined
            }
            onVerifyEvent={
              currentScenario && selectedEntry?.kind === "machine"
                ? onVerifyEvent
                : undefined
            }
            trial={
              trialRunId
                ? {
                    runId: trialRunId,
                    selectedEntryId: selectedEntry?.id,
                    onDraftScenario,
                  }
                : undefined
            }
            projectRoot={project?.root ?? ""}
            onTrace={selection.openTrace}
            report={report}
            symbols={symbols}
            sourceLink={sourceLink}
          />
        )}
        {tab === "compare" && (
          <CompareView
            settings={comparisonSettings}
            root={project?.root}
            current={current}
            runs={runs}
            baseline={baseline}
            onBaseline={setBaseline}
            importPreviousButton={importPreviousButton}
            onSelectRun={onHistoryInspect}
            onInspect={onCompareInspect}
          />
        )}
        {tab === "code" && (
          <ScaffoldView
            scaffold={scaffold}
            current={current}
            projectTargets={project?.outputTargets}
          />
        )}
        {tab === "history" && (
          <HistoryView
            exporting={exporting}
            key={current?.id}
            runs={runs}
            current={current}
            root={project?.root}
            onOpenSnapshot={onOpenSnapshot}
            onInspect={onHistoryInspect}
            onCompare={selection.compareWith}
            original={selection.originalPaths}
            onOriginal={selection.setOriginalPaths}
            includeSource={includeSource}
            onIncludeSource={setIncludeSource}
          />
        )}
      </div>
    </section>
  );
}

export function AnalysisTabs({
  selection,
  backToComparison,
}: {
  selection: AnalysisSelection;
  backToComparison: (() => void) | undefined;
}) {
  const { tab, selectTab } = selection;
  return (
    <Tabs
      label="Analysis views"
      tabs={analysisViews}
      current={tab}
      controls="analysis-content"
      onChoose={(id) =>
        id === "compare" && backToComparison
          ? backToComparison()
          : selectTab(id)
      }
    />
  );
}
