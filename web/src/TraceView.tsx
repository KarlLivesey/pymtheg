// SPDX-License-Identifier: MIT
// Trace: how it comes to that a rule is broken, step by step, and what the
// rule says.
import { useEffect, useMemo, useRef, useState } from "react";
import { findingPresenter } from "../../src/reporting/explain";
import type { AnalysisResult, Report } from "../../src/reporting/report";
import {
  isLong,
  statementLine,
  furtherSteps,
  stepsShown,
  wayOf,
  type Way,
  type WayStep,
} from "../../src/reporting/trace-way";
import { sentenceText } from "../../src/reporting/sentence";
import type { Span } from "../../src/shared/identity";
import { counted, short } from "./app-helpers";
import { columnsOf, TraceSteps, wayValue } from "./TraceSteps";
import { traceTargets } from "./TraceLink";
import type { TraceSettings } from "./useAnalysisSelection";
import { snapshotSource } from "./useSnapshotLocation";
import { SentenceText } from "./steps/SentenceText";
import { Empty } from "./ui/Empty";
import "./trace-way.css";

/** So many things that stay as they are stand in a sentence. */
const mostStaying = 4;
/** A letter is about half as wide as it is high. */
const letter = 0.55;

/** How many letters go into a line of the element. */
function useLetters() {
  const place = useRef<HTMLDivElement>(null);
  const [letters, setLetters] = useState(0);
  useEffect(() => {
    const element = place.current;
    if (!element) return;
    const room = new ResizeObserver(() => {
      const { fontSize } = getComputedStyle(element);
      setLetters(
        Math.floor(element.clientWidth / (parseFloat(fontSize) * letter)),
      );
    });
    room.observe(element);
    return () => room.disconnect();
  }, []);
  return [place, letters] as const;
}

export function TraceView({
  report,
  root,
  settings,
  selectedResult,
  onSelectResult,
  traceIndex,
  onTraceIndex,
  onJump,
}: {
  report: Report | null;
  root: string | undefined;
  settings: TraceSettings;
  selectedResult: string;
  onSelectResult: (propertyId: string) => void;
  traceIndex: number;
  onTraceIndex: (index: number) => void;
  onJump: (span: Span) => void;
}) {
  const results = report?.results;
  const traces = useMemo(() => Array.from(traceTargets(results)), [results]);
  const result =
    traces.find((one) => one.propertyId === selectedResult) ?? traces[0];
  const explain = useMemo(() => report && findingPresenter(report), [report]);
  /** What is wrong, as the list of findings says it. */
  const titleOf = ({ diagnostics: [first], propertyId }: AnalysisResult) =>
    first && explain
      ? explain({ ...first, related: [] }).title
      : short(propertyId);
  const files = report?.snapshot.files;
  const sourceAt = useMemo(() => snapshotSource(root, files), [root, files]);
  if (!result)
    return (
      <Empty title="No steps to show">
        <p>
          Where trying a design out finds that a rule can be broken, the steps
          that lead to it stand here.
        </p>
      </Empty>
    );
  return (
    <div className="trace-way">
      {traces.length > 1 && (
        <select
          aria-label="Which of them"
          value={result.propertyId}
          onChange={(event) => {
            onSelectResult(event.target.value);
            onTraceIndex(0);
          }}
        >
          {traces.map((one) => (
            <option value={one.propertyId} key={one.propertyId}>
              {titleOf(one)}
            </option>
          ))}
        </select>
      )}
      <TheWay
        key={result.propertyId}
        result={result}
        title={titleOf(result)}
        textOf={(span) => sourceAt(span)?.text.slice(span.start, span.end)}
        lineOf={(span) => {
          const source = sourceAt(span);
          return source && source.text.slice(0, span.start).split("\n").length;
        }}
        settings={settings}
        chosen={traceIndex}
        onStep={({ index }, span) => {
          onTraceIndex(index);
          onJump(span);
        }}
        onJump={onJump}
      />
    </div>
  );
}

