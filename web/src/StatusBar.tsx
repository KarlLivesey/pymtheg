// SPDX-License-Identifier: MIT
// The status bar: the running or selected run, its snapshot, the buffer
// revision and whether recovery has saved the unsaved work.
import { type RefObject, useMemo, useRef, useState } from "react";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { reportStatus } from "../../src/reporting/status";
import type { StudioRun } from "../../src/studio/protocol";
import type { useRunCancellation } from "./WorkspaceToolbar";
import { runKind, runProgress, snapshotLabel } from "./app-helpers";
import { Button } from "./ui/Button";

const runNames = {
  check: "Check",
  simulate: "Simulation",
  verify: "Verification",
};

// Remember just the ID of the run seen in progress in this view,
// without keeping a report alive after it leaves History.
export function BackgroundRun({
  active,
  runs,
  editor,
  cancellation,
  onOpen,
}: {
  active: StudioRun | undefined;
  runs: StudioRun[];
  editor:
    | {
        selectedId: string | undefined;
        content: RefObject<HTMLDivElement | null>;
      }
    | undefined;
  cancellation: ReturnType<typeof useRunCancellation>;
  onOpen: (run: StudioRun, tab: "findings" | "compare") => void;
}) {
  const status = useRef<HTMLSpanElement>(null);
  const cancelButton = useFocusOnRemoval(status);
  const message = useFocusOnRemoval(editor?.content);
  const [seen, setSeen] = useState(active?.id);
  if (active && active.id !== seen) setSeen(active.id);
  // The toolbar already shows progress. Offer only a different result,
  // and forget it once selected so going back in History cannot revive it.
  let run = editor ? undefined : active;
  if (!active && seen) {
    if (seen === editor?.selectedId) setSeen(undefined);
    else run = runs.find((item) => item.id === seen);
  }
  const report = run?.status === "completed" ? run.report : null;
  const outcome = useMemo(() => report && reportStatus(report), [report]);
  if (!run || run.status === "superseded") return null;
  return (
    <div className="message" ref={message}>
      <span ref={status} role="status" tabIndex={-1}>
        {active ? runNames[active.request.kind] : `Run · ${run.request.kind}`} ·{" "}
        {run.request.file} ·{" "}
        {active ? runProgress(active) : (outcome ?? run.status)}
      </span>
      {cancellation ? (
        <Button
          bar
          ref={cancelButton}
          onClick={cancellation.cancel}
          aria-disabled={cancellation.pending}
        >
          {cancellation.pending ? "Cancelling…" : "Cancel design run"}
        </Button>
      ) : (
        <>
          <Button bar onClick={() => onOpen(run, "findings")}>
            Inspect run
          </Button>
          {run.report && (
            <Button bar onClick={() => onOpen(run, "compare")}>
              Compare run
            </Button>
          )}
          <Button bar onClick={() => setSeen(undefined)}>
            Dismiss run status
          </Button>
        </>
      )}
    </div>
  );
}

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
