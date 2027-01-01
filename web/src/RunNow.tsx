// SPDX-License-Identifier: MIT
// That a check runs, how far it is, and the way to stop it: in the sentence
// that tells how the design stands, as that is where one looks for it.
import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import type { StudioRun } from "../../src/studio/protocol";
import { runProgress } from "./app-helpers";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import type { useRunCancellation } from "./WorkspaceToolbar";

/** A check that takes no longer needs no way to stop it. */
const shortMs = 400;

export function RunNow({
  run,
  file,
  cancellation,
  sentence,
}: {
  run: StudioRun;
  /** The one that is open: of another's run the name is said. */
  file: string;
  cancellation: ReturnType<typeof useRunCancellation>;
  /** It takes the focus when the run ends while that is on the way to stop. */
  sentence: RefObject<HTMLElement | null>;
}) {
  const [lasting, setLasting] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => setLasting(run.id), shortMs);
    return () => clearTimeout(timer);
  }, [run.id]);
  const button = useFocusOnRemoval(sentence);
  const canStop = lasting === run.id && !!cancellation;
  const stop = useEffectEvent(() => cancellation?.cancel());
  const byKey = canStop && cancellation.isOwn;
  // From the text, the sentence and the button that began it, where nothing
  // else is there for Escape to close; and only what this window began.
  useEffect(() => {
    if (!byKey) return;
    const pressed = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        (at.matches(".cm-content") ||
          at.closest(".results-head, .run-controls"))
      )
        stop();
    };
    document.addEventListener("keydown", pressed);
    return () => document.removeEventListener("keydown", pressed);
  }, [byKey]);
  const isOther = run.request.file !== file;
  return (
    <span className="run-line">
      <span role="status" className="run-now">
        {isOther && `${run.request.file}: `}
        {runProgress(run)}
      </span>{" "}
      {canStop && (
        <button
          ref={button}
          type="button"
          className="text-link stop-run"
          title={byKey ? "Stop (Escape)" : undefined}
          aria-label={
            isOther ? `Stop the check of ${run.request.file}` : "Stop"
          }
          aria-disabled={cancellation.pending || undefined}
          onClick={cancellation.cancel}
        >
          {cancellation.pending ? "Stopping…" : "Stop"}
        </button>
      )}{" "}
    </span>
  );
}
