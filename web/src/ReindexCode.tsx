// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState, type Ref } from "react";
import { api } from "./api";

interface IndexRun {
  id?: string;
  state: "none" | "running" | "complete" | "error" | "cancelled";
  progress?: { phase: string; done: number; total: number } | null;
  counts?: { files?: number; symbols?: number };
  error?: string;
  autoSync?: { mode: string; pending: boolean; reason?: string };
}

type IndexView =
  | IndexRun
  | {
      state: "checking" | "unconfirmed";
      id: string | undefined;
      error: string;
    };

// Progress reads remain authoritative even if the cancel reply arrives late.
function CancelIndex({ id, ref }: { id: string; ref: Ref<HTMLButtonElement> }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function cancel() {
    setPending(true);
    setError("");
    try {
      await api("code-index/cancel", { id });
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="button secondary"
        aria-disabled={pending}
        onClick={pending ? undefined : () => void cancel()}
      >
        {pending ? "Cancelling…" : "Cancel indexing"}
      </button>
      {error && <span role="alert"> Could not cancel indexing. {error}</span>}
    </>
  );
}

function indexStatus(run: IndexView) {
  if (run.state === "checking") return " Checking whether indexing started…";
  if (run.state === "unconfirmed")
    return ` Could not confirm indexing started. Try again. ${run.error}`;
  if (run.state === "running") {
    const p = run.progress;
    return p ? ` ${p.phase}: ${p.done} of ${p.total}` : " Starting…";
  }
  if (run.state === "complete") {
    const files = run.counts?.files;
    if (files === undefined) return " Indexing complete.";
    return ` Indexed ${files} ${files === 1 ? "file" : "files"}.`;
  }
  if (run.state === "error")
    return ` The index did not finish: ${run.error ?? "unknown error"}`;
  if (run.state === "cancelled") return " Indexing cancelled.";
  return "";
}

/**
 * Re-index the project's code from Studio, showing the run's progress. While
 * auto-sync keeps the index current the button is not offered; when it is off
 * or cannot watch the tree, it is, with the reason.
 */
export function ReindexCode({ onIndexed }: { onIndexed: () => void }) {
  const [run, setRun] = useState<IndexView | null>(null);
  const [starting, setStarting] = useState(false);
  const [readError, setReadError] = useState("");
  const startButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const indexed = useEffectEvent(onIndexed);
  const [autoSync, setAutoSync] = useState<IndexRun["autoSync"]>();
  const running = run?.state === "running";
  const checking = run?.state === "checking";
  useEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      startButton.current?.focus();
    }
    if (run && run.state !== "running" && run.state !== "checking") return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number | undefined;
    async function read() {
      let next: IndexRun;
      try {
        next = (await api("code-index", undefined, signal)) as IndexRun;
      } catch (error) {
        if (signal.aborted) return;
        setReadError(error instanceof Error ? error.message : String(error));
        timer = window.setTimeout(() => void read(), 3000);
        return;
      }
      if (signal.aborted) return;
      setReadError("");
      setAutoSync(next.autoSync);
      // A lost start reply may leave a job running. Don't mistake an older
      // result for the outcome of this request or send a second start.
      if (run?.state === "checking" && (!next.id || next.id === run.id)) {
        setRun({ ...run, state: "unconfirmed" });
        return;
      }
      restoreFocus.current =
        next.state !== "running" &&
        cancelButton.current !== null &&
        document.activeElement === cancelButton.current;
      setRun(next);
      if (run && next.state === "complete") indexed();
    }
    // Rejoin an active job on entry. Only schedule another read after a reply.
    if (run?.state === "running")
      timer = window.setTimeout(() => void read(), 500);
    else void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [run]);

  async function start() {
    setStarting(true);
    try {
      setRun((await api("code-index", {})) as IndexRun);
    } catch (error) {
      setRun({
        state: "checking",
        id: run?.id,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setStarting(false);
    }
  }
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
        ref={startButton}
        type="button"
        className="button secondary"
        disabled={!run || starting || running || checking}
        onClick={() => void start()}
      >
        {starting || running ? "Re-indexing code…" : "Re-index code"}
      </button>
      {running && run.id && (
        <CancelIndex key={run.id} id={run.id} ref={cancelButton} />
      )}
      <span role="status">
        {!run && !readError && " Checking index status…"}
        {starting ? " Starting…" : run && indexStatus(run)}
        {readError && ` Cannot read index progress. Retrying… ${readError}`}
      </span>
    </div>
  );
}

/** Whether the project's code has been indexed, as Studio reads it. */
export interface CodeIndexState {
  indexExists: boolean;
}

/** Reads whether the code is indexed, again on each count of `changes` (a
 * planning change or a new code index). Null until the first answer. */
export function useCodeIndex(changes: number): CodeIndexState | null {
  const [state, setState] = useState<CodeIndexState | null>(null);
  useEffect(() => {
    let live = true;
    api("code-graph/status")
      .then((value) => {
        const v = value as Partial<CodeIndexState> | null;
        if (live) setState({ indexExists: !!v?.indexExists });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [changes]);
  return state;
}

/** Why built states may be behind the code, with a re-index in Studio: no
 * index yet, or files changed since the last one. */
export function CodeIndexNotice({
  index,
  staleFiles,
  onIndexed,
}: {
  index: CodeIndexState | null;
  staleFiles: number;
  onIndexed: () => void;
}) {
  if (!index || (index.indexExists && !staleFiles)) return null;
  return (
    <div className="code-index-notice">
      <p role="status">
        {index.indexExists
          ? `${staleFiles} file${staleFiles === 1 ? "" : "s"} changed since the last code index, so built states may be out of date.`
          : "The code has not been indexed yet, so code-linked records cannot be confirmed built and code links cannot be checked."}
      </p>
      <ReindexCode onIndexed={onIndexed} />
    </div>
  );
}
