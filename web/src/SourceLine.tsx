// SPDX-License-Identifier: MIT
// The editor's part of the bottom line: how many faults the text has, the way
// from one to the next, and where the caret is.
import { useMemo, useState } from "react";
import { countRows, isFound, titlesOf } from "../../src/reporting/finding-list";
import type { Report } from "../../src/reporting/report";
import { counted } from "./app-helpers";
import { Button } from "./ui/Button";

/** What a check found in one file; null where it did not read that file. */
function foundIn(report: Report | null | undefined, path: string) {
  if (!report?.snapshot.files.some(({ file }) => file === path)) return null;
  const here = report.diagnostics.filter(
    (one) => one.span.file === path && isFound(one),
  );
  return countRows(here, titlesOf(report));
}

export function SourceLine({
  report,
  path,
  isCurrent,
  onFinding,
  place,
  typing,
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
  /** While one types with little room, what is done next is here. */
  typing: { onUndo: (() => void) | undefined; onCheck: () => void } | undefined;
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
          {typing ? (
            <Signs faults={faults} looks={looks} isOld={!isCurrent} />
          ) : (
            <>
              {!!(faults + looks) && (
                <i
                  className={`fault-sign ${faults ? "fault" : "look"} ${isCurrent ? "" : "old"}`}
                  aria-hidden="true"
                />
              )}
              {(!!faults || !looks) && (
                <span className={faults ? "line-faults" : ""}>
                  {faults
                    ? counted(faults, "fault", "faults")
                    : "Nothing wrong found"}
                </span>
              )}
              {!!faults && !!looks && " · "}
              {!!looks && `${looks.toLocaleString("en")} worth a look`}
            </>
          )}
          {!isCurrent && (
            <span className="sr-only">, before your last edit</span>
          )}
        </button>
      )}
      {typing && <span className="line-gap" />}
      {typing ? (
        // They do not take the focus from the text: the keyboard stays.
        <span
          className="line-keys"
          onMouseDown={(event) => event.preventDefault()}
        >
          <Button bar disabled={!typing.onUndo} onClick={typing.onUndo}>
            Undo
          </Button>
          <Button bar aria-label="Next finding" disabled={!next} onClick={next}>
            ›
          </Button>
          <Button bar look="primary" onClick={typing.onCheck}>
            Check
          </Button>
          <Button
            bar
            onClick={() => (document.activeElement as HTMLElement).blur()}
          >
            Done
          </Button>
        </span>
      ) : (
        !!(faults + looks) && (
          <span className="line-keys">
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
        )
      )}
      {!typing && <span className="line-gap" />}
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

/** How many of each, where there is no room for words. */
function Signs({
  faults,
  looks,
  isOld,
}: {
  faults: number;
  looks: number;
  isOld: boolean;
}) {
  const old = isOld ? "old" : "";
  return (
    <>
      <span className="sr-only">
        {faults || looks
          ? `${counted(faults, "fault", "faults")}, ${looks} worth a look`
          : "Nothing wrong found"}
      </span>
      {(!!faults || !looks) && (
        <span className={faults ? "line-faults" : ""} aria-hidden="true">
          {!!faults && <i className={`fault-sign fault ${old}`} />}
          {faults || "Nothing wrong"}
        </span>
      )}
      {!!looks && (
        <span className="line-looks" aria-hidden="true">
          <i className={`fault-sign look ${old}`} />
          {looks}
        </span>
      )}
    </>
  );
}
