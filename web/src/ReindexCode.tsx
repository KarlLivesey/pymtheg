// SPDX-License-Identifier: MIT
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import type { AutoSyncStatus } from "../../src/graph/auto-sync";
import type { StaleFile } from "../../src/graph/command-snapshot";
import type { GraphProgress } from "../../src/graph/commands";
import { api } from "./api";
import { GraphReadError } from "./GraphReadError";
import { useFocusOnRemoval } from "./useFocusOnRemoval";

interface IndexRun {
  id?: string;
  completedRevision?: number;
  state: "none" | "running" | "complete" | "error" | "cancelled";
  progress?: GraphProgress | null;
  /** What the run said so far; also of one that ended without a result. */
  notices?: string[];
  counts?: { files?: number; failed?: number; partial?: number };
  incomplete?: boolean;
  staleFileCount?: number;
  firstStaleFile?: StaleFile;
  failedFileCount?: number;
  firstFailedPath?: string;
  firstFailedReason?: string;
  firstPartial?: { path: string; reason: string };
  error?: string;
  autoSync?: AutoSyncStatus;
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

const staleReason: Record<StaleFile["change"], string> = {
  added: "was added",
  changed: "changed",
  removed: "was removed",
  "module-version": "has a different language analyser or version",
  context: "changed as a project or dependency input",
  unreadable: "could not be read",
};

const languages = new Map([
  ["go", "Go"],
  ["rust", "Rust"],
  ["typescript", "TypeScript/JavaScript"],
]);

const filePhases = new Set(["inventory", "parse", "analyze"]);

function phaseCount(progress?: GraphProgress | null) {
  if (!progress) return;
  const { phase, done, total } = progress;
  if (phase === "check-links" || phase === "resolve-links") {
    if (done >= 0 && done < total) return { value: done, max: total };
    return;
  }
  if (!filePhases.has(phase)) return;
  // Some analysers only report the start and end of the whole project.
  if (phase === "analyze" && done === 0) return;
  if (total > 0 && done >= 0 && done <= total)
    return { value: done, max: total };
}

function indexProgress(progress: GraphProgress) {
  const { phase, done, total, module } = progress;
  const language = module && languages.get(module);
  const files = total === 1 ? "file" : "files";
  const counted = phaseCount(progress);
  const count = counted ? ` · ${done} of ${total} ${files}` : "…";
  switch (phase) {
    case "inventory":
      return `Checking for changes${count}`;
    case "check-links":
      return counted
        ? `Checking ${language || "code"} links · ${done} of ${total}`
        : `Finishing ${language || "code"} analysis…`;
    case "resolve-links":
      return counted
        ? `Resolving ${language || "code"} links · ${done} of ${total}`
        : `Finishing ${language || "code"} resolution…`;
    case "parse":
      // The parse count spans languages. Analysis restarts for each one.
      return `Parsing${count}`;
    case "analyze":
      if (done === 0 && total > 0)
        return `Analysing ${language || "code"} across ${total} ${files}…`;
      return `Analysing ${language || "code"}${count}`;
    case "resolve": {
      // The outer phase reports the project file total.
      if (total > 0 && done === total)
        return `Finishing ${language || "code"} resolution…`;
      const links = language ? `${language} links` : "links";
      return total > 0
        ? `Resolving ${links} across ${total} ${files}…`
        : `Resolving ${links}…`;
    }
    case "download":
      return "Downloading dependencies…";
    case "complete":
      // The worker can still be finishing after the last progress message.
      return "Finishing the index…";
    default:
      return "Indexing code…";
  }
}

// File updates report the last file processed. Other phases may put
// command output in path. Keep frequent path changes outside the live status.
function progressDetails(progress?: GraphProgress | null) {
  return (
    <>
      <progress aria-label="Current indexing phase" {...phaseCount(progress)} />
      {progress?.path && filePhases.has(progress.phase) && (
        <div className="index-last-file muted">
          Last file
          <span title={progress.path}>
            <bdi dir="ltr">{progress.path}</bdi>
          </span>
        </div>
      )}
    </>
  );
}

const noticesOf = ({ notices }: { notices?: readonly string[] }) =>
  notices?.map((notice) => (
    <p key={notice} role="status" className="index-notice">
      {notice}
    </p>
  ));

function indexStatus(run: IndexView, statusError?: string) {
  if (run.state === "checking") return " Checking whether indexing started…";
  if (run.state === "unconfirmed")
    return ` Could not confirm indexing started. Try again. ${run.error}`;
  if (run.state === "running")
    return run.progress ? " " + indexProgress(run.progress) : " Starting…";
  if (run.state === "complete") {
    const failed = run.failedFileCount ?? run.counts?.failed ?? 0;
    const partial = run.counts?.partial ?? 0;
    if (failed || partial) {
      const path = run.firstFailedPath ?? run.firstPartial?.path;
      const reason = run.firstFailedReason ?? run.firstPartial?.reason;
      const problems = [];
      if (failed)
        problems.push(`${failed} ${failed === 1 ? "file" : "files"} failed`);
      if (partial)
        problems.push(
          `${partial} ${partial === 1 ? "file was" : "files were"} only partially indexed`,
        );
      return (
        <>
          {" "}
          {problems.join(" and ")} in the last Studio run.{" "}
          {path && (
            <>
              Check <code>{path}</code>.{" "}
              {reason && (
                <>
                  {reason} <br />
                </>
              )}
            </>
          )}
          Run <code>pymtheg graph status</code> for details, then fix the issues
          and re-index.
        </>
      );
    }
    if (run.incomplete) {
      if (run.staleFileCount) {
        const file = run.firstStaleFile;
        return (
          <>
            {" "}
            The last Studio index was incomplete and out of date.{" "}
            {file && (
              <>
                <code>{file.path}</code>{" "}
                {staleReason[file.change] ?? "is out of date"}.{" "}
              </>
            )}
            {file?.change === "unreadable"
              ? "Check read access, then re-index."
              : "Re-index when edits are finished."}{" "}
            Run <code>pymtheg graph status</code> for details.
          </>
        );
      }
      return (
        <>
          {" "}
          The last Studio index was incomplete. Re-index to try again. If the
          problem persists, run <code>pymtheg graph index --json</code> for
          details.
        </>
      );
    }
    const files = run.counts?.files;
    if (files === undefined) return " Indexing complete.";
    return ` Indexed ${files} ${files === 1 ? "file" : "files"}.`;
  }
  if (run.state === "error") {
    if (statusError && run.error === statusError)
      return " The index did not finish.";
    return ` The index did not finish: ${run.error ?? "unknown error"}`;
  }
  if (run.state === "cancelled") return " Indexing cancelled.";
  return "";
}

/**
 * Re-index the project's code from Studio, showing the run's progress. While
 * auto-sync keeps the index current the button is not offered; when it is off
 * or cannot watch the tree, it is, with the reason.
 */
export function ReindexCode({
  onIndexed,
  focusTarget,
  hideIdle = false,
  graphSync,
  statusError,
  first = false,
  saysAge = true,
  isQuiet = false,
  look = "secondary",
}: {
  onIndexed: (completedRevision?: number) => void;
  /** Say nothing while auto-sync keeps the index current. */
  hideIdle?: boolean;
  /** A graph refresh can notice an automatic update while this view is idle. */
  graphSync?: AutoSyncStatus | undefined;
  /** The graph may already show the same recovery steps beside Retry status. */
  statusError?: string;
  focusTarget?: RefObject<HTMLElement | null>;
  /** The code was never read. */
  first?: boolean;
  /** Say that Studio does not follow the files, unless what stands beside it
   * tells how the index is. */
  saysAge?: boolean;
  /** One line at the end of something else. */
  isQuiet?: boolean;
  /** Primary where it is the one thing to do. */
  look?: "primary" | "secondary";
}) {
  const [run, setRun] = useState<IndexView | null>(null);
  const [starting, setStarting] = useState(false);
  const [readError, setReadError] = useState("");
  const startButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const indexed = useEffectEvent(onIndexed);
  const [autoSync, setAutoSync] = useState<IndexRun["autoSync"]>();
  const automatic =
    autoSync?.mode === "watching" || autoSync?.mode === "reading";
  const syncing = automatic && autoSync.pending;
  const running = run?.state === "running";
  const checking = run?.state === "checking";
  const idle = !running && !checking && !syncing && !starting;
  const notice = idle && graphSync?.pending ? graphSync : undefined;
  const handled = useRef<AutoSyncStatus | undefined>(undefined);
  const controls = useFocusOnRemoval(focusTarget);
  useEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      startButton.current?.focus();
    }
    // Read once for each new pending status. Only the job reply decides
    // whether to keep polling, even if the graph still says pending.
    const quiet =
      run &&
      !running &&
      !checking &&
      !syncing &&
      (!notice || notice === handled.current);
    // A second Rust run starts and ends without a change to the project.
    if (quiet && !automatic) return;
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
      if (notice) handled.current = notice;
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
      // Automatic updates have their own workspace notification. The last
      // manual job can still say "complete" on every progress read.
      if ((running || checking) && next.state === "complete")
        indexed(next.completedRevision);
    }
    // Rejoin an active job on entry. Only schedule another read after a reply.
    if (running || syncing || quiet)
      timer = window.setTimeout(
        () => void read(),
        running ? 500 : syncing ? 1000 : 15_000,
      );
    else void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [run, running, checking, syncing, notice, automatic]);

  async function start() {
    if (document.activeElement === startButton.current)
      focusTarget?.current?.focus({ preventScroll: true });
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
  const retry =
    readError &&
    readError !== statusError &&
    ` Cannot read index progress. Retrying… ${readError}`;
  if (hideIdle && !run && !readError) return null;
  // It was said already, and nothing more is known.
  if (!run && readError && readError === statusError) return null;
  if (!running && automatic) {
    if (hideIdle && !syncing && !autoSync.secondRun) return null;
    return (
      <div className="reindex-code">
        <span role="status">
          {syncing && autoSync.progress
            ? indexProgress(autoSync.progress)
            : syncing
              ? first
                ? "Reading the code…"
                : "Code index: updating for recent changes."
              : autoSync.secondRun
                ? "Code index: complete. Links in Rust code behind features are being worked out."
                : first
                  ? "Studio reads it as soon as there is some here."
                  : "Code index: kept current as files change."}
          {retry}
        </span>
        {syncing && progressDetails(autoSync.progress)}
        {syncing && noticesOf(autoSync)}
      </div>
    );
  }
  return (
    <div
      className={`reindex-code ${isQuiet ? "quiet" : ""}`.trim()}
      ref={controls}
    >
      {autoSync && !automatic && !first && saysAge && (
        <p>
          {isQuiet
            ? "The code is as it was when it was last read."
            : `${
                autoSync.mode === "on-demand"
                  ? `Studio cannot follow changes to the files: ${autoSync.reason}.`
                  : "Studio does not follow changes to the files here."
              } What it says of the code is as of the last index: re-index after a change.`}
        </p>
      )}
      <button
        ref={startButton}
        data-read-code
        type="button"
        className={isQuiet ? "text-link" : `button ${look}`}
        title={
          isQuiet && autoSync?.mode === "on-demand"
            ? `Studio cannot follow changes to the files: ${autoSync.reason}.`
            : undefined
        }
        disabled={!run || starting || running || checking}
        onClick={() => void start()}
      >
        {first
          ? starting || running
            ? "Reading the code…"
            : "Read the code"
          : starting || running
            ? "Re-indexing code…"
            : isQuiet
              ? "Read it again"
              : "Re-index code"}
      </button>
      {running && run.id && (
        <CancelIndex key={run.id} id={run.id} ref={cancelButton} />
      )}
      <span role="status">
        {!run && !readError && " Checking index status…"}
        {starting
          ? " Starting…"
          : run &&
            // How an earlier run ended is of its age, too.
            (saysAge || run.state !== "complete") &&
            indexStatus(run, statusError)}
        {retry}
      </span>
      {running && progressDetails(run.progress)}
      {run && "notices" in run && noticesOf(run)}
    </div>
  );
}

