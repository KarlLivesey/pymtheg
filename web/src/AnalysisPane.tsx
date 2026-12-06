// SPDX-License-Identifier: MIT
// The analysis pane beside the source: run state and summary, the recipe
// coach, input trials and the selected analysis view; and the view tabs.
import { reportStatus, uncheckedMachines } from "../../src/reporting/status";
import type { Span } from "../../src/shared/identity";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { api } from "./api";
import { analysisViews, object, type RunCheck } from "./app-helpers";
import { CompareView } from "./CompareView";
import { CostsView } from "./CostsView";
import { EvidenceView } from "./EvidenceView";
import { FindingsView } from "./FindingsView";
import { HistoryView } from "./HistoryView";
import { RecipeCoach } from "./RecipeCoach";
import type { RecipeDraft } from "./RecipeForm";
import { ScaffoldView } from "./ScaffoldView";
import { Structure } from "./Structure";
import { TraceView } from "./TraceView";
import { TryInputs } from "./TryInputs";
import type { AnalysisSelection } from "./useAnalysisSelection";
import type { Scaffold } from "./useScaffold";

export function AnalysisPane({
  project,
  file,
  value,
  frozen,
  checkedCurrent,
  runs,
  current,
  active,
  historical,
  symbols,
  selectedEntry,
  tryOpen,
  onTryOpen,
  recipeDraft,
  onRecipeDraft,
  selection,
  scaffold,
  runCheck,
  edit,
  onJump,
  onHistoryInspect,
  onCompareInspect,
  onExportReport,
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
  historical: boolean;
  symbols: SymbolView[];
  selectedEntry: SymbolView | undefined;
  tryOpen: boolean;
  onTryOpen: () => void;
  recipeDraft: RecipeDraft | null;
  onRecipeDraft: (draft: RecipeDraft) => void;
  selection: AnalysisSelection;
  scaffold: Scaffold;
  runCheck: RunCheck;
  edit: (text: string) => void;
  onJump: (span: Span) => void;
  // Show an earlier run's frozen snapshot, from History or at a compared span.
  onHistoryInspect: (run: StudioRun) => void;
  onCompareInspect: (run: StudioRun, span: Span) => void;
  onExportReport: () => void;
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
  const report = current?.report ?? null;
  const costs = report?.results.filter((r) => r.analysisKind === "cost") ?? [];
  const issues =
    report?.diagnostics.filter((d) => d.severity === "error").length ?? 0;
  const pending =
    report?.results.filter((r) => r.completion !== "complete").length ?? 0;
  // A check runs no machine events, so a clean check says nothing about behaviour.
  const unchecked = report
    ? uncheckedMachines(
        report,
        symbols.filter((s) => s.kind === "machine").map((s) => s.id),
      )
    : [];
  const status = report
    ? unchecked.length && reportStatus(report) === "Requested checks finished"
      ? "Behaviour not checked"
      : reportStatus(report)
    : null;
  return (
    <section className="analysis-pane">
      <div className="analysis-heading">
        <div>
          <span className="eyebrow">DESIGN ANALYSIS</span>
          <h1>
            {active
              ? "Checking your design"
              : report
                ? "See what your design implies"
                : "A clearer design starts here"}
          </h1>
          <p>
            {active
              ? `Current phase: ${active.phase}`
              : report
                ? "Follow each finding back to its source and evidence."
                : "Open a source file and run your first check."}
          </p>
        </div>
        <span
          className={`run-state ${current?.status === "running" ? "working" : status && status !== "Requested checks finished" ? "needs-review" : ""}`}
        >
          {current?.status === "running"
            ? "Running"
            : (status ?? current?.status ?? "Ready")}
        </span>
      </div>
      {current?.error && (
        <div className="message error-message" role="alert">
          Run failed: {current.error}
        </div>
      )}
      {report && (
        <>
          <div className="summary-strip">
            <button
              onClick={() => {
                setTab("findings");
                setFilter("error");
              }}
            >
              <strong className={issues ? "issue-number" : ""}>{issues}</strong>
              <span>Design issues</span>
            </button>
            <button
              onClick={() => {
                setTab("evidence");
              }}
            >
              <strong className={pending ? "pending-number" : ""}>
                {pending}
              </strong>
              <span>Pending checks</span>
            </button>
            <button
              onClick={() => {
                setTab("costs");
              }}
            >
              <strong>{costs.length}</strong>
              <span>Work estimates</span>
            </button>
          </div>
          {unchecked.length > 0 && (
            <div className="snapshot-banner">
              Behaviour not checked: check covers types, effects and outcomes
              only. Run Verify on{" "}
              {symbols
                .filter((s) => unchecked.includes(s.id))
                .map((s) => s.name)
                .join(", ")}{" "}
              to test its invariants.
            </div>
          )}
          {(historical || report.session.staleFiles.length > 0) && (
            <div className="snapshot-banner">
              ◷{" "}
              {current?.request.clientId === "imported"
                ? "Imported report. Its recorded evidence has not been rerun in this session."
                : historical
                  ? "This result is from an earlier buffer revision."
                  : "Files changed on disk during this run."}{" "}
              <button onClick={() => void runCheck()}>
                Check current source
              </button>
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
        {tab === "findings" && (
          <FindingsView
            report={report}
            file={file}
            filter={filter}
            onFilter={setFilter}
            query={query}
            onQuery={setQuery}
            onJump={onJump}
            onCheck={() => void runCheck()}
          />
        )}
        {tab === "costs" && (
          <CostsView
            current={current}
            runs={runs}
            baseline={baseline}
            onBaseline={setBaseline}
          />
        )}
        {tab === "trace" && (
          <TraceView
            report={report}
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
            projectRoot={project?.root ?? ""}
            report={report}
            symbols={symbols}
            onJump={onJump}
          />
        )}
        {tab === "compare" && (
          <CompareView
            current={current}
            runs={runs}
            baseline={baseline}
            onBaseline={setBaseline}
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
            runs={runs}
            current={current}
            onInspect={onHistoryInspect}
            includeSource={includeSource}
            onIncludeSource={setIncludeSource}
            onExport={onExportReport}
          />
        )}
      </div>
    </section>
  );
}

export function AnalysisTabs({ selection }: { selection: AnalysisSelection }) {
  const { tab, selectTab } = selection;
  return (
    <nav className="tabs" aria-label="Analysis views">
      {analysisViews.map(([id, label]) => (
        <button
          key={id}
          aria-pressed={tab === id}
          className={tab === id ? "active" : ""}
          aria-controls="analysis-content"
          onClick={() => selectTab(id)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
