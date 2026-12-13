// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { AnalysisResult } from "../../src/reporting/report";
import { AnalysisList } from "./AnalysisList";
import { EvidenceItems } from "./EvidenceItems";
import { object, relativePath } from "./app-helpers";
import { displayValue } from "./display";

export function derivation(result: AnalysisResult) {
  return object(result.witnessOrDerivation) ? result.witnessOrDerivation : {};
}

function budgetEvidence(check: unknown, result: AnalysisResult) {
  if (
    !object(check) ||
    typeof check.expression !== "string" ||
    typeof check.reason !== "string"
  )
    return "Budget evidence unavailable.";
  let verdict: string;
  switch (check.status) {
    case "covered":
      verdict = "Covered";
      break;
    case "unresolved":
      verdict = "Unresolved";
      break;
    case "exceeded":
      verdict =
        result.witnessValidation === "unvalidated"
          ? "Inconclusive. The upper bound exceeds the budget but the source path is unvalidated"
          : "Abstract work exceeds the budget";
      break;
    default:
      return "Budget evidence unavailable.";
  }
  const inputs = object(check.inputs) ? Object.entries(check.inputs) : [];
  return (
    <>
      <strong>
        Budget ≤ {check.expression} · {verdict}
      </strong>
      <br />
      {check.reason}
      {inputs.length > 0 && (
        <pre>
          {inputs
            .map(([name, value]) => `${name} = ${displayValue(value)}`)
            .join("\n")}
        </pre>
      )}
    </>
  );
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
          {Array.isArray(w.budgetChecks) && w.budgetChecks.length > 0 && (
            <div className="evidence-items">
              <AnalysisList
                label={`${side ? side + " " : ""}Budget checks for ${relativePath(root, result.propertyId)}`}
                rows={w.budgetChecks}
              >
                {(check, index) => (
                  <div key={index}>{budgetEvidence(check, result)}</div>
                )}
              </AnalysisList>
            </div>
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
