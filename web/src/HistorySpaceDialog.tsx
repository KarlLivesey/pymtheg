// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import {
  historyProjectionLines,
  historyStatusLines,
  type HistoryStatus,
} from "../../src/architecture/history-status-lines";
import { api } from "./api";
import type { HistoryEstimate } from "../../src/architecture/history-estimate-worker";
import { usePanelRead } from "./usePanelRead";

export function HistorySpaceDialog({
  activeRevision,
  close,
}: {
  activeRevision: string;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    title.current?.focus();
  }, []);
  const { data, error, retry } = usePanelRead<HistoryStatus>(
    "architecture/history-status",
    activeRevision,
  );
  const loading = !data && !error;
  const [usage, ...details] = data ? historyStatusLines(data) : [];

  return (
    <dialog
      ref={dialog}
      className="modal history-export"
      aria-labelledby="history-space-title"
      onClose={close}
    >
      <h2 id="history-space-title" ref={title} tabIndex={-1}>
        History space
      </h2>
      <p role="status">{loading ? "Checking history space…" : usage}</p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <ul>
            {details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p>
            Set limits in <code>.pymtheg/settings.json</code>. Pymtheg never
            prunes revisions automatically.
          </p>
          {data.storageVersion !== null && (
            <>
              <HistoryPreview />
              <PruningPreview />
            </>
          )}
        </>
      )}
      <div className="modal-actions">
        <button
          className="button secondary"
          aria-disabled={loading}
          onClick={() => !loading && retry()}
        >
          {error ? "Retry" : "Refresh"}
        </button>
        <button
          className="button primary"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </div>
    </dialog>
  );
}

// Refreshing usage or changing revisions unmounts this preview and discards
// its estimate, which belongs to the previous read of the store.
function PruningPreview() {
  const [keep, setKeep] = useState("");
  return (
    <>
      <h3>Old revisions</h3>
      <label>
        Minimum recent revisions to keep
        <input
          className="text-input"
          type="number"
          min="1"
          max={Number.MAX_SAFE_INTEGER}
          required
          value={keep}
          onChange={(event) => setKeep(event.target.value)}
        />
      </label>
      <HistoryPreview key={keep} keep={Number(keep)} />
    </>
  );
}

function HistoryPreview({ keep }: { keep?: number }) {
  const pruning = keep !== undefined;
  const action = pruning ? "pruning preview" : "preview";
  const request = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<HistoryEstimate>();
  useEffect(() => () => request.current?.abort(), []);

  async function preview() {
    if (request.current) {
      request.current.abort();
      request.current = null;
      setProgress("");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setProgress(pruning ? "Checking history…" : "Checking compression…");
    setResult(undefined);
    setError("");
    try {
      const answer = await api(
        pruning
          ? `architecture/history-prune-preview?keep=${keep}`
          : "architecture/history-compression",
        undefined,
        signal,
        (message) => {
          if (!signal.aborted) setProgress(message);
        },
      );
      if (!signal.aborted) setResult(answer as HistoryEstimate);
    } catch (e) {
      if (!signal.aborted) setError(String(e));
    } finally {
      if (!signal.aborted) {
        request.current = null;
        setProgress("");
      }
    }
  }

  return (
    <>
      <button
        className="button secondary"
        disabled={pruning && (!Number.isSafeInteger(keep) || keep < 1)}
        onClick={() => void preview()}
      >
        {progress
          ? `Cancel ${action}`
          : error
            ? `Retry ${action}`
            : pruning
              ? "Preview pruning"
              : "Preview compression"}
      </button>
      <div role="status">
        {progress}
        {result && <EstimateResult result={result} />}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function EstimateResult({ result }: { result: HistoryEstimate }) {
  if (!("keep" in result))
    return (
      <>
        <p>
          {result.reclaimedBytes ? (
            <>
              Lossless compression could reclaim{" "}
              {result.reclaimedBytes.toLocaleString("en-GB")} retained bytes.
              Run <code>pymtheg history compact --apply</code> to compress.
            </>
          ) : (
            "No further compression savings found."
          )}{" "}
          No changes saved.
        </p>
        {historyProjectionLines(result).map((line) => (
          <p key={line}>{line}</p>
        ))}
      </>
    );
  const { keep, revisions, protection, reclaimableBytes } = result;
  return (
    <>
      <p>
        {revisions
          ? `Would permanently remove ${revisions} ${revisions === 1 ? "revision" : "revisions"}. ` +
            (reclaimableBytes === null
              ? "Savings depend on a storage upgrade."
              : `This would free ${reclaimableBytes.toLocaleString("en-GB")} retained bytes.`)
          : "No revisions can be removed with this setting."}{" "}
        No changes saved.
      </p>
      {historyProjectionLines(result).map((line) => (
        <p key={line}>{line}</p>
      ))}
      {protection && (
        <p>
          Keeping {protection.kept} revisions because “{protection.label}” is
          protected ({protection.reasons.join(", ")}).
        </p>
      )}
      {revisions > 0 && (
        <p>
          Back up first. Run <code>pymtheg history prune --keep {keep}</code> to
          review again before confirming in the CLI.
        </p>
      )}
    </>
  );
}
