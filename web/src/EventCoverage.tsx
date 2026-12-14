// SPDX-License-Identifier: MIT
import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useChanged } from "./useChanged";
import type { AnalysisResult } from "../../src/reporting/report";
import { useAnalysisPage } from "./AnalysisList";
import {
  eventCounts,
  recordedEvents,
  type EventRow,
} from "../../src/reporting/recorded-events";
import type { Span } from "../../src/shared/identity";
import type { SourceLink, useSnapshotLocation } from "./useSnapshotLocation";
import {
  closedPath,
  pathControls,
  type EventControls,
  type PathSettings,
  type EventListSettings,
} from "./useAnalysisSelection";
import {
  EventNameFilter,
  EventSearch,
  useEventMatch,
  eventTerm,
} from "./EventSearch";

const pageSize = 10;

// Switching tabs unmounts Evidence. Validate each immutable result once,
// including malformed coverage that must stay hidden.
const coverageByResult = new WeakMap<
  AnalysisResult,
  ReturnType<typeof recordedEvents>
>();

function coverageFor(result: AnalysisResult) {
  if (result.analysisKind !== "behaviour") return;
  if (!coverageByResult.has(result))
    coverageByResult.set(result, recordedEvents(result));
  return coverageByResult.get(result);
}

export type PathSource = {
  locate: ReturnType<typeof useSnapshotLocation>;
  onOpen: (span: Span) => void;
};

const closedList: EventListSettings = {
  open: false,
  filter: { query: "", exact: false },
  onlyMissing: false,
  start: 0,
};

export function EventCoverage({
  events,
  result,
  pathSource,
  sourceLink,
  onVerifyEvent,
  relatedSource,
}: {
  events: WeakMap<AnalysisResult, EventControls>;
  result: AnalysisResult;
  pathSource: PathSource;
  sourceLink: SourceLink;
  onVerifyEvent: ((name: string) => void) | undefined;
  relatedSource: ReactNode;
}) {
  // Keep keystrokes local to this card. Save committed controls for when
  // switching tabs or paging through Evidence unmounts the card.
  const [list, setList] = useState(
    () => events.get(result)?.list ?? closedList,
  );
  const [position, setPosition] = useState(
    () => events.get(result)?.path ?? closedPath,
  );
  if (useChanged([events, result])) {
    const saved = events.get(result);
    setList(saved?.list ?? closedList);
    setPosition(saved?.path ?? closedPath);
  }
  useLayoutEffect(() => {
    if (list !== closedList || position !== closedPath)
      events.set(result, { list, path: position });
  }, [events, result, list, position]);

  const coverage = coverageFor(result);
  if (!coverage) return relatedSource;
  const { rows, sampled, missing, required } = coverage;
  return (
    <>
      {required ? (
        <>
          {required.path ? (
            <p>
              <strong>Required event</strong> · <code>{required.row.name}</code>{" "}
              · Reached
            </p>
          ) : (
            <p className="coverage-failure">
              <strong>Coverage failed.</strong> Required event{" "}
              <code>{required.row.name}</code> was never enabled in any
              reachable state.
            </p>
          )}
          {sourceLink(required.row.span, "Open required event")}
        </>
      ) : (
        relatedSource
      )}
      {required?.path && (
        <ShortestPath
          steps={required.path}
          spanAt={required.spanAt}
          source={pathSource}
          path={pathControls(position, setPosition)}
        />
      )}
      <details
        open={list.open}
        onToggle={(e) => {
          const open = e.currentTarget.open;
          if (open !== list.open) setList({ ...list, open });
        }}
      >
        <summary
          onClick={(event) => {
            event.preventDefault();
            setList({ ...list, open: !list.open });
          }}
        >
          {sampled ? "Sampled events" : "Event coverage"} · {rows.length}{" "}
          {rows.length === 1 ? "event" : "events"} · {missing}{" "}
          {sampled ? "unobserved" : "never enabled"}
        </summary>
        {list.open && (
          <EventList
            list={list}
            setList={setList}
            rows={rows}
            missing={missing}
            sampled={sampled}
            sourceLink={sourceLink}
            onVerifyEvent={onVerifyEvent}
          />
        )}
      </details>
    </>
  );
}

