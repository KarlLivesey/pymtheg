// SPDX-License-Identifier: MIT
import { useRef, type ReactNode } from "react";
import type { Report } from "../../src/reporting/report";
import { compareEvents } from "../../src/reporting/event-comparison";
import {
  compareReportContext,
  compareReports,
} from "../../src/reporting/compare";
import { ComparisonEvents } from "./ComparisonEvents";
import { ComparisonProgress } from "./ComparisonProgress";
import { ComparisonScope } from "./ComparisonScope";
import { ComparisonWork, workComparison } from "./ComparisonWork";
import type { StudioRun } from "../../src/studio/protocol";
import type { InspectComparison } from "./run-navigation";
import { ComparisonFindings } from "./ComparisonFindings";
import { ComparisonFiles } from "./ComparisonFiles";
import { CopyText } from "./CopyId";
import { comparisonLabel, runKind, runPosition } from "./app-helpers";
import type {
  FileFindingScope,
  useComparisonSettings,
} from "./useAnalysisSelection";
import { Empty } from "./ui/Empty";

type Comparison = ReturnType<typeof compareReports> & {
  events: ReturnType<typeof compareEvents>;
  work: ReturnType<typeof workComparison>;
};

// Inspecting source unmounts Compare. Cache each direction of the latest
// pair on demand, letting either immutable report be collected.
let recent = new WeakMap<Report, WeakMap<Report, Comparison>>();

function comparisonFor(current: Report, previous: Report) {
  const known = recent.get(current)?.get(previous);
  if (known) return known;
  // Both finding lists are already in their own report's order. File order,
  // events and work estimates still depend on the direction of the comparison.
  const reverse = recent.get(previous)?.get(current);
  const report = reverse
    ? {
        ...compareReportContext(current, previous),
        added: reverse.notReported,
        notReported: reverse.added,
      }
    : compareReports(current, previous);
  const comparison = {
    ...report,
    events: compareEvents(current, previous),
    work: workComparison(current, previous),
  };
  if (!reverse) recent = new WeakMap();
  recent.set(current, new WeakMap([[previous, comparison]]));
  return comparison;
}

function digestText(match: boolean | null) {
  if (match === null) return "digest unavailable";
  return match ? "digests match" : "digests differ";
}

function ComparisonSummary({
  comparison,
  runs,
  current,
  previous,
}: {
  comparison: Comparison;
  runs: StudioRun[];
  current: StudioRun;
  previous: StudioRun;
}) {
  const warnings: string[] = [];
  if (
    comparison.hasIncomplete ||
    current.status !== "completed" ||
    previous.status !== "completed"
  )
    warnings.push("At least one run has incomplete checks.");
  if (comparison.requestChanged)
    warnings.push("The requested kinds of analysis differ.");
  // An imported report does not record which file the user selected.
  if (
    current.request.clientId !== "imported" &&
    previous.request.clientId !== "imported" &&
    current.request.file !== previous.request.file
  )
    warnings.push("The runs selected different design files.");
  const entry = current.report?.session.entry;
  const priorEntry = previous.report?.session.entry;
  if (entry && priorEntry && entry !== priorEntry)
    warnings.push("The recorded entry paths or names differ.");
  if (comparison.coverageChanged)
    warnings.push(
      "Source paths differ. Files, findings and work estimates are matched by recorded paths, so moving a design can affect the comparison.",
    );
  if (comparison.scopeChanged)
    warnings.push("Scopes, seeds, tool versions or assumptions differ.");
  const caution = "A missing finding does not prove the issue was fixed.";
  const digests =
    `Source ${digestText(comparison.sourceDigestsMatch)}.` +
    (comparison.settingsDigestsMatch === undefined
      ? ""
      : ` Search settings ${digestText(comparison.settingsDigestsMatch)}.`);
  const totals = [
    [
      comparison.changedFiles.length,
      comparison.coverageChanged
        ? "file or path changes"
        : "changed source files",
    ],
    [comparison.added.length, "newly reported findings"],
    [comparison.notReported.length, "findings no longer reported"],
  ] as const;
  // Avoid the file names, entry names and seeds in the run pickers.
  function describe(run: StudioRun) {
    const origin = run.request.clientId === "imported" ? "imported " : "";
    return `${runPosition(runs, run)} · ${origin}${runKind(run)} · ${run.status}`;
  }
  const text = [
    "Pymtheg run comparison",
    `Current run · ${describe(current)}`,
    `Previous run · ${describe(previous)}`,
    digests,
    ...totals.map(([count, label]) => `${label} · ${count}`),
    ...warnings,
    caution,
  ].join("\n");
  return (
    <>
      <p className="comparison-digests">{digests}</p>
      <div className="comparison-summary">
        {totals.map(([count, label]) => (
          <span key={label}>
            <strong>{count}</strong> {label}
          </span>
        ))}
      </div>
      {warnings.length > 0 && (
        <p className="comparison-warning">
          {warnings.join(" ")} {caution}
        </p>
      )}
      <div>
        <CopyText
          key={JSON.stringify([current.id, previous.id, text])}
          label="Copy comparison summary"
          manualLabel="Copy comparison summary manually"
          multiline
          text={text}
        />
      </div>
    </>
  );
}

