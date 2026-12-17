// SPDX-License-Identifier: MIT
// The Trace analysis view: steps through the witness of a behaviour result
// and jumps to the source event of each step.
import { Fragment, useMemo, useRef, type KeyboardEvent } from "react";
import { outcomeLabel } from "../../src/reporting/status";
import { traceEnding } from "../../src/reporting/trace";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { hasTraceStates, object, short } from "./app-helpers";
import { displayValue } from "./display";
import { EventSearch, StepJump } from "./EventSearch";
import { isPlainKey } from "./search-keys";
import { traceTargets } from "./TraceLink";
import { TraceValues } from "./TraceValues";
import type { TraceSettings } from "./useAnalysisSelection";
import { useSnapshotLocation } from "./useSnapshotLocation";

const visibleSteps = 11;

// A recorded witness is immutable. Reuse its event alignment when Trace
// remounts, without keeping the witness alive after it leaves history.
const eventsByWitness = new WeakMap<
  object,
  (Record<string, unknown> | undefined)[]
>();

function indexTrace(witness: unknown) {
  if (!hasTraceStates(witness)) return { states: [], byStep: [] };
  const states = witness.states;
  const cached = eventsByWitness.get(witness);
  if (cached) return { states, byStep: cached };

  const events: unknown[] = Array.isArray(witness.events) ? witness.events : [];
  // Only real transitions consume entries in the replay's source event list.
  let next = 0;
  const byStep = states.map((state, index) => {
    if (index === 0 || state.event === -1) return undefined;
    const event = events[next++];
    return object(event) ? event : undefined;
  });
  // An incomplete imported list cannot be aligned reliably.
  const aligned = next === events.length ? byStep : [];
  eventsByWitness.set(witness, aligned);
  return { states, byStep: aligned };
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
  const { traceResult, states, byStep } = useMemo(() => {
    const traceResult =
      traces.find((r) => r.propertyId === selectedResult) ?? traces[0];
    return { traceResult, ...indexTrace(traceResult?.witnessOrDerivation) };
  }, [traces, selectedResult]);
  const { loopsTo, stops } = traceEnding(
    traceResult?.witnessOrDerivation,
    states.length,
  );
  const last = states.length - 1;
  const lastStateValues = states.at(-1)?.values;
  const lastValues = object(lastStateValues) ? lastStateValues : null;
  const index = Math.min(traceIndex, Math.max(0, states.length - 1)),
    state = states[index];
  const first = Math.max(
    0,
    Math.min(
      index - Math.floor(visibleSteps / 2),
      states.length - visibleSteps,
    ),
  );
  const locate = useSnapshotLocation(root, report);
  function eventLocation(step: number) {
    const raw = byStep[step]?.span;
    if (
      !object(raw) ||
      typeof raw.file !== "string" ||
      typeof raw.start !== "number" ||
      typeof raw.end !== "number" ||
      !Number.isSafeInteger(raw.start) ||
      !Number.isSafeInteger(raw.end)
    )
      return undefined;
    const span = { file: raw.file, start: raw.start, end: raw.end };
    return { span, ...locate(span) };
  }
  const location = eventLocation(index);
  function traceStep(next: number) {
    onTraceIndex(next);
    const target = eventLocation(next);
    if (target?.available) onJump(target.span);
  }
  // Home and End can move beyond the rendered steps. Focus the destination
  // when it mounts, and leave focus alone for jumps from other controls.
  const focusStep = useRef<number | null>(null);
  function navigate(event: KeyboardEvent) {
    if (!isPlainKey(event)) return;
    let next: number;
    if (event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "ArrowRight") next = Math.min(last, index + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else return;
    event.preventDefault();
    if (next === index) return;
    focusStep.current = next;
    // In the stacked layout a source jump scrolls the timeline off screen.
    if (window.matchMedia("(max-width: 920px)").matches) onTraceIndex(next);
    else traceStep(next);
  }
  return (
    <>
      <div className="view-intro">
        <h2>Counterexample trace</h2>
      </div>
      {traces.length > 0 && (
        <select
          aria-label="Trace property"
          value={traceResult?.propertyId ?? ""}
          onChange={(e) => {
            onSelectResult(e.target.value);
            onTraceIndex(0);
          }}
        >
          {traces.map((r) => (
            <option value={r.propertyId} key={r.propertyId}>
              {short(r.propertyId)} · {r.outcome}
            </option>
          ))}
        </select>
      )}
      {traceResult && states.length > 0 && (
        <section className="trace-summary">
          <div>
            <strong>{outcomeLabel(traceResult)}</strong>
            <p>
              {typeof lastValues?.violation === "string"
                ? lastValues.violation
                : (traceResult.diagnostics[0]?.message ??
                  "Inspect the state changes and original source below.")}
            </p>
            <small>
              {traceResult.method === "simulation"
                ? "Found by sampling within the recorded limits."
                : "Found in the selected finite model."}{" "}
              Witness: {traceResult.witnessValidation.replaceAll("_", " ")}.
            </small>
          </div>
          <div className="trace-targets">
            {loopsTo !== undefined && (
              <button
                className="button secondary"
                onClick={() => traceStep(loopsTo)}
              >
                Loop start (step {loopsTo})
              </button>
            )}
            <button
              className="button secondary"
              onClick={() => traceStep(last)}
            >
              {loopsTo !== undefined
                ? `Loop end (step ${last})`
                : stops
                  ? `Run stops (step ${last})`
                  : "Show where it fails"}
            </button>
          </div>
        </section>
      )}
      {states.length > 0 ? (
        <Fragment key={traceResult?.propertyId}>
          <div className="trace-controls">
            <button
              className="button secondary"
              disabled={index === 0}
              onClick={() => traceStep(index - 1)}
            >
              ← Previous
            </button>
            <output>
              <strong>
                Step {index} of {states.length - 1}
              </strong>
            </output>
            <button
              className="button primary"
              disabled={index === states.length - 1}
              onClick={() => traceStep(index + 1)}
            >
              Next →
            </button>
          </div>
          {states.length > visibleSteps && (
            <>
              <StepJump steps={states} onStep={traceStep} />
              <EventSearch
                settings={settings}
                byStep={byStep}
                index={index}
                onStep={traceStep}
              />
            </>
          )}
          <div
            className="trace-timeline"
            role="toolbar"
            aria-label="Trace steps"
            aria-keyshortcuts="ArrowLeft ArrowRight Home End"
            onKeyDown={navigate}
          >
            {states.slice(first, first + visibleSteps).map((_, offset) => {
              const i = first + offset;
              return (
                <button
                  key={i}
                  tabIndex={index === i ? 0 : -1}
                  ref={(button) => {
                    if (button && focusStep.current === i) {
                      focusStep.current = null;
                      button.focus();
                    }
                  }}
                  aria-label={`Go to trace step ${i}`}
                  aria-current={index === i ? "step" : undefined}
                  className={i === index ? "selected" : ""}
                  onClick={() => traceStep(i)}
                >
                  {i}
                </button>
              );
            })}
          </div>
          <div className="trace-event">
            <span className="eyebrow">
              {index === 0
                ? "INITIAL STATE"
                : state?.event === -1
                  ? "STUTTER"
                  : "SOURCE EVENT"}
            </span>
            <h3>
              {index === 0
                ? "Before execution"
                : state?.event === -1
                  ? "No enabled event (stutter)"
                  : displayValue(byStep[index]?.operation ?? "Unmapped event")}
            </h3>
            <span className="badge">{traceResult?.witnessValidation}</span>
            {location?.available ? (
              <button
                className="text-link"
                onClick={() => onJump(location.span)}
              >
                {location.label} · Open event source ↗
              </button>
            ) : (
              byStep[index] && (
                <p>
                  {location ? location.label + " · " : ""}source unavailable
                </p>
              )
            )}
          </div>
          <TraceValues
            byStep={byStep}
            settings={settings}
            states={states}
            index={index}
            onStep={states.length > visibleSteps ? traceStep : undefined}
          />
        </Fragment>
      ) : (
        <div className="empty-state">
          <span className="empty-symbol">↝</span>
          <h2>No counterexample trace available</h2>
          <p>
            Choose an entry, then Simulate or Verify; results cover the explored
            scope.
          </p>
        </div>
      )}
    </>
  );
}
