// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, useState } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import { parseIntegerJson } from "../../src/shared/integer-json";
import {
  trialDomains,
  trialSchema,
  trialScopeSchema,
  type TrialResult,
  type TrialScope,
} from "../../src/behaviour/trial-schema";
import { api } from "./api";
import { object } from "./app-helpers";
import { useChanged } from "./useChanged";
import type { SourceLink } from "./useSnapshotLocation";
import { ValueField, initialValue, canEnterValue } from "./ValueInput";
import { TrialOutcomes, outcomeChoices } from "./TrialOutcomes";

function scenarioOutcomes(raw: string | undefined): TrialScope | undefined {
  if (!raw) return;
  try {
    const scope = parseIntegerJson(raw);
    if (
      !object(scope) ||
      !object(scope.results) ||
      !Object.keys(scope.results).length
    )
      return;
    return trialScopeSchema.safeParse({ results: scope.results }).data;
  } catch {
    return;
  }
}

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
  scenarioScope,
  onDraftScenario,
  operations,
  sourceLink,
}: {
  entry: SymbolView;
  runId: string;
  current: boolean;
  recorded?: Record<string, unknown>;
  scenarioScope?: string;
  onDraftScenario?: ((scope: string) => void) | undefined;
  operations?: SymbolView[];
  sourceLink: SourceLink;
}) {
  const [values, setValues] = useState(() => recorded ?? initialValues(entry));
  const [revision, setRevision] = useState(0);
  const outcomes = useMemo(
    () => scenarioOutcomes(scenarioScope),
    [scenarioScope],
  );
  const [withOutcomes, setWithOutcomes] = useState(false);
  const [chosen, setChosen] = useState<Record<string, unknown>>({});
  if (useChanged([entry.id])) setValues(recorded ?? initialValues(entry));
  if (useChanged([entry.id, scenarioScope])) setWithOutcomes(false);
  if (useChanged([entry.id, runId])) setChosen({});
  const choices = outcomeChoices(operations ?? []);
  const selected = choices.filter(({ name }) => Object.hasOwn(chosen, name));
  const scope = withOutcomes
    ? outcomes
    : selected.length
      ? {
          results: Object.fromEntries(
            selected.map(({ name }) => [name, [chosen[name]]]),
          ),
        }
      : undefined;
  const outcomesAvailable =
    withOutcomes ||
    selected.every(({ name, shape }) => canEnterValue(shape, chosen[name]));
  const inputsAvailable = (entry.callable?.parameters ?? []).every((p) =>
    canEnterValue(p.shape, values[p.name]),
  );
  return (
    <section
      className="try-inputs"
      aria-label={recorded ? "Try a copy" : "Try inputs"}
      tabIndex={-1}
      data-dialog-fallback=""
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
        <ValueField
          key={p.name}
          caption={<strong>{p.name}</strong>}
          shape={p.shape}
          bound={p.bound}
          fields={
            entry.callable?.fieldBounds && {
              path: p.name,
              bounds: entry.callable.fieldBounds,
            }
          }
          value={values[p.name]}
          label={"Try input " + p.name}
          onChange={(value) => {
            setValues((old) => ({ ...old, [p.name]: value }));
            setRevision((v) => v + 1);
          }}
        />
      ))}
      {outcomes && (
        <label>
          <input
            type="checkbox"
            checked={withOutcomes}
            onChange={(event) => setWithOutcomes(event.target.checked)}
          />
          Use scenario outcomes
        </label>
      )}
      {!withOutcomes && choices.length > 0 && (
        <TrialOutcomes
          choices={choices}
          chosen={chosen}
          onChange={(next) => {
            setChosen(next);
            setRevision((v) => v + 1);
          }}
        />
      )}
      {!current && <p>Check the latest edit before running an example.</p>}
      <RunExample
        key={JSON.stringify([entry.id, runId, current, revision, withOutcomes])}
        runId={runId}
        entry={entry.id}
        inputs={values}
        scope={scope}
        disabled={!current || !inputsAvailable || !outcomesAvailable}
        label="Run these inputs"
        onDraftScenario={onDraftScenario}
        sourceLink={sourceLink}
      />
    </section>
  );
}

/** A new input selection remounts the trial and retires its pending request. */
export function RunExample({
  runId,
  entry,
  inputs,
  scope,
  disabled,
  label,
  onDraftScenario,
  sourceLink,
}: {
  runId: string;
  entry: string;
  inputs: Record<string, unknown>;
  scope?: TrialScope | undefined;
  disabled?: boolean;
  label: string;
  onDraftScenario?: ((scope: string) => void) | undefined;
  sourceLink: SourceLink;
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
            { id: runId, entry, inputs, scope },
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
          {result.violation && (
            <div className="trial-locations">
              {sourceLink(
                result.violation.span,
                result.violation.condition
                  ? "Open failed call"
                  : "Open failure location",
                "excerpt",
              )}
              {result.violation.condition &&
                sourceLink(
                  result.violation.condition,
                  "Open required condition",
                  "excerpt",
                )}
            </div>
          )}
          <small>
            {result.steps} source steps · one example, not a universal claim
          </small>
          {result.unusedOutcomes && (
            <p className="trial-outcomes">
              This trial did not use the supplied{" "}
              {result.unusedOutcomes.length === 1 ? "outcome" : "outcomes"} for{" "}
              <code>{result.unusedOutcomes.join(", ")}</code>.
            </p>
          )}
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
          {onDraftScenario &&
            (result.completion === "complete" ||
              result.completion === "violated") && (
              <button
                type="button"
                className="button secondary"
                onClick={() =>
                  onDraftScenario(
                    JSON.stringify(trialDomains(inputs, scope), null, 2),
                  )
                }
              >
                Create scenario from trial
              </button>
            )}
        </div>
      )}
    </>
  );
}
