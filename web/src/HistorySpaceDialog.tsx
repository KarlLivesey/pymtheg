// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import {
  compressionLimitLines,
  historyStatusLines,
  type HistoryStatus,
} from "../../src/architecture/history-status-lines";
import { api } from "./api";
import type { compactHistory } from "../../src/architecture/history-maintenance";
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
          {data.storageVersion !== null && <CompressionPreview />}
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
type Estimate = Awaited<ReturnType<typeof compactHistory>>;
function CompressionPreview() {
  const request = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Estimate>();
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
    setProgress("Checking compression…");
    setResult(undefined);
    setError("");
    try {
      const answer = await api(
        "architecture/history-compression",
        undefined,
        signal,
        (message) => {
          if (!signal.aborted) setProgress(message);
        },
      );
      if (!signal.aborted) setResult(answer as Estimate);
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
      <button className="button secondary" onClick={() => void preview()}>
        {progress
          ? "Cancel preview"
          : error
            ? "Retry preview"
            : "Preview compression"}
      </button>
      <div role="status">
        {progress}
        {result && (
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
        )}
        {result &&
          compressionLimitLines(result).map((line) => <p key={line}>{line}</p>)}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
