// SPDX-License-Identifier: MIT
// The editor's part of the bottom line: how many faults the text has, the way
// from one to the next, and where the caret is.
import { useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import { counted } from "./app-helpers";

/** What a check found in one file; null where it did not read that file. */
function foundIn(report: Report | null | undefined, path: string) {
  if (!report?.snapshot.files.some(({ file }) => file === path)) return null;
  const here = report.diagnostics.filter(({ span }) => span.file === path);
  const faults = here.filter(({ severity }) => severity === "error").length;
  return { faults, looks: here.length - faults };
}

export function SourceLine({
  report,
  path,
  isCurrent,
  onFinding,
  place,
  lines,
  frozen,
  auto,
  onAuto,
  onUnfreeze,
}: {
  /** The latest check: while a newer one is under way, what it found stays. */
  report: Report | null | undefined;
  path: string;
  /** It is of the text shown. */
  isCurrent: boolean;
  /** Goes to the next finding, or the one before; undefined without any. */
  onFinding: ((backwards: boolean) => void) | undefined;
  /** Of the caret; undefined where there is none. */
  place: { line: number; column: number } | undefined;
  lines: number;
  frozen: boolean;
  auto: boolean;
  onAuto: (auto: boolean) => void;
  onUnfreeze: () => void;
}) {
  // Kept while a check runs that has no report yet: nothing flickers.
  const [last, setLast] = useState({ report, path });
  if (report && (last.report !== report || last.path !== path))
    setLast({ report, path });
  const shown = report ?? (last.path === path ? last.report : null);
  const found = useMemo(() => foundIn(shown, path), [shown, path]);
  const { faults, looks } = found ?? { faults: 0, looks: 0 };
  const next = onFinding && (() => onFinding(false));
  return (
    <>
      {found && (
        <button
          type="button"
          className={`line-found ${isCurrent ? "" : "old"}`}
          disabled={!next}
          title={
            next
              ? "Go to the next one (F8)"
              : isCurrent
                ? undefined
                : "Found before your last edit"
          }
          onClick={next}
        >
          {!!(faults + looks) && (
            <i
              className={`fault-sign ${faults ? "fault" : "look"} ${isCurrent ? "" : "old"}`}
              aria-hidden="true"
            />
          )}
          {(!!faults || !looks) && (
            <span className={faults ? "line-faults" : ""}>
              {faults ? counted(faults, "fault", "faults") : "No faults found"}
            </span>
          )}
          {!!faults && !!looks && " · "}
          {!!looks && `${looks.toLocaleString("en")} worth a look`}
          {!isCurrent && (
            <span className="sr-only">, before your last edit</span>
          )}
        </button>
      )}
      {!!(faults + looks) && (
        <span className="line-wide line-keys">
          <button
            type="button"
            className="line-step"
            aria-label="Previous finding"
            title="Previous finding (Shift F8)"
            disabled={!next}
            onClick={() => onFinding?.(true)}
          >
            ‹
          </button>
          <button
            type="button"
            className="line-step"
            aria-label="Next finding"
            title="Next finding (F8)"
            disabled={!next}
            onClick={next}
          >
            ›
          </button>
          <kbd>F8</kbd>
        </span>
      )}
      <span className="line-gap" />
      {frozen ? (
        <button className="text-link" onClick={onUnfreeze}>
          Back to editing ↩
        </button>
      ) : (
        <label className="auto-label line-wide">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => onAuto(e.target.checked)}
          />{" "}
          Check as I edit
        </label>
      )}
      <span className="line-wide line-place">
        {place && `Ln ${place.line}, Col ${place.column} · `}
        {counted(lines, "line", "lines")}
      </span>
    </>
  );
}