function TheWay({
  result,
  title,
  textOf,
  lineOf,
  settings,
  chosen,
  onStep,
  onJump,
}: {
  result: AnalysisResult;
  title: string;
  /** Undefined: that text was not kept. */
  textOf: (span: Span) => string | undefined;
  lineOf: (span: Span) => number | undefined;
  settings: TraceSettings;
  chosen: number;
  onStep: (step: WayStep, span: Span) => void;
  onJump: (span: Span) => void;
}) {
  const [place, letters] = useLetters();
  const way = wayOf(result.witnessOrDerivation);
  const { asked, setAsked, follow, setFollow, event, setEvent } = settings;
  if (!way) return null;
  const { steps, loopsTo, stops, isOfStatements } = way;
  const last = steps.at(-1)!.index;
  const stepName = (step: WayStep) => {
    if (step.index === 0 && !step.span) return "at the start";
    if (step.event === null) return "nothing can happen";
    if (step.says) return sentenceText(step.says);
    // As reports up to 0.9.38 have it, and the beginning of a flow.
    const text = isOfStatements && step.span && textOf(step.span);
    if (!text) return step.event ?? "a step that is not named";
    const line = statementLine(text);
    const at = line.replace(/;$/, "");
    switch (step.kind) {
      case "cancelled":
        return `cancelled at ${at}`;
      case "stopped":
        return `stopped at ${at}`;
      case "given-up":
        return `a waiting call is given up in ${at}`;
      case "answered":
        return `${line} answers`;
    }
    return line + (step.went ? `: ${step.went}` : "");
  };
  const words = event.trim().toLowerCase();
  const isLooking = isLong(way) && (follow !== "" || words !== "");
  const {
    steps: shown,
    left,
    before,
  } = stepsShown(
    way,
    asked,
    isLooking
      ? (step) =>
          (follow === "" || step.changed.has(follow)) &&
          (words === "" || stepName(step).toLowerCase().includes(words))
      : undefined,
  );
  const [finding] = result.diagnostics;
  const line = finding && lineOf(finding.span);
  const rule = finding && textOf(finding.span);
  // "invariant one = captures <= 1;" says of itself what it is called.
  const says = rule && /^invariant\s+([^=]*?)\s*=\s*([^]*?);?\s*$/.exec(rule);
  // Of a flow the last step is what went wrong, and says it in full.
  const at = way.violation ? steps.at(-1)!.span : undefined,
    isAssertion = at && /^assert\b/.test(textOf(at) ?? "");
  const isShortest =
    finding?.about?.kind === "broken-rule" && finding.about.isShortest;
  const step = (index: number) =>
    index === 0 ? "at the start" : `after step ${index}`;
  return (
    <>
      <h2>
        {loopsTo === undefined
          ? "How it comes to that"
          : "How it goes round for ever"}
      </h2>
      {isLong(way) && (
        <div className="way-filter">
          <select
            aria-label="Follow a value"
            value={follow}
            onChange={(e) => setFollow(e.target.value)}
          >
            <option value="">All {last.toLocaleString("en")} steps</option>
            {way.names.map((name) => (
              <option key={name} value={name}>
                Where {name} changes
              </option>
            ))}
          </select>
          <input
            type="search"
            className="search"
            aria-label="Search steps"
            placeholder="Search steps…"
            value={event}
            onChange={(e) => setEvent(e.target.value)}
          />
        </div>
      )}
      <div ref={place}>
        {letters > 0 && (
          <TraceSteps
            way={way}
            shown={shown}
            columns={columnsOf(way, shown, stepName, letters)}
            chosen={chosen}
            stepSays={(one) =>
              one.says ? (
                <SentenceText parts={one.says} />
              ) : (
                <b>{stepName(one)}</b>
              )
            }
            lineOf={(one) =>
              isOfStatements && one.span ? lineOf(one.span) : undefined
            }
            onStep={(one) => {
              const { span } = one;
              return span && textOf(span) !== undefined
                ? () => onStep(one, span)
                : undefined;
            }}
            before={before}
            more={
              left > 0 && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setAsked(asked + furtherSteps)}
                >
                  {left > furtherSteps
                    ? `Show ${furtherSteps} more of the ${left.toLocaleString("en")} steps between`
                    : `Show the ${counted(left, "step", "steps")} between`}
                </button>
              )
            }
          />
        )}
      </div>
      {isLooking && (
        <p role="status" className="muted">
          {counted(shown.length - 2 + left, "step", "steps")} between the start
          and the end {shown.length - 2 + left === 1 ? "is" : "are"} like that.
        </p>
      )}
      {loopsTo !== undefined && (
        <p>
          After step {last} it is as it was {step(loopsTo)}.
        </p>
      )}
      {stops && <p>From here nothing can happen.</p>}
      {way.violation && (
        <p>
          {isAssertion
            ? `What line ${lineOf(at)} asserts is not so here.`
            : `${way.violation.replace(/\.$/, "")}.`}
        </p>
      )}
      {!at && (
        <p className="way-rule">
          {says ? (
            <>
              <b>{says[1]}</b> says <code>{says[2]}</code>.
            </>
          ) : rule && (isOfStatements || /^eventually\b/.test(rule)) ? (
            <code>{statementLine(rule).replace(/;$/, "")}</code>
          ) : (
            `${title}.`
          )}{" "}
          {finding && line !== undefined && (
            <button
              type="button"
              className="text-link"
              onClick={() => onJump(finding.span)}
            >
              Line {line}
            </button>
          )}
        </p>
      )}
      <Staying way={way} />
      {isShortest && last > 0 && (
        <p className="muted">No way there has fewer steps.</p>
      )}
    </>
  );
}

/** What is the same from the start to the end: in a sentence, or folded. */
function Staying({ way: { stays } }: { way: Way }) {
  if (!stays.length) return null;
  const said = stays
    .map(({ name, value }) => `${name} stays ${wayValue(value)}`)
    .join(", ");
  if (stays.length <= mostStaying) return <p className="muted">{said}.</p>;
  return (
    <details className="muted">
      <summary>{stays.length} others stay as they are</summary>
      <p>{said}.</p>
    </details>
  );
}
