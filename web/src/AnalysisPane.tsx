// SPDX-License-Identifier: MIT
// The analysis pane beside the source: run state and summary, the recipe
// coach, input trials and the selected analysis view; and the view tabs.
import { createPortal } from "react-dom";
import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { standing, type Standing } from "../../src/reporting/standing";
import type { Report } from "../../src/reporting/report";
import { foundOf, titlesOf } from "../../src/reporting/finding-list";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { api } from "./api";
import {
  absolutePath,
  analysisViews,
  counted,
  object,
  relativePath,
  reportCounts,
  type RunCheck,
} from "./app-helpers";
import { CompareView } from "./CompareView";
import type { InspectComparison, SourceRange } from "./run-navigation";
import { CostsView } from "./CostsView";
import { EvidenceView } from "./EvidenceView";
import { FindingsView } from "./FindingsView";
import { useReportExport } from "./useReportExport";
import { HistoryView } from "./HistoryView";
import type { RunContext } from "./run-context";
import { ResultsHead } from "./ResultsHead";
import { RecipeCoach } from "./RecipeCoach";
import type { RecipeDraft } from "./RecipeForm";
import { ScaffoldView } from "./ScaffoldView";
import { Structure } from "./Structure";
import { traceTargets } from "./TraceLink";
import { TraceView } from "./TraceView";
import { findingPresenter } from "../../src/reporting/explain";
import { usePhone } from "./useCompactArchitecture";
import { CannotTry } from "./CannotTry";
import { TryInputs } from "./TryInputs";
import {
  useComparisonSettings,
  useEvidenceSettings,
  useResultListSettings,
  useTraceSettings,
  type AnalysisSelection,
} from "./useAnalysisSelection";
import type { Scaffold } from "./useScaffold";
import { canCopyScenario } from "./useScenarioSettings";
import { useSnapshotLocation } from "./useSnapshotLocation";
import { Button } from "./ui/Button";
import { Menu } from "./ui/Menu";
import { Tabs, type TabCount } from "./ui/Tabs";

