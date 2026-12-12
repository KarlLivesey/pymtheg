// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import { EvidenceItems } from "./EvidenceItems";
import { object, relativePath } from "./app-helpers";
import { displayValue } from "./display";

export function derivation(result: AnalysisResult) {
  return object(result.witnessOrDerivation) ? result.witnessOrDerivation : {};
}

export function WorkDerivation({
  result,
  root,
  side,
}: {
  result: AnalysisResult;
  root: string | undefined;
  side?: "Previous" | "Current";
}) {
  const [open, setOpen] = useState(false);
  const label = side
    ? `${side} derivation & assumptions`
    : "Derivation & assumptions";
  const w = derivation(result);
  return (
    <details
      className="work-derivation"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        aria-label={`${label} for ${relativePath(root, result.propertyId)}`}
      >
        {label}
      </summary>
      {open && (
        <>
          {side && (
            <p>
              {displayValue(w.classification ?? "unknown")} ·{" "}
              {displayValue(w.expression ?? "?")}{" "}
              {displayValue(w.metric ?? "work")}
            </p>
          )}
          {Array.isArray(w.contributors) && w.contributors.length > 0 && (
            <p>{w.contributors.map(displayValue).join(" → ")}</p>
          )}
          {result.assumptions.length > 0 && (
            <EvidenceItems
              kind="Assumptions"
              rows={result.assumptions}
              propertyId={result.propertyId}
              projectRoot={root ?? ""}
              side={side}
            />
          )}
          {w.bounds != null && (
            <>
              <strong>Input bounds</strong>
              <pre>{JSON.stringify(w.bounds, null, 2)}</pre>
            </>
          )}
        </>
      )}
    </details>
  );
}
