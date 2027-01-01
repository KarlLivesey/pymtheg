// SPDX-License-Identifier: MIT
// What a run settled, for somebody who asks whether they can rely on it: first
// what is not known, then what is broken, what holds, what that takes for
// granted, and how far it was tried. What stands in which of them, and its
// words, is decided in checked-said.ts.
import { Fragment, useCallback, useMemo, type ReactNode } from "react";
import {
  bySame,
  checkedSaid,
  isOfName,
  noProof,
  notRecorded,
  ofTheDesign,
  type Broken,
  openBySame,
  type Of,
  type StillOpen,
} from "../../src/reporting/checked-said";
import {
  looksNotAt,
  takesAllInReach,
  takesForGranted,
} from "../../src/reporting/taken-sentence";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import { displayProjectPaths } from "../../src/shared/display-paths";
import type { Finding } from "../../src/shared/finding";
import type { Span } from "../../src/shared/identity";
import type { SymbolView } from "../../src/studio/protocol";
import { useAnalysisPage } from "./AnalysisList";
import { EventCoverage, type PathSource } from "./EventCoverage";
import {
  isEventuallyRule,
  ProgressAssumptions,
  recordedFairEvents,
} from "./ProgressAssumptions";
import { ReplayInputs, type ReplayRun } from "./ReplayInputs";
import { TraceLink, traceTargets } from "./TraceLink";
import { Bracketed, fewRows, Names, Part, Rows } from "./CheckedParts";
import { Empty } from "./ui/Empty";
import type { useEvidenceSettings } from "./useAnalysisSelection";
import type { SourceLink } from "./useSnapshotLocation";
import "./how-much-work.css";
import "./what-was-checked.css";

/** From so many on one looks for the flow one means. */
const manyOwners = 10;
/** So many of those that are open for one reason stand there first. */
const fewOwners = 3;
/** So many lines stand behind one sentence; the others can be found by it. */
const mostPlaces = 12;

