// SPDX-License-Identifier: MIT
import { useState, type ReactNode } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { useAnalysisPage } from "./AnalysisList";
import { isSpan } from "./api";
import { object, relativePath } from "./app-helpers";
import { RunExample } from "./TryInputs";

type SourceLink = (span: Span, action: string) => ReactNode;

/** Only the report's recorded examples, never inferred candidate arguments. */
export function ReplayInputs({
  result,
  trialRunId,
  root,
  sourceLink,
}: {
  result: AnalysisResult;
  trialRunId: string | undefined;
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
          trialRunId={trialRunId}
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
  trialRunId,
  root,
  property,
  sourceLink,
}: {
  rows: unknown[];
  trialRunId: string | undefined;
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
          {trialRunId && (
            <div>
              <RunExample
                key={`${trialRunId}:${start}`}
                runId={trialRunId}
                entry={example.entry}
                inputs={example.inputs}
                label="Run this example"
              />
            </div>
          )}
        </>
      ) : (
        <p>Recorded inputs unavailable.</p>
      )}
    </>
  );
}
