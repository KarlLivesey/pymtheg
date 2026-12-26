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
let element: HTMLElement | null = null;
const listeners = new Set<() => void>();
const place = {
  get: () => element,
  set: (next: HTMLElement | null) => {
    element = next;
    for (const listener of listeners) listener();
  },
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
export function InStatusBar({ children }: { children: ReactNode }) {
  const bar = useSyncExternalStore(place.subscribe, place.get);
  return bar && createPortal(children, bar);
}

export function StatusBar({
  current,
  active,
  previous,
  recovery,
  hasUnsavedWork,
}: {
  current: StudioRun | null;
  active: StudioRun | undefined;
  previous: boolean;
  recovery: {
    status: "loading" | "saving" | "saved" | "error";
    acknowledgedRevision: number | null | undefined;
    currentAcknowledged: boolean;
  };
  hasUnsavedWork: boolean;
}) {
  // That a check of this text is through is seen by what it found.
  const isPlain = !active && !previous && current?.status === "completed";
  return (
    <footer
      className="statusbar"
      data-run-id={current?.id ?? ""}
      data-recovery-revision={recovery.acknowledgedRevision ?? ""}
      data-recovery-current={recovery.currentAcknowledged}
    >
      <span aria-live="polite" className={isPlain ? "sr-only" : ""}>
        <i className={active || previous ? "status-busy" : "status-ready"} />
        {active
          ? `${runNames[active.request.kind]} · ${runProgress(active)}`
          : current
            ? `${previous ? "Previous run · " : ""}${ended[current.status]} · ${runKind(current)}`
            : "Ready"}
      </span>
      <div className="source-line" ref={place.set} />
      <span title={current ? snapshotLabel(current, "detail") : "No run yet"}>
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
