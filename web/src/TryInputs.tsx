// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import {
  trialSchema,
  type TrialResult,
} from "../../src/behaviour/trial-schema";
import { api } from "./api";
import { ValueInput, initialValue, canEnterValue } from "./ScopeEditor";
function initialValues(entry: SymbolView): Record<string, unknown> {
  return Object.fromEntries(
    entry.callable?.parameters.map((p) => [p.name, initialValue(p.shape)]) ??
      [],
  );
}
export function TryInputs({
  entry,
  runId,
  current,
  recorded,
}: {
  entry: SymbolView;
  runId: string;
  current: boolean;
  recorded?: Record<string, unknown>;
}) {
  const [values, setValues] = useState(() => recorded ?? initialValues(entry));
  const [revision, setRevision] = useState(0);
  const [shownEntry, setShownEntry] = useState(entry.id);
  if (shownEntry !== entry.id) {
    setShownEntry(entry.id);
    setValues(recorded ?? initialValues(entry));
  }
  const inputsAvailable = (entry.callable?.parameters ?? []).every((p) =>
    canEnterValue(p.shape, values[p.name]),
  );
  return (
    <section
      className="try-inputs"
      aria-label={recorded ? "Try a copy" : "Try inputs"}
    >
      {recorded ? (
        <p>
          Change the inputs to try another case. The recorded example stays
          unchanged.
        </p>
      ) : (
        <>
          <h3>Try one set of inputs</h3>
          <p>
            See the actual returned value for this example. This uses the source
            interpreter; it does not contact real services or prove every case.
          </p>
        </>
      )}
      {entry.callable?.parameters.map((p) => (
        <label key={p.name}>
          <strong>{p.name}</strong>
          <ValueInput
            shape={p.shape}
            value={values[p.name]}
            label={"Try input " + p.name}
            onChange={(value) => {
              setValues((old) => ({ ...old, [p.name]: value }));
              setRevision((v) => v + 1);
            }}
          />
        </label>
      ))}
      {!current && <p>Check the latest edit before running an example.</p>}
      <RunExample
        key={JSON.stringify([entry.id, runId, current, revision])}
        runId={runId}
        entry={entry.id}
        inputs={values}
        disabled={!current || !inputsAvailable}
        label="Run these inputs"
      />
    </section>
  );
}

/** A new input selection remounts the trial and retires its pending request. */
export function RunExample({
  runId,
  entry,
  inputs,
  disabled,
  label,
}: {
  runId: string;
  entry: string;
  inputs: Record<string, unknown>;
  disabled?: boolean;
  label: string;
}) {
  const [result, setResult] = useState<TrialResult | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [assumptionLimit, setAssumptionLimit] = useState(20);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  return (
    <>
      <button
        className="button primary"
        disabled={busy || disabled}
        onClick={() => {
          const controller = new AbortController();
          request.current = controller;
          setBusy(true);
          setError("");
          setAssumptionLimit(20);
          void api(
            "try-inputs",
            { id: runId, entry, inputs },
            controller.signal,
          )
            .then((raw) => {
              if (!controller.signal.aborted && request.current === controller)
                setResult(trialSchema.parse(raw));
            })
            .catch((e) => {
              if (request.current === controller && !controller.signal.aborted)
                setError(String(e));
            })
            .finally(() => {
              if (request.current === controller) setBusy(false);
            });
        }}
      >
        {label}
      </button>
      {busy && (
        <button
          className="button secondary"
          onClick={() => request.current?.abort()}
        >
          Cancel example
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="trial-result" role="status">
          <strong>
            {result.completion === "complete"
              ? "Returned value"
              : result.completion === "violated"
                ? "Condition violated"
                : "No result established"}
          </strong>
          <pre>
            {result.completion === "complete"
              ? JSON.stringify(result.output, null, 2)
              : result.message}
          </pre>
          <small>
            {result.steps} source steps · one example, not a universal claim
          </small>
          {result.assumptions.length > 0 && (
            <details>
              <summary>
                Assumptions for this example ({result.assumptions.length})
              </summary>
              <ul>
                {result.assumptions
                  .slice(0, assumptionLimit)
                  .map((assumption, i) => (
                    <li key={i}>{assumption}</li>
                  ))}
              </ul>
              {result.assumptions.length > assumptionLimit && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => setAssumptionLimit((n) => n + 20)}
                >
                  Show more assumptions (
                  {result.assumptions.length - assumptionLimit} remaining)
                </button>
              )}
            </details>
          )}
        </div>
      )}
    </>
  );
}
