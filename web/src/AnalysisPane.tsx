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
import { standing, standingWords } from "../../src/reporting/standing";
import { Sentences } from "./Sentences";
import { foundOf, titlesOf } from "../../src/reporting/finding-list";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import type {
  ProjectView,
  StudioRun,
  SymbolView,
} from "../../src/studio/protocol";
import { leftNothing } from "../../src/studio/state";
import { isFocusFree } from "./free-focus";
import { api } from "./api";
import {
  absolutePath,
  analysisViews,
  object,
  relativePath,
  type RunCheck,
} from "./app-helpers";
import { CompareView } from "./CompareView";
import type { InspectComparison, SourceRange } from "./run-navigation";
import { CostsView } from "./CostsView";
import { CheckedView } from "./CheckedView";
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
import type { useRunCancellation } from "./WorkspaceToolbar";
import { useSnapshotLocation } from "./useSnapshotLocation";
import { Button } from "./ui/Button";
import { Menu } from "./ui/Menu";
import { ActionGroup } from "./ui/Sheet";

/** What else a check answers, by the views that have it. */
const answers = analysisViews.filter(
  ([id]) => id === "costs" || id === "evidence",
);
/** The views that tell of the open file what its check found. */
const ofTheFile: ReadonlySet<string> = new Set(["trace", "costs", "evidence"]);
const ownTitles: Partial<Record<string, string>> = {
  try: "Try it",
  next: "Your next step",
};
const titleOfView = (view: string) =>
  ownTitles[view] ??
  analysisViews.find(([id]) => id === view)?.[1] ??
  "Findings";