export function CheckedView({
  settings,
  trial,
  report,
  file,
  symbols,
  titleOf,
  sourceLink,
  pathSource,
  older,
  onWork,
  onVerify,
  onVerifyEvent,
  onTrace,
  projectRoot,
}: {
  settings: ReturnType<typeof useEvidenceSettings>;
  trial: ReplayRun | undefined;
  report: Report | null;
  /** The one that was checked, whole: a place in another one names that. */
  file: string;
  symbols: SymbolView[];
  /** What was found in few words, as it stands beside its line. */
  titleOf: (finding: Finding) => string;
  sourceLink: SourceLink;
  pathSource: PathSource;
  /** That it is of an earlier text, in words; undefined where it is not. */
  older: string | undefined;
  /** To how much work it is. */
  onWork: () => void;
  /** Goes through every state; undefined where that cannot be asked now. */
  onVerify: (() => void) | undefined;
  onVerifyEvent: ((name: string) => void) | undefined;
  onTrace: (propertyId: string) => void;
  projectRoot: string;
}) {
  const results = report?.results;
  const { locate } = pathSource;
  const placeOf = useCallback(
    (span: Span) => {
      const { path, line } = locate(span);
      return line === undefined ? undefined : { file: path, line };
    },
    [locate],
  );
  const needle = settings.query.trim().toLowerCase();
  const whole = useMemo(
    () => checkedSaid(results ?? [], placeOf),
    [results, placeOf],
  );
  /** Of the flow or machine one looks for: also what that takes for granted, and
   * how far it was tried. */
  const said = useMemo(
    () =>
      needle
        ? checkedSaid(
            (results ?? []).filter((one) => isOfName(one, needle)),
            placeOf,
          )
        : whole,
    [whole, results, needle, placeOf],
  );
  const { open, openWork, broken, holds, notBroken } = said;
  const owners = useMemo(() => {
    const byId = new Map<string, SymbolView | null>();
    for (const symbol of symbols)
      byId.set(symbol.id, byId.has(symbol.id) ? null : symbol);
    return byId;
  }, [symbols]);
  if (!results?.length)
    return (
      <Empty title={report ? "No checks in this report" : "No report yet"}>
        <p>
          {report
            ? "Open Findings to review any issues recorded for this run."
            : "Run a check or import a report to see what was checked."}
        </p>
      </Empty>
    );
  const place = (span: Span | undefined) => {
    const at = span && pathSource.locate(span);
    if (!span || !at?.available) return null;
    const line = `${older ? "then " : ""}line ${at.line!.toLocaleString("en")}`;
    return (
      <button
        type="button"
        className="text-link"
        onClick={() => pathSource.onOpen(span)}
      >
        {span.file === file ? line : `${at.path}, ${line}`}
      </button>
    );
  };
  /** A declaration by its name, which leads to it. */
  const named = ({ id, name }: { id: string; name: string }) => {
    const span = owners.get(id)?.span;
    return span && pathSource.locate(span).available ? (
      <button
        type="button"
        className="text-link"
        onClick={() => pathSource.onOpen(span)}
      >
        {name}
      </button>
    ) : (
      name
    );
  };
  const names = (all: readonly Pick<Of, "id" | "name">[]) => (
    <Names all={all.map(named)} />
  );
  /** In the words that stand beside the line in the text, with that line; the
   * same of several lines once. */
  const wrongWith = ({ what, result }: Broken) => {
    const found = new Map<string, ReactNode[]>();
    for (const one of result.diagnostics) {
      if (one.severity !== "error") continue;
      const says = titleOf(one),
        places = found.get(says) ?? [];
      places.push(place(one.span));
      found.set(says, places);
    }
    if (!found.size) return what;
    return [...found].map(([says, places], i) => (
      <Fragment key={says}>
        {i > 0 && " · "}
        {says} <Bracketed all={places.filter(Boolean)} />
      </Fragment>
    ));
  };
  const traces = traceTargets(results);
  const count = new Set([
    ...whole.open.flatMap(({ stop, of }) =>
      [...(stop ? [stop.first] : []), ...of].map(({ id }) => id),
    ),
    ...[
      ...whole.broken,
      ...whole.holds,
      ...whole.notBroken,
      ...whole.openWork,
    ].map(({ id }) => id),
  ]).size;
  const workOpen = openWork.length > 0 && (
    <p>
      <button type="button" className="text-link" onClick={onWork}>
        How much work
      </button>{" "}
      {openWork.length === 1 ? (
        <>{names(openWork)} takes</>
      ) : (
        <>these take: {names(openWork)}</>
      )}
    </p>
  );
  const openAlone = ({ says, stop, of }: StillOpen) => (
    <>
      <p className="checker-says">
        {stop ? (
          <>
            {named(stop.first)}
            {says.slice(stop.first.name.length)}{" "}
            {stop.at && locate(stop.at).available ? (
              <button
                type="button"
                className="text-link"
                onClick={() => pathSource.onOpen(stop.at!)}
              >
                {stop.nextStep}
              </button>
            ) : (
              stop.nextStep
            )}
            {stop.more}
          </>
        ) : (
          displayProjectPaths(says, projectRoot)
        )}
      </p>
      {stop ? (
        of.length > 0 && <p>Waiting for that too: {names(of)}</p>
      ) : (
        <Rows rows={of} most={fewOwners} label="Not known of these: pages">
          {held}
        </Rows>
      )}
    </>
  );
  /** Under the sentence that is so of all of them. */
  const openShort = ({ stop, of }: StillOpen) => (
    <>
      {named(stop!.first)}
      {stop!.what && `: "${stop!.what}"`}{" "}
      <Bracketed all={[place(stop!.at)].filter(Boolean)} />
      {stop!.more}
      {of.length > 0 && <> · waiting for that too: {names(of)}</>}
    </>
  );
  const heldBySame = ({ says, of }: ReturnType<typeof bySame>[number]) => (
    <>
      {of.length > 1 ? (
        <>
          {says}: {names(of)}
        </>
      ) : (
        <>
          {names(of)}: {says}
        </>
      )}
    </>
  );
  const held = (one: Of) => (
    <>
      {named(one)}: {one.says.join(" · ")}
    </>
  );
  const behaviour = results.filter(
    (one) =>
      one.analysisKind === "behaviour" && (!needle || isOfName(one, needle)),
  );
  // What a rule takes for granted of how things go on, of a run that did not
  // record it with the rest.
  const rules = behaviour.filter(
    (one) => !one.takes && isEventuallyRule(one) && recordedFairEvents(one),
  );
  return (
    <div className="checked">
      {older && <p className="work-older">{older}</p>}
      {count >= manyOwners && (
        <div className="filter-bar">
          <input
            type="search"
            className="search"
            aria-label="Find a flow or a machine"
            placeholder="Find a flow or a machine…"
            value={settings.query}
            onChange={(event) => settings.setQuery(event.target.value)}
          />
        </div>
      )}
      {needle &&
        ![open, openWork, broken, holds, notBroken].some(
          (one) => one.length,
        ) && <p role="status">None of that name.</p>}
      <Part
        title="Not known"
        rows={openBySame(open)}
        foot={workOpen}
        isFootAlone
      >
        {({ says, all }) =>
          says ? (
            <>
              <p className="checker-says">{says}</p>
              <Rows rows={all} most={fewRows} label={`${says} pages`}>
                {openShort}
              </Rows>
            </>
          ) : (
            openAlone(all[0]!)
          )
        }
      </Part>
      <Part title="What does not hold" rows={broken}>
        {(one) => (
          <>
            <p>
              {named(one)}: {wrongWith(one)}
              {traces.has(one.result) && (
                <>
                  {" "}
                  <TraceLink result={one.result} onTrace={onTrace} />
                </>
              )}
            </p>
            <ReplayInputs
              result={one.result}
              trial={trial && { ...trial, owners }}
              root={projectRoot}
              sourceLink={sourceLink}
            />
          </>
        )}
      </Part>
      <Part title="What holds" rows={bySame(holds)}>
        {heldBySame}
      </Part>
      <Part
        title={`Not broken in ${said.samples.toLocaleString("en")} samples`}
        rows={bySame(notBroken)}
        foot={
          <p>
            {noProof}{" "}
            {onVerify && (
              <button type="button" className="text-link" onClick={onVerify}>
                Go through every state
              </button>
            )}
          </p>
        }
      >
        {heldBySame}
      </Part>
      <Taken said={said} place={place} rules={rules} />
      {said.tried.length > 0 && (
        <section aria-label="How far it was tried">
          <h3>How far it was tried</h3>
          {said.tried.map((one) => (
            <div key={one.id + one.says}>
              <p>
                {named(one)}: {one.says}
              </p>
              {one.within.length > 0 && (
                <p className="muted">{one.within.join(" · ")}</p>
              )}
            </div>
          ))}
          {behaviour.map((result) => (
            <EventCoverage
              key={result.propertyId}
              events={settings.events}
              pathSource={pathSource}
              result={result}
              sourceLink={sourceLink}
              onVerifyEvent={onVerifyEvent}
              relatedSource={null}
            />
          ))}
        </section>
      )}
      <Part title={looksNotAt} rows={said.leftOut}>
        {({ says, of }) => (
          <>
            {says}{" "}
            <span className="muted">
              <Bracketed
                all={of.slice(0, fewRows).map(named)}
                more={
                  of.length > fewRows &&
                  ` and ${(of.length - fewRows).toLocaleString("en")} more`
                }
              />
            </span>
          </>
        )}
      </Part>
      <p className="muted">{ofTheDesign}</p>
      <Details results={results} notes={said.notes} projectRoot={projectRoot} />
    </div>
  );
}

