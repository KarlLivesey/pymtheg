// SPDX-License-Identifier: MIT
// What was found, under its line in the editor.
import { useEffect, useMemo, useRef, useState } from "react";
import { findingPresenter } from "../../src/reporting/explain";
import type { OpenMessage } from "./fault-marks";
import { findingTraces, TraceLink } from "./TraceLink";
import "./fault-marks.css";

export function FaultMessage({
  message: { finding: found, report, state },
  isCurrent,
  onTrace,
  onClose,
}: {
  message: OpenMessage;
  /** Its report is the one shown, so its trace can be opened. */
  isCurrent: boolean;
  onTrace: (propertyId: string) => void;
  onClose: () => void;
}) {
  const finding = useMemo(
    () => findingPresenter(report)({ ...found, related: [] }),
    [report, found],
  );
  const [isExplained, setExplained] = useState(false);
  // Whole, once it opens: the editor brings only its line into view.
  const box = useRef<HTMLElement>(null);
  useEffect(() => box.current?.scrollIntoView({ block: "nearest" }), []);
  return (
    <section
      ref={box}
      className={`fault-message ${state !== "now" ? state : finding.severity === "error" ? "fault" : "look"}`}
      aria-label={
        finding.severity === "error" ? "Fault in this line" : "Worth a look"
      }
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <p>
        <strong>
          {state !== "now" && (
            <span className="sr-only">
              {state === "mended" ? "Mended: " : "Before your edit: "}
            </span>
          )}
          {finding.title}.
        </strong>{" "}
        {finding.about ? null : `${finding.message} `}
        <button
          type="button"
          className="text-link"
          aria-label="Why, and what to do next"
          aria-expanded={isExplained}
          onClick={() => setExplained(!isExplained)}
        >
          Why
        </button>{" "}
        {/* It keeps its room: nothing moves while one types. */}
        <span className={isCurrent ? "" : "away"}>
          <TraceLink
            result={findingTraces(report.results)(found)}
            onTrace={onTrace}
          />
        </span>
      </p>
      {isExplained && (
        <>
          <p>{finding.why}</p>
          <p>{finding.nextStep}</p>
          <p>
            <code>{finding.code}</code>
            {finding.about && (
              <small className="muted"> {finding.message}</small>
            )}
          </p>
        </>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label="Close the message"
        title="Close (Escape)"
        onClick={onClose}
      >
        ×
      </button>
    </section>
  );
}