export function AnalysisPane({
  isAlone,
  headAt,
  isPanelOpen,
  isOfText,
  onOpen,
  onClose,
  onDone,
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
  isStarting,
  byOthers,
  onNewer,
  active,
  otherRun,
  cancellation,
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
  /** Its views are seen, beside the text or in its place. */
  isPanelOpen: boolean;
  /** The text is seen and not its steps: a finding is told at its line. */
  isOfText: boolean;
  onOpen: () => void;
  /** Shuts it beside the steps. */
  onClose: (() => void) | undefined;
  /** Closes the sheet of actions. */
  onDone: () => void;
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
  /** One was asked for that is not under way yet. */
  isStarting: boolean;
  byOthers: { words: string; onShow: () => void } | undefined;
  /** Shows the result that came while the text of this one was read. */
  onNewer: (() => void) | undefined;
  active: StudioRun | undefined;
  /** One of another file, or of another window. */
  otherRun: StudioRun | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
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
    tab: asked,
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
  // It goes with the design that was begun with a recipe.
  const isGuided = recipeDraft?.path === file && !frozen,
    tab = asked === "next" && !isGuided ? "findings" : asked;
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
  function showEvidence() {
    evidenceSettings.reset();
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
  // Where the design says nothing of cost there is no work to lead to.
  const answered = answers.filter(
    ([id]) =>
      id !== "costs" ||
      shown?.results.some(({ analysisKind }) => analysisKind === "cost"),
  );
  const ownActive = active?.request.file === file ? active : undefined;
  const isOlder = isBefore || !!ownActive || !!evidence?.warning;
  /** That a panel is of an earlier text, and which file is another since. */
  const older = (done: "Counted" | "Checked") =>
    evidence?.warning && !isBefore && !ownActive
      ? [evidence.isEdited && `${done} before your last edit.`, evidence.detail]
          .filter(Boolean)
          .join(" ")
      : undefined;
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
  /** What is to put right in other files than the one that was checked. */
  const ownPath = absolutePath(project?.root, ended?.request.file ?? file),
    isOfIt = shown && foundOf(shown),
    apart = (shown?.diagnostics ?? []).filter(
      (one) =>
        one.severity === "error" && one.span.file !== ownPath && isOfIt?.(one),
    );
  // Beside the list, or in the text itself, it would stand there twice.
  const said = tab === "findings" || isOfText ? null : titleOf;
  const openWords = stands
    ? standingWords(stands, isOlder ? "before-edit" : "now").open
    : [];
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
    others: {
      places: apart.length,
      files: [
        ...new Set(
          apart.map(({ span }) => relativePath(project?.root, span.file)),
        ),
      ],
    },
  };
  function goTo(first: Finding | undefined) {
    // A broken property that no finding tells of: its steps do.
    if (!first) return selection.selectTab("trace", true);
    if (headAt && !isOfText && !isPanelOpen) onOpen();
    // Its row opens here; to a text that is not beside it one goes from there.
    if (isAlone && tab !== "findings") {
      selection.resetFindingFilters();
      selection.selectTab("findings");
    }
    onJump(first.span, isAlone);
  }
  // Its button goes with the panel. Closed by a key, the focus goes back to what
  // opened it, where that is beside the text, or else to the text; by a press to
  // the text, as one types on there. On a phone the keyboard would come up with
  // that.
  const closedBy = useRef<"key" | "press">(undefined);
  useEffect(() => {
    if (!closedBy.current || isPanelOpen || !headAt) return;
    const byKey = closedBy.current === "key";
    closedBy.current = undefined;
    const answers = [
      ...headAt.querySelectorAll<HTMLElement>(".stands-answers button"),
    ];
    const next = [
      answers.find((one) => isPhone || (byKey && one.dataset.view === tab)),
      isPhone ? undefined : document.querySelector<HTMLElement>(".cm-content"),
      headAt.querySelector<HTMLElement>(".results-head"),
    ].find((one) => one?.getClientRects().length);
    if (next && isFocusFree(next)) next.focus({ preventScroll: true });
  });
  const head = (
    <ResultsHead
      file={file}
      stands={stands}
      told={told}
      run={current}
      active={ownActive}
      going={ownActive ?? active ?? otherRun}
      cancellation={cancellation}
      context={evidence}
      isBefore={isBefore}
      isUnstarted={isUnstarted && !ownActive}
      isStopped={
        leftNothing(chosen) &&
        chosen?.request.file === file &&
        !ownActive &&
        !isUnstarted &&
        !isStarting
      }
      isStarting={isStarting}
      byOthers={byOthers}
      onNewer={onNewer}
      users={{
        found: shown?.consumers?.diagnostics.length ?? 0,
        onShow: () => selection.selectTab("findings", true),
      }}
      isOlder={isOlder}
      onFaults={() => goTo(theFault)}
      onOthers={() => goTo(apart[0])}
      onLooks={() => goTo(theLook)}
      onUnproven={() => showEvidence()}
      onProven={() => showEvidence()}
      verify={
        onVerify &&
        selectedEntry &&
        stands?.untried.includes(selectedEntry.name)
          ? { name: selectedEntry.name, onVerify }
          : undefined
      }
      onCheck={onRecheck}
    />
  );
  return (
    <section className="analysis-pane" ref={pane}>
      <PanelHead
        title={titleOfView(tab)}
        onClose={
          onClose &&
          ((byKey) => {
            closedBy.current = byKey ? "key" : "press";
            onClose();
          })
        }
      />
      <ActionGroup
        title="The results"
        order={4}
        onDone={onDone}
        items={[
          ...(isGuided ? [["next", "Your next step"] as const] : []),
          ...analysisViews,
        ]
          .filter(
            ([id]) =>
              // Those of the sentence are there only where the text is not.
              (!headAt || !answered.some(([answer]) => answer === id)) &&
              (id !== "trace" || traceTargets(shown?.results).size > 0),
          )
          .map(([id, label]) => ({
            label,
            onSelect: () =>
              id === "compare" && backToComparison
                ? backToComparison()
                : selection.selectTab(id, true),
          }))}
      />
      {headAt
        ? createPortal(
            <>
              {head}
              {shown && (
                <span className="stands-answers">
                  {isPhone && answered.length > 1 ? (
                    <Menu
                      label="More about it"
                      className="text-link"
                      items={answered.map(([id, label]) => ({
                        label,
                        onSelect: () => selection.selectTab(id, true),
                      }))}
                    />
                  ) : (
                    answered.map(([id, words]) => (
                      <button
                        key={id}
                        type="button"
                        className="text-link"
                        data-view={id}
                        aria-pressed={isPanelOpen && tab === id}
                        onClick={() =>
                          isPanelOpen && tab === id
                            ? onClose?.()
                            : selection.selectTab(id, true)
                        }
                      >
                        {words}
                      </button>
                    ))
                  )}
                </span>
              )}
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
      {isGuided && recipeDraft && (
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
      <div
        className="analysis-content"
        id="analysis-content"
        ref={contentRef}
        tabIndex={-1}
        role="region"
        aria-label={titleOfView(tab)}
      >
        {backToComparison && (
          <button className="text-link" onClick={backToComparison}>
            Back to comparison
          </button>
        )}
        {/* What was typed there stays while one looks at another view. */}
        {(tryOpen || tab === "try") && (
          <div hidden={tab !== "try"}>
            {cannotTry && shown ? (
              <CannotTry
                finding={findingPresenter(shown)(cannotTry)}
                onShow={() => onJump(cannotTry.span)}
              />
            ) : selectedEntry?.kind === "flow" && chosen ? (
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
            ) : (
              <p>There is no flow here to try with inputs.</p>
            )}
          </div>
        )}
        {!current && ofTheFile.has(tab) && (
          <p>Nothing here is about {file} yet.</p>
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
            isChecking={isStarting || current?.status === "running"}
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
        {tab === "costs" && current && (
          <CostsView
            key={summaryVisit}
            settings={workSettings}
            onJump={onJump}
            root={project?.root}
            current={ended}
            runs={runs}
            older={older("Counted")}
          />
        )}
        {tab === "trace" && current && (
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
          <Structure
            symbols={symbols}
            report={shown}
            onJump={onJump}
            whyEmpty={
              isStarting || current?.status === "running"
                ? "The check is under way."
                : !current
                  ? "No result of this file is here."
                  : current.status === "cancelled" ||
                      current.status === "superseded"
                    ? "This check was stopped, so there is nothing to show."
                    : current.status === "failed"
                      ? "This check did not finish, so there is nothing to show."
                      : stands?.faults
                        ? "What is declared here could not be read. Put right first what the check found."
                        : "Nothing is declared here yet."
            }
            onCheck={onRecheck}
          />
        )}
        {tab === "evidence" &&
          stands &&
          !!stands.faults &&
          !!openWords.length && (
            <p className="results-open">
              <Sentences
                of={openWords}
                goals={{
                  fault: () => goTo(theFault),
                  others: () => goTo(apart[0]),
                  look: () => goTo(theLook),
                  unproven: () => showEvidence(),
                  proven: () => showEvidence(),
                }}
              />
            </p>
          )}
        {tab === "evidence" && current && (
          <CheckedView
            key={summaryVisit}
            pathSource={{ locate, onOpen: onJump }}
            settings={evidenceSettings}
            file={absolutePath(project?.root, ended?.request.file ?? file)}
            older={older("Checked")}
            onWork={() => selection.selectTab("costs", true)}
            onVerify={isOlder ? undefined : onVerify}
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
            titleOf={titleOf ?? (({ message }) => message)}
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
            trouble={project?.recovery.error}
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

/** What the panel is called. */
function PanelHead({
  title,
  onClose,
}: {
  title: string;
  onClose: ((byKey: boolean) => void) | undefined;
}) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      {onClose && (
        <button
          type="button"
          className="icon-button"
          aria-label="Close the results"
          title="Close"
          onClick={({ detail }) => onClose(detail === 0)}
        >
          ×
        </button>
      )}
    </div>
  );
}
