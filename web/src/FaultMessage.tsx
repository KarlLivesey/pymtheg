// SPDX-License-Identifier: MIT
// What was found, under its line in the editor.
import { useEffect, useMemo, useRef, useState } from "react";
import { findingPresenter } from "../../src/reporting/explain";
import type { Finding } from "../../src/shared/finding";
import { basename } from "./app-helpers";
import { CopyText } from "./CopyId";
import type { OpenMessage } from "./fault-marks";
import { findingTraces, TraceLink } from "./TraceLink";
import "./fault-marks.css";

export function FaultMessage({
  message: { finding: found, report, state },
  others,
  isCurrent,
  onTrace,
  onClose,
}: {
  message: OpenMessage;
  /** What else was found in its line. */
  others: readonly Finding[];
  /** Its report is the one shown, so its trace can be opened. */
  isCurrent: boolean;
  onTrace: (propertyId: string) => void;
  onClose: () => void;
}) {
  const { finding, alike } = useMemo(() => {
    const explain = findingPresenter(report),
      told = (one: Finding) => explain({ ...one, related: [] });
    return { finding: told(found), alike: others.map(told) };
  }, [report, found, others]);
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
        {finding.why}
      </p>
      <p>{finding.nextStep}</p>
      {alike.map((one, i) => (
        <p key={i} className="fault-beside">
          <strong>{one.title}.</strong> {one.why} {one.nextStep}
        </p>
      ))}
      <p className="fault-acts">
        <button
          type="button"
          className="text-link"
          aria-label="Why: the rule behind it"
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
        <CopyText
          text={`${basename(found.span.file)}${finding.location.line === null ? "" : `:${finding.location.line}:${finding.location.column}`} ${finding.code} ${finding.message}`}
          label="Copy for an agent"
        />
      </p>
      {isExplained && (
        <p>
          <code>{finding.code}</code> {finding.message}{" "}
          <span className="muted">{finding.evidenceNote}</span>
        </p>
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