function lastMatchingRun(runs: StudioRun[], current: StudioRun) {
  const { request, report } = current;
  if (
    !report ||
    current.status !== "completed" ||
    request.clientId === "imported"
  )
    return;
  // Checks cover the file regardless of the entry selected in the editor.
  const entry = report.session.entry;
  if (request.kind !== "check" && !entry) return;
  const position = runs.findIndex((run) => run.id === current.id);
  if (position < 0) return;
  return runs.find(
    (run, index) =>
      index > position &&
      run.status === "completed" &&
      run.request.clientId !== "imported" &&
      run.request.file === request.file &&
      run.request.kind === request.kind &&
      run.report &&
      (request.kind === "check" || run.report.session.entry === entry),
  );
}

export function CompareView({
  root,
  current,
  runs,
  baseline,
  settings,
  onBaseline,
  importPreviousButton,
  onSelectRun,
  onInspect,
}: {
  root: string | undefined;
  current: StudioRun | null;
  runs: StudioRun[];
  baseline: string;
  settings: ReturnType<typeof useComparisonSettings>;
  onBaseline: (id: string) => void;
  importPreviousButton: ReactNode;
  onSelectRun: (run: StudioRun) => void;
  onInspect: InspectComparison;
}) {
  const { showFiles, setShowFiles } = settings;
  const previousSelect = useRef<HTMLSelectElement>(null);
  const findingSearch = useRef<HTMLInputElement>(null);
  function showFindings(file: string, scope?: FileFindingScope) {
    settings.setFindingFile(file, scope);
    findingSearch.current?.focus({ preventScroll: true });
    findingSearch.current?.scrollIntoView({ block: "center" });
  }
  const previous = runs.find((r) => r.id === baseline && r.id !== current?.id),
    a = current?.report,
    b = previous?.report;
  const comparison = a && b ? comparisonFor(a, b) : null;
  const match = current && lastMatchingRun(runs, current);
  return (
    <>
      <div className="view-intro">
        <h2 title="A finding that disappears does not prove what it found is fixed.">
          Compare runs
        </h2>
        {current?.report && (
          <p className="comparison-current" role="status">
            <strong>Current run</strong> · {comparisonLabel(runs, current)}
          </p>
        )}
        <label>
          Previous run
          <select
            ref={previousSelect}
            aria-label="Previous run"
            value={previous?.id ?? ""}
            onChange={(e) => onBaseline(e.target.value)}
          >
            <option value="">Choose a run</option>
            {runs
              .filter((r) => r.id !== current?.id && r.report)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {comparisonLabel(runs, r)}
                </option>
              ))}
          </select>
        </label>
        {match && match.id !== baseline && (
          <button
            className="text-link comparison-action"
            onClick={() => {
              onBaseline(match.id);
              previousSelect.current?.focus();
            }}
          >
            Use last matching run · {runPosition(runs, match)}
          </button>
        )}
        {a && importPreviousButton}
        {comparison && current && previous && (
          <button
            className="text-link comparison-action"
            onClick={() => {
              onSelectRun(previous);
              onBaseline(current.id);
            }}
          >
            Swap runs
          </button>
        )}
      </div>
      {!comparison ? (
        <Empty title="Select two runs to compare">
          <p>Check, change and check again: each run keeps its own copy.</p>
        </Empty>
      ) : (
        <>
          {current && previous && (
            <ComparisonSummary
              comparison={comparison}
              runs={runs}
              current={current}
              previous={previous}
            />
          )}
          {comparison.scopeChanged && a && b && (
            <ComparisonScope current={a} previous={b} settings={settings} />
          )}
          {comparison.changedFiles.length > 0 && current && previous && (
            <>
              <button
                className="text-link"
                aria-expanded={showFiles}
                onClick={() => setShowFiles(!showFiles)}
              >
                {showFiles ? "Hide changed files" : "Browse changed files"}
              </button>
              {showFiles && (
                <ComparisonFiles
                  key={current.id + ":" + previous.id}
                  root={root}
                  comparison={comparison}
                  onFindings={showFindings}
                  settings={settings}
                  current={current}
                  previous={previous}
                  onInspect={onInspect}
                />
              )}
            </>
          )}
          {comparison.events && current && previous && (
            <ComparisonEvents
              comparison={comparison.events}
              root={root}
              current={current}
              previous={previous}
              settings={settings}
              onInspect={onInspect}
            />
          )}
          {a && b && (
            <ComparisonProgress
              root={root}
              current={a}
              previous={b}
              settings={settings}
            />
          )}
          {current && previous && (
            <ComparisonWork
              estimates={comparison.work}
              root={root}
              current={current}
              previous={previous}
              settings={settings}
              onInspect={onInspect}
            />
          )}
          {current && previous && (
            <ComparisonFindings
              searchRef={findingSearch}
              onFilterFile={showFindings}
              root={root}
              current={current}
              previous={previous}
              added={comparison.added}
              notReported={comparison.notReported}
              settings={settings}
              onInspect={onInspect}
            />
          )}
        </>
      )}
    </>
  );
}
