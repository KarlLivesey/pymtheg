// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import {
  compareCost,
  costMaximum,
  matchCosts,
} from "../../src/reporting/compare";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import type { StudioRun } from "../../src/studio/protocol";
import type { Span } from "../../src/shared/identity";
import { AnalysisList } from "./AnalysisList";
import { relativePath } from "./app-helpers";
import { narrowingSearch } from "./narrowing-search";
import { useWorkSource } from "./useWorkSource";
import { WorkDerivation } from "./WorkDerivation";
import type { useComparisonSettings } from "./useAnalysisSelection";

export function workComparison(current: Report, previous: Report) {
  const work: {
    r: AnalysisResult;
    prior: AnalysisResult;
    c: ReturnType<typeof compareCost>;
  }[] = [];
  const singles: { result: AnalysisResult; side: "current" | "previous" }[] =
    [];
  matchCosts(
    current,
    previous,
    (r, prior) => work.push({ r, prior, c: compareCost(r, prior) }),
    (result, side) => singles.push({ result, side }),
  );
  return { work, singles };
}

function workSearch<T>(
  rows: T[],
  root: string | undefined,
  result: (row: T) => AnalysisResult,
) {
  return narrowingSearch(rows, (candidates, needle) => ({
    rows: needle
      ? candidates.filter((row) =>
          workLabel(root, result(row)).toLowerCase().includes(needle),
        )
      : candidates,
  }));
}

export function ComparisonWork({
  estimates,
  root,
  current,
  previous,
  settings,
  onInspect,
}: {
  estimates: ReturnType<typeof workComparison>;
  root: string | undefined;
  current: StudioRun;
  previous: StudioRun;
  settings: ReturnType<typeof useComparisonSettings>;
  onInspect: (run: StudioRun, span: Span) => void;
}) {
  const { showUnchanged, setShowUnchanged, workQuery, setWorkQuery } = settings;
  const needle = workQuery.trim().toLowerCase();
  const search = useMemo(
    () => ({
      paired: workSearch(estimates.work, root, ({ r }) => r),
      unpaired: workSearch(estimates.singles, root, ({ result }) => result),
    }),
    [estimates, root],
  );
  const work = search.paired(needle).rows;
  const singles = search.unpaired(needle).rows;
  const changes = useMemo(
    () => work.filter(({ c }) => !c.comparable || c.difference !== "0"),
    [work],
  );
  const shown = showUnchanged ? work : changes;
  const hasWork = estimates.work.length > 0 || estimates.singles.length > 0;
  const currentSource = useWorkSource(
    root,
    hasWork ? current : null,
    "Current",
    onInspect,
  );
  const previousSource = useWorkSource(
    root,
    hasWork ? previous : null,
    "Previous",
    onInspect,
  );
  const count = work.length + singles.length;
  const hidden = work.length - shown.length;
  return (
    <>
      <h3>Work changes and scope differences</h3>
      {(hasWork || workQuery) && (
        <input
          type="search"
          className="search"
          aria-label="Search compared work"
          placeholder="Search by file, component or metric…"
          value={workQuery}
          onChange={(event) => setWorkQuery(event.target.value)}
        />
      )}
      <label className="compare-toggle">
        <input
          type="checkbox"
          checked={showUnchanged}
          onChange={(e) => setShowUnchanged(e.target.checked)}
        />{" "}
        Show unchanged work estimates ({work.length - changes.length})
      </label>
      {needle ? (
        <p role="status">
          {count === 0
            ? "No matching work estimates."
            : `${count} matching work estimate${count === 1 ? "" : "s"}.`}
          {hidden > 0 &&
            ` ${hidden} hidden. Select Show unchanged work estimates to see them.`}
        </p>
      ) : (
        !shown.length && (
          <p>
            {!work.length
              ? "No matching work estimates are available in both runs."
              : "The paired work estimates have unchanged bounds."}
          </p>
        )
      )}
      <AnalysisList
        label="Work comparison pages"
        rows={shown}
        {...settings.paging("paired")}
      >
        {({ r, prior, c }) => {
          return (
            <article
              className="comparison-cost"
              key={`${previous.id}:${current.id}:${r.propertyId}`}
            >
              <h4>
                {r.propertyId.split("#").at(-1)?.split("/cost/")[0]} ·{" "}
                {c.metric}
              </h4>
              <div className="compare-values">
                <span>
                  <small>Previous</small>
                  <b>{c.previousExpression}</b>
                  <span>{c.previousMaximum ?? "unknown"} maximum</span>
                  {previousSource(r.propertyId)}
                </span>
                <span aria-hidden="true">→</span>
                <span>
                  <small>Current</small>
                  <b>{c.currentExpression}</b>
                  <span>{c.currentMaximum ?? "unknown"} maximum</span>
                  {currentSource(r.propertyId)}
                </span>
              </div>
              {c.comparable ? (
                <p>
                  {c.difference === "0"
                    ? "The numeric bound is unchanged."
                    : `The upper bound changed by ${c.difference} ${c.metric}.`}{" "}
                  Input bounds and cost assumptions match.
                </p>
              ) : (
                <p className="comparison-warning">
                  Not directly comparable: {c.reasons.join("; ")}. No reduction
                  is claimed.
                </p>
              )}
              <WorkDerivation result={prior} side="Previous" root={root} />
              <WorkDerivation result={r} side="Current" root={root} />
            </article>
          );
        }}
      </AnalysisList>
      {singles.length > 0 && (
        <section aria-label="Work estimates in one run">
          <h3>Work estimates in one run ({singles.length})</h3>
          <p>
            A missing estimate can reflect different check coverage. It does not
            mean zero work.
          </p>
          <AnalysisList
            label="Unpaired work pages"
            rows={singles}
            {...settings.paging("unpaired")}
          >
            {({ result, side }) => (
              <article
                className="comparison-file"
                key={`${side === "current" ? current.id : previous.id}:${result.propertyId}`}
              >
                <strong>{workLabel(root, result)}</strong>
                <span>
                  {side === "current"
                    ? "Current run only"
                    : "Previous run only"}{" "}
                  · {result.completion}
                </span>
                <span>
                  Reported maximum:{" "}
                  {costMaximum(result)?.toString() ?? "unknown"}
                </span>
                {side === "current"
                  ? currentSource(result.propertyId)
                  : previousSource(result.propertyId)}
                <WorkDerivation
                  result={result}
                  side={side === "current" ? "Current" : "Previous"}
                  root={root}
                />
              </article>
            )}
          </AnalysisList>
        </section>
      )}
    </>
  );
}

function workLabel(root: string | undefined, result: AnalysisResult) {
  return relativePath(root, result.propertyId).replace(
    /\/cost\/([^/]+)$/,
    " · $1",
  );
}
