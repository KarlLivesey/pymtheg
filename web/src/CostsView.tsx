// SPDX-License-Identifier: MIT
// How much work a design makes: a sentence for each flow and each unit, how
// that comes about, and what the count takes the design's word for. Which words
// is decided in work-said.ts.
import { useMemo } from "react";
import {
  allWork,
  workBefore,
  type WorkSaid,
} from "../../src/reporting/work-said";
import type { AnalysisResult } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { StudioRun } from "../../src/studio/protocol";
import { AnalysisList } from "./AnalysisList";
import { narrowingSearch } from "./narrowing-search";
import { ResultLimit } from "./ResultLimits";
import type { useResultListSettings } from "./useAnalysisSelection";
import { snapshotSource } from "./useSnapshotLocation";
import "./how-much-work.css";

/** From so many on one looks for the flow one means. */
const manyFlows = 10;

const costsOf = (results: readonly AnalysisResult[] | undefined) =>
  results?.filter((one) => one.analysisKind === "cost");

export function CostsView({
  settings,
  onJump,
  root,
  current,
  runs,
  older,
}: {
  settings: ReturnType<typeof useResultListSettings>;
  onJump: (span: Span) => void;
  root: string | undefined;
  current: StudioRun | null;
  runs: readonly StudioRun[];
  /** That it is of an earlier text, in words; undefined where it is not. */
  older: string | undefined;
}) {
  const results = current?.report?.results,
    files = current?.report?.snapshot.files,
    symbols = current?.symbols;
  const { query, setQuery, start, setStart } = settings;
  const all = useMemo(() => allWork(results ?? []), [results]);
  const search = useMemo(
    () =>
      narrowingSearch(all, (rows, needle) => ({
        rows: rows.filter(({ property }) =>
          property.toLowerCase().includes(needle),
        ),
      })),
    [all],
  );
  const { rows } = search(query.trim().toLowerCase());
  /** The last check of the same file before this one. */
  const before = useMemo(() => {
    const at = runs.findIndex(({ id }) => id === current?.id);
    return costsOf(
      runs
        .slice(at + 1)
        .find(
          ({ status, report, request }) =>
            at >= 0 &&
            status === "completed" &&
            report &&
            request.file === current?.request.file,
        )?.report?.results,
    );
  }, [runs, current]);
  /** Where the design says something, or else where the declaration stands. */
  const placeOf = useMemo(() => {
    const sourceAt = snapshotSource(root, files),
      spans = new Map(symbols?.map(({ id, span }) => [id, span]));
    return ({ id, span: said }: { id: string; span?: Span | undefined }) => {
      const span = said ?? spans.get(id),
        source = span && sourceAt(span);
      return source
        ? { span, line: source.text.slice(0, span.start).split("\n").length }
        : undefined;
    };
  }, [root, files, symbols]);
  if (!all.length)
    return (
      <section className="work-said">
        <p className="work-sum">No work was counted.</p>
        <p>
          That takes an operation that says what it costs, in a unit of your
          own: <code>cost remote_calls exact 1</code>
        </p>
      </section>
    );
  return (
    <>
      {older && <p className="work-older">{older}</p>}
      {all.length >= manyFlows && (
        <div className="filter-bar">
          <input
            type="search"
            className="search"
            aria-label="Find a flow or a unit"
            placeholder="Find a flow or a unit…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      )}
      {!rows.length && <p role="status">None of that name.</p>}
      <AnalysisList
        label="Work pages"
        rows={rows}
        initialRow={start}
        onMove={setStart}
      >
        {(one) => (
          <Work
            key={one.property}
            of={one}
            before={workBefore(one, before)}
            placeOf={placeOf}
            isOlder={!!older}
            onJump={onJump}
          />
        )}
      </AnalysisList>
      <ResultLimit of="work" />
    </>
  );
}

function Work({
  of: { id, name, unit, isOver, sum, allowed, scale, how, parts, taken },
  before,
  placeOf,
  isOlder,
  onJump,
}: {
  of: WorkSaid;
  before: string | undefined;
  placeOf: (of: {
    id: string;
    span?: Span | undefined;
  }) => { span: Span; line: number } | undefined;
  /** Its lines are those of the text that was checked. */
  isOlder: boolean;
  onJump: (span: Span) => void;
}) {
  const place = placeOf({ id });
  return (
    <section className="work-said" aria-label={name}>
      <h3>
        {place ? (
          <button
            type="button"
            className="text-link"
            onClick={() => onJump(place.span)}
          >
            {name}
          </button>
        ) : (
          name
        )}
      </h3>
      <p className="work-sum">
        {unit}: <span className={isOver ? "over" : undefined}>{sum}</span>{" "}
        {allowed}
      </p>
      {scale && <Scale {...scale} />}
      {how.map((words) => (
        <p key={words}>{words}</p>
      ))}
      {before && <p className="muted">{before}</p>}
      {(parts.length > 0 || taken.length > 0) && (
        <div className="your-word">
          <h4>It takes your word for this</h4>
          <ul>
            {[...parts, ...taken].map((part) => {
              const at = placeOf(part);
              return (
                <li key={`${part.id} ${part.words} ${part.span?.start}`}>
                  {part.name && <strong>{part.name}</strong>} {part.words}
                  {at && (
                    <>
                      {" "}
                      (
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => onJump(at.span)}
                      >
                        {isOlder && "then "}line {at.line.toLocaleString("en")}
                      </button>
                      )
                    </>
                  )}
                  .
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Both numbers on one line, which ends at the larger. The sentence says them:
 * for who hears the page this is nothing more. */
function Scale({ most, allowed }: { most: number; allowed: number }) {
  const end = Math.max(most, allowed, 1);
  return (
    <div
      className={`work-scale ${most > allowed ? "over" : ""}`}
      aria-hidden="true"
    >
      <i style={{ width: `${(most / end) * 100}%` }} />
      <b style={{ left: `${(allowed / end) * 100}%` }} />
    </div>
  );
}
