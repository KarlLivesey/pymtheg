// SPDX-License-Identifier: MIT
// The status bar: the running or selected run, its snapshot, and whether
// recovery has saved the unsaved work.
import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { StudioRun } from "../../src/studio/protocol";
import { runKind, runProgress, snapshotLabel } from "./app-helpers";

const runNames = {
  check: "Check",
  simulate: "Simulation",
  verify: "Verification",
};

const ended: Record<StudioRun["status"], string> = {
  running: "running",
  completed: "completed",
  cancelled: "cancelled",
  superseded: "replaced by a newer check",
  failed: "failed",
};

// The bar is there once; what the open design says in it is the editor's.
let bar: HTMLElement | null = null;
const listeners = new Set<() => void>();
function setBar(next: HTMLElement | null) {
  bar = next;
  for (const listener of listeners) listener();
}
function onBar(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export function InStatusBar({ children }: { children: ReactNode }) {
  const element = useSyncExternalStore(onBar, () => bar);
  return element && createPortal(children, element);
}

export function StatusBar({
  current,
  active,
  isStarting,
  previous,
  recovery,
  hasUnsavedWork,
}: {
  current: StudioRun | null;
  active: StudioRun | undefined;
  /** One was asked for that is not under way yet. */
  isStarting: boolean;
  previous: boolean;
  recovery: {
    status: "loading" | "saving" | "saved" | "error";
    acknowledgedRevision: number | null | undefined;
    currentAcknowledged: boolean;
  };
  hasUnsavedWork: boolean;
}) {
  // A check of the text shown says what it found beside this, and its dot that
  // it runs: words that come and go would push that aside while one types.
  const run = active ?? current;
  const isPlain =
    run?.request.kind === "check" && (!!active || run.status === "completed");
  return (
    <footer
      className="statusbar"
      data-run-id={current?.id ?? ""}
      data-recovery-revision={recovery.acknowledgedRevision ?? ""}
      data-recovery-current={recovery.currentAcknowledged}
    >
      {(active || isStarting) && (
        <i className="status-busy" aria-hidden="true" />
      )}
      <span
        aria-live="polite"
        className={isPlain && !isStarting ? "sr-only" : "run-words"}
      >
        {isStarting
          ? "Starting…"
          : active
            ? `${runNames[active.request.kind]} · ${runProgress(active)}`
            : current
              ? `${previous ? "Previous run · " : ""}${ended[current.status]} · ${runKind(current)}`
              : "Ready"}
      </span>
      <div className="source-line" ref={setBar} />
      <span
        className={`draft-state ${recovery.status === "error" ? "is-lost" : ""}`}
        title={current ? snapshotLabel(current, "detail") : "No run yet"}
      >
        <span aria-live="polite">
          {recovery.status === "saved"
            ? hasUnsavedWork
              ? "Draft saved locally"
              : "No unsaved draft"
            : recovery.status === "saving"
              ? hasUnsavedWork
                ? "Saving local draft…"
                : "Saving workspace state…"
              : recovery.status === "error"
                ? "Drafts are not being kept"
                : "Loading recovery"}
        </span>
      </span>
    </footer>
  );
}
