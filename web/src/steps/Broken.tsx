// SPDX-License-Identifier: MIT
// How it comes to that a rule is broken, at the rule itself, and the way to go
// through it. Its name and its text stand above it.
import type { atItsRule } from "../../../src/reporting/explain-about";
import type { AnalysisResult } from "../../../src/reporting/report";

export const Broken = ({
  says: { lead, rest },
  result,
  onTrace,
}: {
  says: NonNullable<ReturnType<typeof atItsRule>>;
  /** Null where the steps were not kept. */
  result: AnalysisResult | null;
  onTrace: (propertyId: string) => void;
}) => (
  <div className="step-broken">
    <i className="fault-sign fault" aria-hidden="true" />
    <p>
      <strong>{lead}</strong> {rest}
    </p>
    {result && (
      <button
        type="button"
        className="text-link"
        onClick={() => onTrace(result.propertyId)}
      >
        Go through it step by step
      </button>
    )}
  </div>
);
