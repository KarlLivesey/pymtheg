// SPDX-License-Identifier: MIT
// The status bar: the running or selected run, its snapshot, the buffer
// revision and whether recovery has saved the unsaved work.
import type { StudioRun } from "../../src/studio/protocol";
import { runKind } from "./app-helpers";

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
  const report = current?.report ?? null;
  return (
    <footer
      className="statusbar"
      data-run-id={current?.id ?? ""}
      data-recovery-revision={recovery.acknowledgedRevision ?? ""}
      data-recovery-current={recovery.currentAcknowledged}
    >
      <span>
        <i className={active || previous ? "status-busy" : "status-ready"} />
        {active
          ? `Running ${active.request.kind} · ${active.phase}`
          : current
            ? `${previous ? "Previous run · " : ""}${current.status} · ${runKind(current)}`
            : "Ready"}
      </span>
      <span
        title={`${report ? `Snapshot ${report.snapshot.id.slice(0, 12)}` : "No run yet"} · buffer revision ${revision}`}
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