/** Never folded away: if one of these is wrong, so is what holds. */
function Taken({
  said: { takes, isAllInReach, isUnrecorded },
  place,
  rules,
}: {
  said: ReturnType<typeof checkedSaid>;
  place: (span: Span | undefined) => ReactNode;
  rules: readonly AnalysisResult[];
}) {
  const { page, pager, start } = useAnalysisPage({
    label: "What it takes for granted: pages",
    rows: takes,
    pageSize: 30,
  });
  if (!takes.length && !isUnrecorded && !rules.length) return null;
  return (
    <section className="your-word" aria-label={takesForGranted}>
      {takes.length > 0 && (
        <>
          <h3>{takesForGranted}</h3>
          {pager}
          <ul>
            {page.map(({ says, taken }, i) => {
              const places = taken
                .slice(0, mostPlaces)
                .map(({ span }) => place(span))
                .filter(Boolean);
              return (
                <li key={start + i}>
                  {says}
                  {places.length > 0 && (
                    <>
                      {" "}
                      <Bracketed
                        all={places}
                        more={taken.length > mostPlaces && ", …"}
                      />
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          {isAllInReach && <p>{takesAllInReach}</p>}
        </>
      )}
      {rules.map((result) => (
        <ProgressAssumptions key={result.propertyId} result={result} />
      ))}
      {isUnrecorded && <p>{notRecorded}</p>}
    </section>
  );
}

/** What nobody needs who reads the panel, and somebody who compares two runs. */
function Details({
  results,
  notes,
  projectRoot,
}: {
  results: readonly AnalysisResult[];
  notes: readonly string[];
  projectRoot: string;
}) {
  const [{ scope, toolVersions }] = results as [AnalysisResult],
    seeds = new Set(results.flatMap((one) => one.scope.seed ?? [])),
    limits = new Set(
      results.flatMap((one) =>
        Object.entries(one.scope.bounds ?? {}).map(
          ([name, value]) => `${name} ${value}`,
        ),
      ),
    );
  const { page, pager } = useAnalysisPage({
    label: "Notes of the checker: pages",
    rows: notes,
    pageSize: 30,
  });
  return (
    <details className="checked-details">
      <summary>Details</summary>
      <p>
        Snapshot <code>{scope.snapshotHash.slice(0, 12)}</code>
      </p>
      <p>
        {Object.entries(toolVersions)
          .map(([name, version]) => `${name} ${version}`)
          .join(" · ")}
      </p>
      {seeds.size > 0 && <p>Seed: {[...seeds].join(", ")}</p>}
      {limits.size > 0 && <p>{[...limits].join(" · ")}</p>}
      {notes.length > 0 && (
        <>
          <h4>What the checker notes</h4>
          {pager}
          <ul>
            {page.map((note) => (
              <li key={note}>{displayProjectPaths(note, projectRoot)}</li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
