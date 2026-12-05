// SPDX-License-Identifier: MIT
// The status bar: the running or selected run, its snapshot, the buffer
// revision and whether recovery has saved the unsaved work.
import type { StudioRun } from "../../src/studio/protocol";

export function StatusBar({
  current,
  active,
  revision,
  recovery,
  hasUnsavedWork,
}: {
  current: StudioRun | null;
  active: StudioRun | undefined;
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
        <i className={active ? "status-busy" : "status-ready"} />
        {active
          ? `Running ${active.request.kind} · ${active.phase}`
          : current
            ? `${current.status} · ${current.request.kind}`
            : "Ready"}
      </span>
      <span>
        {report ? `Snapshot ${report.snapshot.id.slice(0, 12)}` : "No run yet"}{" "}
        · Buffer revision {revision}
        <span className="status-separator">|</span>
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
