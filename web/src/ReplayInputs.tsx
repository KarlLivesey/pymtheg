// SPDX-License-Identifier: MIT
import { useState, type ReactNode } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import { useAnalysisPage } from "./AnalysisList";
import { isSpan } from "./api";
import { object, relativePath } from "./app-helpers";

type SourceLink = (span: Span, action: string) => ReactNode;

/** Only the report's recorded examples, never inferred candidate arguments. */
export function ReplayInputs({
  result,
  root,
  sourceLink,
}: {
  result: AnalysisResult;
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
  root,
  property,
  sourceLink,
}: {
  rows: unknown[];
  root: string;
  property: string;
  sourceLink: SourceLink;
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
          {(example.kind === "source-call-counterexample" ||
            example.kind === "source-return-counterexample") &&
            isSpan(example.condition) &&
            sourceLink(example.condition, "Open failed condition")}
        </>
      ) : (
        <p>Recorded inputs unavailable.</p>
      )}
    </>
  );
}
