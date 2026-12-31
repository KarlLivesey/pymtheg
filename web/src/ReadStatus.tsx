// SPDX-License-Identifier: MIT
import { Slot } from "./Slots";
import "./read-status.css";

/** Whoever pressed a button in it goes on with the page once it is gone. */
function leaving(node: HTMLElement | null) {
  return () => {
    if (node?.contains(document.activeElement))
      document.querySelector("main")?.focus({ preventScroll: true });
  };
}

/** Shared by inline reads and reads that can start far down a page: those have
 * a `placement`, and stand with what else is at the edge (lower-edge.css). */
export function ReadStatus({
  label,
  failure,
  placement,
  onClose,
  cancelLabel,
}: {
  label: string;
  failure?:
    | {
        reason: string;
        retry: () => void;
        retryLabel: string;
        retryWord?: string;
      }
    | undefined;
  placement?: "top" | "bottom";
  onClose?: () => void;
  cancelLabel?: string;
}) {
  const status = (
    <div
      ref={leaving}
      className="read-status"
      role={failure ? "alert" : "status"}
      data-placement={placement}
    >
      <span className="read-indicator" aria-hidden="true">
        {failure && "!"}
      </span>
      <div className="read-description">
        <strong>{label}</strong>
        {failure && <div>{failure.reason}</div>}
      </div>
      {failure && (
        <button
          className="button secondary"
          aria-label={failure.retryLabel}
          onClick={failure.retry}
        >
          {failure.retryWord ?? "Retry"}
        </button>
      )}
      {onClose &&
        (failure ? (
          <button
            className="button secondary read-dismiss"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        ) : (
          <button
            className="button secondary"
            aria-label={cancelLabel}
            onClick={onClose}
          >
            Cancel
          </button>
        ))}
    </div>
  );
  return placement ? <Slot name="lower">{status}</Slot> : status;
}
