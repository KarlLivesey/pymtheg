// SPDX-License-Identifier: MIT
import type { FocusTarget } from "./CodeGraphPanel";

/** The start stays available while browsing for a destination. */
export function CallPathStart({
  start,
  onShow,
  onClear,
}: {
  start: FocusTarget;
  onShow: () => void;
  onClear: () => void;
}) {
  return (
    <div className="code-graph-start" role="group" aria-label="Call path start">
      <span>Call path starts at</span>
      <button type="button" className="text-link" onClick={onShow}>
        {start.name} · {start.file}
      </button>
      <button type="button" className="button secondary" onClick={onClear}>
        Clear start
      </button>
    </div>
  );
}

/** Changing the next path's start leaves the displayed trace alone. */
export function CallPathActions({
  start,
  selected,
  onStart,
  onPath,
}: {
  start: FocusTarget | null;
  selected: FocusTarget;
  onStart: (node: FocusTarget) => void;
  onPath: (to: string) => void;
}) {
  if (start?.id === selected.id)
    return (
      <span className="muted">
        Select another declaration to trace a call path.
      </span>
    );
  return (
    <>
      {start && (
        <button
          type="button"
          className="button secondary"
          onClick={() => onPath(selected.id)}
        >
          Call path from {start.name} to here
        </button>
      )}
      <button
        type="button"
        className="text-link"
        onClick={() => onStart(selected)}
      >
        {start ? "Start here instead" : "Start a call path here"}
      </button>
    </>
  );
}
