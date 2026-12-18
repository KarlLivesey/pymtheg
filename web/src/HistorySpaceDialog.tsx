// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";
import {
  historyStatusLines,
  type HistoryStatus,
} from "../../src/architecture/history-status-lines";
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
