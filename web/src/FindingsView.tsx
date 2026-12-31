// SPDX-License-Identifier: MIT
// The findings of a run: their rows, a filter where there are many, and at the
// end those of the files that use this one.
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  findingPresenter,
  scenarioGuidance,
} from "../../src/reporting/explain";
import {
  findingAt,
  countRows,
  groupFindings,
  foldedOf,
  titlesOf,
  type FindingPlace,
} from "../../src/reporting/finding-list";
import type { Report } from "../../src/reporting/report";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import { absolutePath, basename, relativePath } from "./app-helpers";
import { FindingDetail } from "./FindingDetail";
import {
  FindingFileFilter,
  FindingSeverityFilter,
  multipleFindingFiles,
  selectFindings,
} from "./FindingFilters";
import { FindingRows } from "./FindingRows";
import type { SourceRange } from "./run-navigation";
import { narrowingSearch } from "./narrowing-search";
import { findingTraces, TraceLink, traceTargets } from "./TraceLink";
import { Empty } from "./ui/Empty";
import { useOpenFinding } from "./useOpenFinding";
import { snapshotSource } from "./useSnapshotLocation";
import { ResultLimits } from "./ResultLimits";

/** Fewer are seen as they are, without a filter. */
const filteredFrom = 10;
const none: readonly Finding[] = [];

function searchFindings(rows: Finding[], needle: string) {
  if (!needle) return { rows };
  return {
    rows: rows.filter((d) =>
      `${d.code} ${d.message} ${d.span.file}`.toLowerCase().includes(needle),
    ),
  };
}

