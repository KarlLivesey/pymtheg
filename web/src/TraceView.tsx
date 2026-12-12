// SPDX-License-Identifier: MIT
// The Trace analysis view: steps through the witness of a behaviour result
// and jumps to the source event of each step.
import { useMemo } from "react";
import { outcomeLabel } from "../../src/reporting/status";
import { traceEnding } from "../../src/reporting/trace";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { object, short } from "./app-helpers";
import { displayValue } from "./display";
import { useSnapshotLocation } from "./useSnapshotLocation";

const visibleSteps = 11;

function indexTrace(witness: unknown) {
  if (
    !object(witness) ||
    !Array.isArray(witness.states) ||
    !witness.states.every(object)
  )
    return { states: [], byStep: [] };
  const states = witness.states;
  const events: unknown[] = Array.isArray(witness.events) ? witness.events : [];
  // Only real transitions consume entries in the replay's source event list.
  let next = 0;
  const byStep = states.map((state, index) => {
    if (index === 0 || state.event === -1) return undefined;
    const event = events[next++];
    return object(event) ? event : undefined;
  });
  // An incomplete imported list cannot be aligned reliably.
  return { states, byStep: next === events.length ? byStep : [] };
}

export function TraceView({
  report,
  root,
  selectedResult,
  onSelectResult,
  traceIndex,
  onTraceIndex,
  onJump,
}: {
  report: Report | null;
  root: string | undefined;
  selectedResult: string;
  onSelectResult: (propertyId: string) => void;
  traceIndex: number;
  onTraceIndex: (index: number) => void;
  onJump: (span: Span) => void;
}) {
  const results = report?.results;
  const behaviour = useMemo(
    () => results?.filter((r) => r.analysisKind === "behaviour") ?? [],
    [results],
  );
  const { traceResult, states, byStep } = useMemo(() => {
    const traceResult =
      behaviour.find((r) => r.propertyId === selectedResult) ??
      behaviour.find(
        (r) =>
          object(r.witnessOrDerivation) &&
          Array.isArray(r.witnessOrDerivation.states),
      );
    return { traceResult, ...indexTrace(traceResult?.witnessOrDerivation) };
  }, [behaviour, selectedResult]);
  const { loopsTo, stops } = traceEnding(
    traceResult?.witnessOrDerivation,
    states.length,
  );
  const last = states.length - 1;
  const lastStateValues = states.at(-1)?.values;
  const lastValues = object(lastStateValues) ? lastStateValues : null;
  const index = Math.min(traceIndex, Math.max(0, states.length - 1)),
    state = states[index],
    previous = states[index - 1];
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
  return (
    <>
      <div className="view-intro">
        <h2>Counterexample trace</h2>
      </div>
      {behaviour.length > 0 && (
        <select
          aria-label="Trace property"
          value={traceResult?.propertyId ?? ""}
          onChange={(e) => {
            onSelectResult(e.target.value);
            onTraceIndex(0);
          }}
        >
          {behaviour.map((r) => (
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
        <>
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
            <form
              className="trace-jump"
              key={traceResult?.propertyId}
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const step = Number(new FormData(form).get("step"));
                if (
                  Number.isInteger(step) &&
                  step >= 0 &&
                  step < states.length
                ) {
                  traceStep(step);
                  form.reset();
                }
              }}
            >
              <label>
                Trace step
                <input
                  className="text-input"
                  name="step"
                  type="number"
                  min={0}
                  max={states.length - 1}
                  required
                  placeholder={`0–${states.length - 1}`}
                />
              </label>
              <button className="button secondary" type="submit">
                Go to step
              </button>
            </form>
          )}
          <div className="trace-timeline">
            {states.slice(first, first + visibleSteps).map((_, offset) => {
              const i = first + offset;
              return (
                <button
                  key={i}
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
          <table className="data-table">
            <thead>
              <tr>
                <th>State</th>
                <th>Previous</th>
                <th>Current</th>
              </tr>
            </thead>
            <tbody>
              {object(state?.values) &&
                Object.entries(state.values).map(([key, val]) => {
                  const old = object(previous?.values)
                    ? previous.values[key]
                    : undefined;
                  return (
                    <tr
                      key={key}
                      className={
                        old !== undefined && old !== val ? "changed" : ""
                      }
                    >
                      <th>{key}</th>
                      <td>{old === undefined ? "—" : displayValue(old)}</td>
                      <td>{displayValue(val)}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </>
      ) : (
        <div className="empty-state">
          <span className="empty-symbol">↝</span>
          <h2>No counterexample selected</h2>
          <p>
            Choose an entry, then Simulate or Verify; results cover the explored
            scope.
          </p>
        </div>
      )}
    </>
  );
}
