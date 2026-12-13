// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import { useAnalysisPage } from "./AnalysisList";
import { object, relativePath } from "./app-helpers";

/** Only the report's recorded examples, never inferred candidate arguments. */
export function ReplayInputs({
  result,
  root,
}: {
  result: AnalysisResult;
  root: string;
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
          root={root}
          property={relativePath(root, result.propertyId)}
        />
      )}
    </details>
  );
}

function ReplayPage({
  rows,
  root,
  property,
}: {
  rows: unknown[];
  root: string;
  property: string;
}) {
  const { page, pager } = useAnalysisPage({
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
        </>
      ) : (
        <p>Recorded inputs unavailable.</p>
      )}
    </>
  );
}
