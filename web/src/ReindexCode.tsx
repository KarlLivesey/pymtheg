// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { api } from "./api";

interface IndexRun {
  state: "none" | "running" | "complete" | "error" | "cancelled";
  progress?: { phase: string; done: number; total: number } | null;
  counts?: { files?: number; symbols?: number };
  error?: string;
  autoSync?: { mode: string; pending: boolean; reason?: string };
}

/**
 * Re-index the project's code from Studio, showing the run's progress. While
 * auto-sync keeps the index current the button is not offered; when it is off
 * or cannot watch the tree, it is, with the reason.
 */
export function ReindexCode({ onIndexed }: { onIndexed: () => void }) {
  const [run, setRun] = useState<IndexRun | null>(null);
  const [autoSync, setAutoSync] = useState<IndexRun["autoSync"]>();
  useEffect(() => {
    let live = true;
    api("code-index")
      .then((value) => live && setAutoSync((value as IndexRun).autoSync))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const running = run?.state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      api("code-index")
        .then((value) => {
          const next = value as IndexRun;
          setRun(next);
          if (next.state === "complete") onIndexed();
        })
        .catch(() => {});
    }, 500);
    return () => clearInterval(timer);
  }, [running, onIndexed]);
  if (
    !running &&
    (autoSync?.mode === "watching" || autoSync?.mode === "reading")
  )
    return (
      <div className="reindex-code">
        <span role="status">
          {autoSync.pending
            ? "Code index: updating for recent changes."
            : "Code index: kept current as files change."}
        </span>
      </div>
    );
  return (
    <div className="reindex-code">
      {autoSync?.mode === "on-demand" && (
        <span>Auto-sync cannot watch this project: {autoSync.reason}. </span>
      )}
      <button
        type="button"
        className="button secondary"
        disabled={running}
        onClick={() =>
          void api("code-index", {})
            .then((value) => setRun(value as IndexRun))
            .catch((e: unknown) =>
              setRun({
                state: "error",
                error: e instanceof Error ? e.message : String(e),
              }),
            )
        }
      >
        {running ? "Re-indexing code…" : "Re-index code"}
      </button>
      <span role="status">
        {running
          ? run.progress
            ? ` ${run.progress.phase}: ${run.progress.done} of ${run.progress.total}`
            : " starting"
          : run?.state === "complete"
            ? ` Indexed ${run.counts?.files ?? 0} ${run.counts?.files === 1 ? "file" : "files"}.`
            : run?.state === "error"
              ? ` The index did not finish: ${run.error ?? "unknown error"}`
              : ""}
      </span>
    </div>
  );
}