/** Keep the last answer during refresh failures so a running job's
 * progress and cancel control stay mounted. */
export function useCodeIndex(changes: number) {
  const [indexExists, setIndexExists] = useState<boolean>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api("code-graph/status?only=exists", undefined, signal)
      .then((value) => {
        if (signal.aborted) return;
        const exists = (value as { indexExists?: unknown } | null)?.indexExists;
        if (typeof exists !== "boolean") throw Error("Invalid index status.");
        setIndexExists(exists);
        setError("");
      })
      .catch((e: unknown) => {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [changes, attempt]);
  return {
    indexExists,
    error,
    retry: () => {
      setError("");
      setAttempt((n) => n + 1);
    },
  };
}

type CodeIndexState = ReturnType<typeof useCodeIndex>;

export function IndexStatusError({ index }: { index: CodeIndexState }) {
  return (
    <GraphReadError
      error={index.error && `Could not read code index status. ${index.error}`}
      label="Retry index status"
      retry={index.retry}
    />
  );
}

/** Why built states may be behind the code, with a re-index in Studio: no
 * index yet, or files changed since the last one. */
export function CodeIndexNotice({
  reads,
  staleFiles,
  onIndexed,
}: {
  reads: number;
  staleFiles: number;
  onIndexed: () => void;
}) {
  const index = useCodeIndex(reads);
  if (index.indexExists === undefined || (index.indexExists && !staleFiles))
    return <IndexStatusError index={index} />;
  return (
    <div className="code-index-notice">
      <IndexStatusError index={index} />
      <p role="status">
        {index.indexExists
          ? `${staleFiles} file${staleFiles === 1 ? "" : "s"} changed since the last code index, so built states may be out of date.`
          : "The code has not been indexed yet, so code-linked records cannot be confirmed built and code links cannot be checked."}
      </p>
      <ReindexCode saysAge={false} onIndexed={onIndexed} />
    </div>
  );
}