export function ShortestPath({
  steps,
  spanAt,
  source,
  side,
  path,
}: {
  steps: string[];
  spanAt: (index: number) => Span | undefined;
  source: PathSource;
  side?: string;
  path: PathSettings;
}) {
  const { page, pager, start } = useAnalysisPage({
    ...path.paging,
    rows: steps,
    label: side ? `${side} shortest path pages` : "Shortest path pages",
    pageSize,
  });
  const length = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  const title = `${side ? "Required event · " : ""}Shortest path · ${length}`;
  return (
    <details
      className="evidence-items"
      open={path.open}
      onToggle={(e) => path.setOpen(e.currentTarget.open)}
    >
      <summary
        aria-label={side && `${title} · ${side}`}
        onClick={(event) => {
          // Source inspection can unmount Compare before the browser
          // delivers the asynchronous toggle event.
          event.preventDefault();
          path.setOpen(!path.open);
        }}
      >
        {title}
      </summary>
      {steps.length > pageSize && (
        <EventSearch
          settings={path}
          pathLabel={side ? `${side} shortest path` : "Shortest path"}
          byStep={steps}
          index={path.match}
          start={start}
          onStep={path.showMatch}
        />
      )}
      {pager}
      <ol start={start + 1}>
        {page.map((step, i) => {
          const index = start + i;
          const span = spanAt(index);
          const location = span && source.locate(span);
          const label = <code>{step}</code>;
          return (
            <li
              key={index}
              aria-current={index === path.match ? "step" : undefined}
            >
              {span && location?.available ? (
                <button
                  className="text-link"
                  title={location.label}
                  aria-label={`${step} · ${side ? side + " " : ""}step ${index + 1} · Open source ${location.label}`}
                  data-comparison-source={side && `path:${side}:${index}`}
                  onClick={() => source.onOpen(span)}
                >
                  {label}
                </button>
              ) : (
                label
              )}
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function EventList({
  list,
  setList,
  rows,
  missing,
  sampled,
  sourceLink,
  onVerifyEvent,
}: {
  list: EventListSettings;
  setList: (next: EventListSettings) => void;
  rows: EventRow[];
  missing: number;
  sampled: boolean;
  sourceLink: SourceLink;
  onVerifyEvent: ((name: string) => void) | undefined;
}) {
  const { filter, onlyMissing } = list;
  const matchesName = useEventMatch(filter.query, filter.exact);
  const matches = useMemo(
    () =>
      !matchesName && !onlyMissing
        ? rows
        : rows.filter(
            (row) =>
              (!onlyMissing || !row.transitionsTaken) &&
              (!matchesName || matchesName(row.name)),
          ),
    [rows, matchesName, onlyMissing],
  );
  const { page, pager, start } = useAnalysisPage({
    rows: matches,
    initialRow: list.start,
    onMove: (start) => setList({ ...list, start }),
    label: sampled ? "Sampled event pages" : "Event coverage pages",
    pageSize,
  });
  return (
    <div className="evidence-items">
      <p>
        {sampled
          ? "Counts include all sampled runs and event bindings. An unobserved event may still be reachable."
          : "Counts cover the reachable states of this verified model. Transitions include self-loops and separate event bindings."}
      </p>
      {rows.length > pageSize && (
        <EventNameFilter
          label="Search events"
          filter={filter}
          onChange={(next) => {
            const term = eventTerm(next);
            const changed =
              term !== eventTerm(filter) ||
              (term && next.exact !== filter.exact);
            setList({ ...list, filter: next, start: changed ? 0 : list.start });
          }}
        />
      )}
      {missing > 0 && missing < rows.length && (
        <label>
          <input
            type="checkbox"
            checked={onlyMissing}
            onChange={(e) =>
              setList({ ...list, onlyMissing: e.target.checked, start: 0 })
            }
          />{" "}
          {sampled ? "Unobserved only" : "Never enabled only"}
        </label>
      )}
      {pager}
      {!page.length && <p role="status">No matching events</p>}
      <ul>
        {page.map(({ name, enabledStates, transitionsTaken, span }, i) => (
          <li key={start + i}>
            <strong>{name}</strong> ·{" "}
            {eventCounts(enabledStates, transitionsTaken)}
            <br />
            {sourceLink(span, `Open event ${name}`)}
            {onVerifyEvent && (
              <>
                <br />
                <button
                  className="text-link"
                  aria-label={`Verify event ${name}`}
                  onClick={() => onVerifyEvent(name)}
                >
                  Verify event
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