export function FindingsView({
  root,
  report,
  isChecking,
  file,
  isOlder,
  goneTo,
  isFollowed,
  isAlone,
  onLeave,
  filter,
  onFilter,
  findingFile,
  onFindingFile,
  tracedOnly,
  onTracedOnly,
  onResetFilters,
  query,
  onQuery,
  onJump,
  onTrace,
  onEditScenario,
  onReviewResults,
  onCheck,
}: {
  root: string | undefined;
  report: Report | null;
  /** A check is on its way, and says how far it is. */
  isChecking: boolean;
  file: string;
  /** It is not of the text as it is now. */
  isOlder: boolean;
  /** Where the text went last; another object each time. */
  goneTo: SourceRange | null;
  /** Whether the text goes along with the open row. */
  isFollowed: boolean;
  /** The text is not seen beside it. */
  isAlone: boolean;
  /** Escape with no row open. */
  onLeave: () => void;
  filter: string;
  onFilter: (filter: string) => void;
  findingFile: string | null;
  onFindingFile: (path: string | null) => void;
  tracedOnly: boolean;
  onTracedOnly: (value: boolean) => void;
  onResetFilters: () => void;
  query: string;
  onQuery: (query: string) => void;
  onJump: (span: Span, isAlong?: boolean) => void;
  onTrace: (propertyId: string) => void;
  onEditScenario: (() => void) | undefined;
  onReviewResults: () => void;
  onCheck: () => void;
}) {
  const filtered =
    filter !== "all" || findingFile !== null || query !== "" || tracedOnly;
  const [all, following] = useMemo(() => {
    if (!report) return [none, none] as const;
    // Whoever looks for something is shown it, also what is folded else.
    if (filtered) return [report.diagnostics, none] as const;
    const isFolded = foldedOf(report);
    return [
      report.diagnostics.filter((one) => !isFolded(one)),
      report.diagnostics.filter(isFolded),
    ] as const;
  }, [report, filtered]);
  const results = report?.results;
  const consumers = report?.consumers;
  const traceFor = useMemo(() => findingTraces(results), [results]);
  const searchRef = useRef<HTMLInputElement>(null);
  const multipleFiles = useMemo(() => multipleFindingFiles([...all]), [all]);
  const selected = useMemo(() => {
    const rows = selectFindings([...all], filter, findingFile);
    return tracedOnly ? rows.filter(traceFor) : rows;
  }, [all, filter, findingFile, tracedOnly, traceFor]);
  const counts = useMemo(
    () => (report ? countRows(all, titlesOf(report)) : { faults: 0, looks: 0 }),
    [all, report],
  );
  const hasBothKinds = counts.faults > 0 && counts.looks > 0;
  const openPath = absolutePath(root, file);
  const offerOpenFile = useMemo(
    () =>
      multipleFiles &&
      findingFile === null &&
      !!file &&
      selected.some((d) => d.span.file === openPath),
    [multipleFiles, findingFile, file, selected, openPath],
  );
  function selectFile(path: string | null) {
    onFindingFile(path);
    if (path !== null) onQuery("");
    searchRef.current?.focus();
  }
  const search = useMemo(
    () => narrowingSearch(selected, searchFindings),
    [selected],
  );
  const { rows: findings } = search(query.toLowerCase());
  const sourceAt = useMemo(
    () => snapshotSource(root, report?.snapshot.files),
    [report, root],
  );
  const explain = useMemo(
    () => (report ? findingPresenter(report, sourceAt) : null),
    [report, sourceAt],
  );
  const grouped = useCallback(
    (of: readonly Finding[]) =>
      explain
        ? groupFindings(of, explain, ({ span }) => sourceAt(span)?.text)
        : [],
    [explain, sourceAt],
  );
  const own = useMemo(() => grouped(findings), [grouped, findings]);
  const ofUsers = useMemo(
    () => grouped(consumers?.diagnostics ?? []),
    [grouped, consumers],
  );
  const thatFollow = useMemo(() => grouped(following), [grouped, following]);
  const everyone = useMemo(
    () => [...own, ...thatFollow, ...ofUsers],
    [own, thatFollow, ofUsers],
  );
  const list = useRef<HTMLDivElement>(null);
  // Asked for from the head or the text, a finding is not kept back by what one
  // had looked for before.
  const wentTo = useRef(goneTo);
  // Which one is meant is settled here, once: a press can come when another
  // check has ended and is not drawn yet, and two can stand at one place.
  const span = goneTo?.finding,
    others = consumers?.diagnostics ?? none;
  const asked = useMemo(
    () => span && findingAt([...all, ...others], span),
    [all, others, span],
  );
  const giveWay = useEffectEvent(() => {
    if (asked && all.includes(asked) && !findings.includes(asked))
      onResetFilters();
  });
  useEffect(() => {
    if (wentTo.current === goneTo) return;
    wentTo.current = goneTo;
    giveWay();
  }, [goneTo]);
  // Its rows are there only while they are seen: the keys go to what is.
  const [areUsersOpen, setUsersOpen] = useState(false);
  const { open, select, keys } = useOpenFinding(list, everyone, {
    goneTo,
    asked,
    file: openPath,
    follow: isFollowed ? (span) => onJump(span, true) : undefined,
    onLeave,
  });
  const detail = (isOwn: boolean, { finding }: FindingPlace) =>
    explain && (
      <FindingDetail
        finding={finding}
        isElsewhere={finding.span.file !== openPath}
        explain={explain}
        text={isAlone ? sourceAt(finding.span)?.text : undefined}
        onJump={onJump}
        actions={
          <>
            {isOwn && (
              <TraceLink result={traceFor(finding)} onTrace={onTrace} />
            )}
            {isOwn && onEditScenario && scenarioGuidance(finding) && (
              <button className="text-link" onClick={onEditScenario}>
                Edit run scenario
              </button>
            )}
            {isOwn && multipleFiles && findingFile === null && (
              <button
                className="text-link"
                onClick={() => selectFile(finding.span.file)}
              >
                Only this file · {relativePath(root, finding.span.file)}
              </button>
            )}
          </>
        }
      />
    );
  const rows = { open, isOlder, file: openPath, onOpen: select };
  return (
    <div
      ref={list}
      className="findings-view"
      onFocus={keys.onFocus}
      onKeyDown={keys.onKeyDown}
    >
      {(all.length >= filteredFrom || filtered) && (
        <div className="filter-bar finding-filters">
          {(hasBothKinds || filter !== "all") && (
            <FindingSeverityFilter
              counts={counts}
              value={filter}
              onChange={onFilter}
            />
          )}
          <input
            ref={searchRef}
            className="search"
            aria-label="Search findings"
            placeholder="Search findings…"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
          />
          {offerOpenFile && (
            <button
              className="text-link finding-file"
              onClick={() => selectFile(openPath)}
            >
              Open file only · {file}
            </button>
          )}
          {traceTargets(results).size > 0 && (
            <label className="compare-toggle">
              <input
                type="checkbox"
                checked={tracedOnly}
                onChange={(event) => onTracedOnly(event.target.checked)}
              />
              With a trace
            </label>
          )}
        </div>
      )}
      {findingFile !== null && (
        <FindingFileFilter
          path={relativePath(root, findingFile)}
          onClear={() => selectFile(null)}
        />
      )}
      <div className="muted" role="status">
        {filtered &&
          all.length > 0 &&
          `Matching findings · ${own.length} of ${counts.faults + counts.looks}`}
      </div>
      {own.length > 0 && (
        <FindingRows
          {...rows}
          label="Findings"
          groups={own}
          detail={(place) => detail(true, place)}
        />
      )}
      {thatFollow.length > 0 && (
        <details className="findings-follow">
          <summary data-row="">
            {thatFollow.length.toLocaleString("en")} more may follow from what
            is wrong here.
          </summary>
          <FindingRows
            {...rows}
            label="Findings that may follow from others"
            groups={thatFollow}
            detail={(place) => detail(true, place)}
          />
        </details>
      )}
      {findings.length === 0 && all.length > 0 && (
        <Empty title="No findings in this view">
          <button
            className="button"
            onClick={() => {
              onResetFilters();
              searchRef.current?.focus();
            }}
          >
            Clear all filters
          </button>
        </Empty>
      )}
      {all.length === 0 && report?.session.state === "Cancelled" && (
        <Empty title="The run stopped before it finished">
          {report.results.length ? (
            <button className="button" onClick={onReviewResults}>
              Review partial results
            </button>
          ) : (
            <p>
              No results were recorded. Choose Check design to check the current
              source.
            </p>
          )}
        </Empty>
      )}
      {!report && !isChecking && (
        <Empty title="No result to show">
          <p>
            A check says what is wrong in this design, and what it leaves open.
          </p>
          <button className="button primary" onClick={onCheck} disabled={!file}>
            Check it
          </button>
        </Empty>
      )}
      {consumers && consumers.diagnostics.length > 0 && (
        <details
          className="consumer-findings"
          open={areUsersOpen}
          onToggle={(event) => setUsersOpen(event.currentTarget.open)}
        >
          <summary data-row="">
            {ofUsers.length.toLocaleString("en")} {all.length > 0 && "more "}in
            files that use this one
          </summary>
          <p>
            They import this design, or name something that may be in it. What
            is found there does not change how this file’s check went.
          </p>
          {!!consumers.incompleteFiles?.length && (
            <p>
              Caller checks are incomplete for{" "}
              {consumers.incompleteFiles
                .map((path) => basename(path))
                .join(", ")}
              . Repair these source files to discover their callers and
              obligations.
            </p>
          )}
          {areUsersOpen && (
            <FindingRows
              {...rows}
              label="Findings in files that use this one"
              groups={ofUsers}
              detail={(place) => detail(false, place)}
            />
          )}
        </details>
      )}
      {report && <ResultLimits of={["check", "gone"]} />}
    </div>
  );
}
