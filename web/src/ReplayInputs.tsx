// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import type { SourceLink } from "./useSnapshotLocation";
import type { SymbolView } from "../../src/studio/protocol";
import { useAnalysisPage } from "./AnalysisList";
import { isSpan } from "./api";
import { object, relativePath } from "./app-helpers";
import { canEnterValue } from "./ValueInput";
import { RunExample, TryInputs } from "./TryInputs";

export type ReplayRun = {
  runId: string;
  selectedEntryId: string | undefined;
  onDraftScenario: (scope: string) => void;
};
type Trial = ReplayRun & {
  owners: ReadonlyMap<string, SymbolView | null>;
};

/** Only the report's recorded examples, never inferred candidate arguments. */
export function ReplayInputs({
  result,
  trial,
  root,
  sourceLink,
}: {
  result: AnalysisResult;
  trial: Trial | undefined;
  root: string;
  sourceLink: SourceLink;
}) {
  const [open, setOpen] = useState(false);
  const witness = result.witnessOrDerivation;
  if (
    result.outcome !== "counterexample" ||
    result.witnessValidation !== "source_replayed" ||
    !object(witness) ||
    typeof witness.kind !== "string" ||
    !/^source-.*-counterexamples$/.test(witness.kind) ||
    !Array.isArray(witness.examples) ||
    !witness.examples.length
  )
    return null;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Replayed inputs ({witness.examples.length})</summary>
      {open && (
        <ReplayPage
          rows={witness.examples}
          trial={trial}
          root={root}
          property={relativePath(root, result.propertyId)}
          sourceLink={sourceLink}
        />
      )}
    </details>
  );
}

function ReplayPage({
  rows,
  trial,
  root,
  property,
  sourceLink,
}: {
  rows: unknown[];
  trial: Trial | undefined;
  root: string;
  property: string;
  sourceLink: SourceLink;
}) {
  const { page, pager, start } = useAnalysisPage({
    label: `Replayed inputs for ${property}`,
    rows,
    pageSize: 1,
  });
  const example = page[0];
  return (
    <>
      {pager}
      {object(example) &&
      example.sourceReplay === true &&
      typeof example.entry === "string" &&
      object(example.inputs) ? (
        <>
          <strong>{relativePath(root, example.entry)}</strong>
          {typeof example.steps === "number" &&
            Number.isSafeInteger(example.steps) &&
            example.steps >= 0 &&
            ` · ${example.steps} ${example.steps === 1 ? "step" : "steps"}`}
          <pre>{JSON.stringify(example.inputs, null, 2)}</pre>
          {(example.kind === "source-call-counterexample" ||
            example.kind === "source-return-counterexample") &&
            isSpan(example.condition) &&
            sourceLink(example.condition, "Open failed condition")}
          {trial && (
            <ReplayTrial
              key={`${trial.runId}:${start}`}
              trial={trial}
              entry={example.entry}
              inputs={example.inputs}
              sourceLink={sourceLink}
            />
          )}
        </>
      ) : (
        <p>Recorded inputs unavailable.</p>
      )}
    </>
  );
}

function ReplayTrial({
  trial,
  entry,
  inputs,
  sourceLink,
}: {
  trial: Trial;
  entry: string;
  inputs: Record<string, unknown>;
  sourceLink: SourceLink;
}) {
  const [editing, setEditing] = useState(false);
  const flow = trial.owners.get(entry);
  // The scenario dialog belongs to the toolbar entry. Evidence can also
  // replay a different flow, including one with the same name in another file.
  const onDraftScenario =
    flow?.kind === "flow" && flow.id === trial.selectedEntryId
      ? trial.onDraftScenario
      : undefined;
  const parameters = flow?.callable?.parameters;
  const editable =
    flow?.kind === "flow" &&
    parameters?.some((p) => p.shape.kind !== "unit") &&
    parameters.every(
      (p) =>
        Object.hasOwn(inputs, p.name) && canEnterValue(p.shape, inputs[p.name]),
    );
  return (
    <div>
      {flow?.kind === "flow" && !onDraftScenario && (
        <div className="muted">
          {sourceLink(flow.span, "Open replayed flow")}
          <p>
            To create a scenario from this trial, select {flow.name} as the
            behaviour entry point in that file.
          </p>
        </div>
      )}
      {editable && (
        <button
          className="button secondary"
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? "Discard copy" : "Edit a copy"}
        </button>
      )}
      {editable && editing ? (
        <TryInputs
          entry={flow}
          runId={trial.runId}
          current
          recorded={inputs}
          onDraftScenario={onDraftScenario}
          sourceLink={sourceLink}
        />
      ) : (
        <RunExample
          runId={trial.runId}
          entry={entry}
          inputs={inputs}
          label="Run this example"
          onDraftScenario={onDraftScenario}
          sourceLink={sourceLink}
        />
      )}
    </div>
  );
}
