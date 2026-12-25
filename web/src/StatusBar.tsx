// SPDX-License-Identifier: MIT
// The status bar: the running or selected run, its snapshot, the buffer
// revision and whether recovery has saved the unsaved work.
import type { StudioRun } from "../../src/studio/protocol";
import { runKind, runProgress, snapshotLabel } from "./app-helpers";

const runNames = {
  check: "Check",
  simulate: "Simulation",
  verify: "Verification",
};

export function StatusBar({
  current,
  active,
  previous,
  revision,
  recovery,
  hasUnsavedWork,
}: {
  current: StudioRun | null;
  active: StudioRun | undefined;
  previous: boolean;
  revision: number;
  recovery: {
    status: "loading" | "saving" | "saved" | "error";
    acknowledgedRevision: number | null | undefined;
    currentAcknowledged: boolean;
  };
  hasUnsavedWork: boolean;
}) {
  return (
    <footer
      className="statusbar"
      data-run-id={current?.id ?? ""}
      data-recovery-revision={recovery.acknowledgedRevision ?? ""}
      data-recovery-current={recovery.currentAcknowledged}
    >
      <span aria-live="polite">
        <i className={active || previous ? "status-busy" : "status-ready"} />
        {active
          ? `${runNames[active.request.kind]} · ${runProgress(active)}`
          : current
            ? `${previous ? "Previous run · " : ""}${current.status} · ${runKind(current)}`
            : "Ready"}
      </span>
      <span
        title={`${current ? snapshotLabel(current, "detail") : "No run yet"} · buffer revision ${revision}`}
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
                ? "Recovery unavailable"
                : "Loading recovery"}
        </span>
      </span>
    </footer>
  );
}