export function AnalysisPane({
  isAlone,
  headAt,
  onOpen,
  onClose,
  project,
  file,
  value,
  frozen,
  checkedCurrent,
  runs,
  current,
  chosen,
  isBefore,
  isUnstarted,
  onNewer,
  active,
  evidence,
  symbols,
  selectedEntry,
  scenarioScope,
  onDraftScenario,
  onDraftFromRun,
  scenarioOperations,
  tryOpen,
  triesAsked,
  onTryOpen,
  recipeDraft,
  onRecipeDraft,
  selection,
  scaffold,
  runCheck,
  onRecheck,
  onVerifyEvent,
  onVerify,
  edit,
  onJump,
  onOpenSnapshot,
  goneTo,
  onHistoryInspect,
  onCompareInspect,
  importPreviousButton,
  backToComparison,
}: {
  /** The text is not seen beside it. */
  isAlone: boolean;
  /** Where the steps say how the design stands while this is shut. */
  headAt: HTMLElement | null;
  onOpen: () => void;
  /** Shuts it beside the steps. */
  onClose: (() => void) | undefined;
  project: ProjectView | null;
  file: string;
  value: string;
  frozen: boolean;
  // The checked snapshot holds the open buffer as it is now.
  checkedCurrent: boolean;
  runs: StudioRun[];
  current: StudioRun | null;
  /** What is asked next is asked of this one. */
  chosen: StudioRun | null;
  /** `current` is the one before, while the chosen one goes on. */
  isBefore: boolean;
  /** The check asked for last could not start. */
  isUnstarted: boolean;
  /** Shows the result that came while the text of this one was read. */
  onNewer: (() => void) | undefined;
  active: StudioRun | undefined;
  evidence: RunContext;
  symbols: SymbolView[];
  selectedEntry: SymbolView | undefined;
  scenarioScope: string;
  onDraftScenario: (scope: string) => void;
  onDraftFromRun: (run: StudioRun) => void;
  scenarioOperations: SymbolView[];
  tryOpen: boolean;
  /** How often it was asked for by its button. */
  triesAsked: number;
  onTryOpen: () => void;
  recipeDraft: RecipeDraft | null;
  onRecipeDraft: (draft: RecipeDraft) => void;
  selection: AnalysisSelection;
  scaffold: Scaffold;
  runCheck: RunCheck;
  /** Checks the source as it is now, wherever it was changed. */
  onRecheck: () => void;
  onVerifyEvent: ((name: string) => void) | undefined;
  /** Tries every state of the chosen machine; undefined while it cannot. */
  onVerify: (() => void) | undefined;
  edit: (text: string) => void;
  onJump: (span: Span, isAlong?: boolean) => void;
  /** Where the text went last; another object each time. */
  goneTo: SourceRange | null;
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
    showView,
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
  // The results are of a run that ended: one that goes on has only a part.
  const ended = current?.status === "running" ? null : current;
  const shown = ended?.report ?? null;
  // The default trace and an explicit link to the first trace share settings.
  // Leave the result list untouched until a trace has been selected.
  const firstTrace =
    selectedResult &&
    traceTargets(shown?.results).values().next().value?.propertyId;
  const traceSettings = useTraceSettings(
    ended?.id,
    selectedResult === firstTrace ? "" : selectedResult,
  );
  const evidenceSettings = useEvidenceSettings(ended?.id, shown?.results);
  const workSettings = useResultListSettings(ended?.id);
  const [summaryVisit, setSummaryVisit] = useState(0);
  function showEvidence(filter?: "unresolved") {
    evidenceSettings.reset(filter);
    // Start the counted list on page one, even when it is already open.
    setSummaryVisit((visit) => visit + 1);
    selection.selectTab("evidence");
  }
  const comparisonSettings = useComparisonSettings(
    tab === "compare",
    current?.id,
    baseline,
  );
  const report = current?.report ?? null;
  const trialRunId =
    chosen?.status === "completed" &&
    checkedCurrent &&
    !evidence?.warning &&
    !frozen
      ? chosen.id
      : undefined;
  const currentScenario =
    trialRunId &&
    chosen &&
    selectedEntry &&
    canCopyScenario(chosen, file, selectedEntry)
      ? chosen
      : undefined;
  const locate = useSnapshotLocation(
    project?.root,
    tab === "evidence" ? report : null,
  );
  const locateTried = useSnapshotLocation(
    project?.root,
    tryOpen ? chosen?.report : null,
  );
  function sourceLink(
    span: Span,
    action: string,
    preview?: "excerpt",
    place = locate,
  ) {
    const location = place(span, preview);
    return location.available ? (
      <>
        <button className="text-link" onClick={() => onJump(span)}>
          {location.label} · {action}
        </button>
        {location.excerpt && <code>{location.excerpt}</code>}
      </>
    ) : (
      <p>{location.label} · source unavailable</p>
    );
  }
  const isPhone = usePhone();
  const ownActive = active?.request.file === file ? active : undefined;
  const isOlder = isBefore || !!ownActive || !!evidence?.warning;
  const titleOf = useMemo(() => shown && titlesOf(shown), [shown]);
  const stands = useMemo(
    () =>
      shown &&
      titleOf &&
      standing(
        shown,
        symbols.filter(({ kind }) => kind === "machine"),
        titleOf,
      ),
    [shown, symbols, titleOf],
  );
  // Where one side has the window it can stand above what one last saw.
  const pane = useRef<HTMLElement>(null);
  const isAloneNow = useEffectEvent(() => isAlone);
  useEffect(() => {
    if (triesAsked && isAloneNow())
      pane.current
        ?.querySelector(".try-inputs")
        ?.scrollIntoView({ block: "start" });
  }, [triesAsked]);
  /** The first fault, or the first of what else is worth a look: in the open
   * file, if it has one, and what cannot be read before all else. */
  function firstOf(what: "error" | "other") {
    const isFound = shown && foundOf(shown),
      all = shown?.diagnostics.filter(
        (one) =>
          (one.severity === "error") === (what === "error") && isFound?.(one),
      ),
      // The head tells of one file that cannot be read: to that it leads.
      path =
        (what === "error" && stands?.unread?.file) ||
        absolutePath(project?.root, file);
    const isUnread = (one: Finding) => one.about?.kind === "not-read";
    return all?.toSorted(
      (a, b) =>
        +isUnread(b) - +isUnread(a) ||
        +(b.span.file === path) - +(a.span.file === path) ||
        (a.span.file === b.span.file ? a.span.start - b.span.start : 0),
    )[0];
  }
  // One set of inputs cannot be run either where something works outside of the
  // design; of what is only too large for all of them, one can.
  const cannotTry =
    checkedCurrent && current === chosen
      ? shown?.diagnostics.find(
          ({ about }) =>
            about?.kind === "not-tried" &&
            about.name === selectedEntry?.name &&
            "operation" in about.because,
        )
      : undefined;
  const theFault = firstOf("error"),
    theLook = firstOf("other");
  // Beside the list its first row would stand there twice.
  const said = tab === "findings" ? null : titleOf;
  const told = {
    fault: theFault && said?.(theFault),
    look:
      theLook && said
        ? {
            title: said(theLook),
            ...(theLook.about?.kind === "undecided" && {
              what: theLook.about.what,
            }),
          }
        : undefined,
    elsewhere:
      stands?.unread && stands.unread.file !== absolutePath(project?.root, file)
        ? relativePath(project?.root, stands.unread.file)
        : undefined,
  };
  function goTo(what: "error" | "other") {
    const first = what === "error" ? theFault : theLook;
    // A broken property that no finding tells of: its steps do.
    if (!first) return selection.selectTab("trace", true);
    if (headAt) onOpen();
    // Its row opens here; to a text that is not beside it one goes from there.
    if (isAlone && tab !== "findings") {
      selection.resetFindingFilters();
      selection.selectTab("findings");
    }
    onJump(first.span, isAlone);
  }
  const head = (
    <ResultsHead
      title={analysisViews.find(([id]) => id === tab)?.[1] ?? "Findings"}
      file={file}
      stands={stands}
      told={told}
      run={current}
      active={ownActive}
      context={evidence}
      isBefore={isBefore}
      isUnstarted={isUnstarted && !ownActive}
      isUnchecked={
        !runs.some(({ request, report }) => report && request.file === file)
      }
      onNewer={onNewer}
      isOlder={isOlder}
      onFaults={() => goTo("error")}
      onLooks={() => goTo("other")}
      onUnproven={() => showEvidence("unresolved")}
      onProven={() => showEvidence()}
      verify={
        onVerify &&
        selectedEntry &&
        stands?.untried.includes(selectedEntry.name)
          ? { name: selectedEntry.name, onVerify }
          : undefined
      }
      onTry={
        isPhone &&
        selectedEntry?.kind === "flow" &&
        checkedCurrent &&
        !tryOpen &&
        !cannotTry &&
        !isOlder
          ? onTryOpen
          : undefined
      }
      onCheck={onRecheck}
    />
  );
  return (
    <section className="analysis-pane" ref={pane}>
      <AnalysisTabs
        selection={selection}
        report={shown}
        stands={stands}
        backToComparison={backToComparison}
        onClose={onClose}
      />
      {headAt
        ? createPortal(
            <>
              {head}
              <button type="button" className="text-link" onClick={onOpen}>
                Show the results
              </button>
            </>,
            headAt,
          )
        : head}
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
      {recipeDraft?.path === file && !frozen && (
        <RecipeCoach
          draft={recipeDraft}
          report={report}
          current={checkedCurrent}
          canRun={!!selectedEntry}
          editable={value === recipeDraft.source}
          onView={(view) => {
            if (view === "try") onTryOpen();
            else if (view === "scaffold") {
              showView("code");
              void scaffold.exportScaffold(true);
            } else showView(view);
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
      {tryOpen && cannotTry && shown && (
        <CannotTry
          finding={findingPresenter(shown)(cannotTry)}
          onShow={() => onJump(cannotTry.span)}
        />
      )}
      {tryOpen && !cannotTry && selectedEntry?.kind === "flow" && chosen && (
        <TryInputs
          entry={selectedEntry}
          runId={chosen.id}
          current={checkedCurrent && current === chosen}
          scenarioScope={scenarioScope}
          onDraftScenario={trialRunId ? onDraftScenario : undefined}
          sourceLink={(span, action, preview) =>
            sourceLink(span, action, preview, locateTried)
          }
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
            isOlder={isOlder}
            goneTo={goneTo}
            // Older, the text would change to the one that was checked.
            isAlone={isAlone}
            isFollowed={frozen || !evidence?.warning}
            onLeave={() => contentRef.current?.focus()}
            root={project?.root}
            report={shown}
            isChecking={current?.status === "running"}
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
            current={ended}
            runs={runs}
            baseline={baseline}
            onBaseline={setBaseline}
          />
        )}
        {tab === "trace" && (
          <TraceView
            key={ended?.id}
            report={shown}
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
          <Structure symbols={symbols} report={shown} onJump={onJump} />
        )}
        {tab === "evidence" && (
          <EvidenceView
            pathSource={{ locate, onOpen: onJump }}
            settings={evidenceSettings}
            priorityCheck={
              ended?.request.deadlockFree
                ? "deadlock-free"
                : ended?.request.cover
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
            report={shown}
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
            current={scaffold.run}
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
  report,
  stands,
  backToComparison,
  onClose,
}: {
  selection: AnalysisSelection;
  report: Report | null;
  stands: Standing | null;
  backToComparison: (() => void) | undefined;
  onClose: (() => void) | undefined;
}) {
  const { tab, selectTab } = selection;
  const counts = useMemo<Partial<Record<string, TabCount>>>(() => {
    const { estimates } = reportCounts(report);
    const { faults = 0, unproven = 0 } = stands ?? {};
    const traces = traceTargets(report?.results).size;
    return {
      findings: {
        n: faults,
        said: counted(faults, "fault", "faults"),
        look: "danger",
      },
      trace: {
        n: traces,
        said: counted(traces, "counterexample", "counterexamples"),
        look: "danger",
      },
      costs: {
        n: estimates,
        said: counted(estimates, "estimate", "estimates"),
      },
      evidence: { n: unproven, said: `${unproven} not proven`, look: "look" },
    };
  }, [report, stands]);
  const inMore = analysisViews.slice(4).find(([id]) => id === tab);
  return (
    <div className="analysis-views">
      <Tabs
        label="Analysis views"
        tabs={analysisViews
          .slice(0, 4)
          .map(([id, title]) => [id, title, counts[id]] as const)}
        current={tab}
        controls="analysis-content"
        onChoose={(id) => selectTab(id)}
      />
      <Menu
        label={
          inMore?.[1] ?? (
            <>
              All<span className="views-word"> results</span>
            </>
          )
        }
        ariaLabel={inMore ? `All results, now ${inMore[1]}` : "All results"}
        className={`tab ${inMore ? "chosen" : ""}`}
        items={analysisViews.map(([id, title]) => ({
          label: title,
          isChosen: id === tab,
          onSelect: () =>
            id === "compare" && backToComparison
              ? backToComparison()
              : selectTab(id, true),
        }))}
      />
      {onClose && (
        <button
          type="button"
          className="tab"
          aria-label="Close the results"
          onClick={onClose}
        >
          Close
        </button>
      )}
    </div>
  );
}
