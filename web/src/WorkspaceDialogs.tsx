// SPDX-License-Identifier: MIT
// Small workspace dialogs: recovery review and the
// data-shape loading notice.
import type { RecoveryView } from "../../src/studio/recovery";
import { downloadJson } from "./app-helpers";
import { Dialog } from "./ui/Dialog";

export function RecoveryReviewDialog({
  review,
  buffers,
  onClose,
  onResume,
}: {
  review: RecoveryView;
  buffers: Record<string, string>;
  onClose: () => void;
  onResume: (revision: RecoveryView["revision"]) => void;
}) {
  return (
    <Dialog
      title="Review the saved recovery draft"
      wide
      onClose={onClose}
      actions={
        <>
          <button className="button secondary" onClick={onClose}>
            Keep both unchanged
          </button>
          <button
            className="button secondary"
            onClick={() => downloadJson(review, "pymtheg-recovery.json")}
          >
            Download saved recovery
          </button>
          <button
            className="button primary"
            onClick={() => {
              onResume(review.revision);
              onClose();
            }}
          >
            Use this window for recovery
          </button>
        </>
      }
    >
      <p>
        Your current editor buffers are unchanged. Another window may have saved
        the versions below. Download them before replacing recovery if you need
        both. Original source files will not change.
      </p>
      {review.drafts.length === 0 ? (
        <p>No unsaved files in the saved recovery record.</p>
      ) : (
        review.drafts.map((d) => (
          <details key={d.path}>
            <summary>{d.path}</summary>
            <h3>Saved recovery</h3>
            <pre className="disk-preview">{d.text}</pre>
            <h3>This window</h3>
            <pre className="disk-preview">
              {buffers[d.path] ?? "No buffer open for this file."}
            </pre>
          </details>
        ))
      )}
    </Dialog>
  );
}

export function OpeningTypeDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title="Opening data shape"
      onClose={onClose}
      actions={
        <button className="button secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <p>Checking the current source and loading its fields.</p>
    </Dialog>
  );
}
