// SPDX-License-Identifier: MIT
/** Deletes a planning record after a confirmation, with the rule the CLI
 * (`plan remove`) and MCP share: refused, naming what depends on it, while
 * anything does. Earlier revisions keep the record. */
import { useState } from "react";
import { api } from "./api";
import { shownRecordId } from "./display";

export function RemovePlanRecord({
  id,
  contentHash,
  disabled,
  onRemoved,
}: {
  /** The record ID without `plan:`. */
  id: string;
  /** The record's content hash as shown: a record changed since is not
   * deleted (the view reloads with the change). */
  contentHash: string;
  disabled: boolean;
  onRemoved: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const remove = () => {
    setBusy(true);
    setError("");
    api("plan-versions/remove-record", { item: id, expectedHash: contentHash })
      .then(() => onRemoved(id))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        setConfirming(false);
      })
      .finally(() => setBusy(false));
  };
  return (
    <>
      {confirming ? (
        <span role="group" aria-label={`Delete ${shownRecordId(id)}?`}>
          Delete {shownRecordId(id)}? Earlier revisions keep it.{" "}
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={remove}
          >
            Delete
          </button>{" "}
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep record
          </button>
        </span>
      ) : (
        <button
          type="button"
          className="button secondary"
          disabled={disabled}
          onClick={() => {
            setError("");
            setConfirming(true);
          }}
        >
          Delete planning record
        </button>
      )}
      {error && (
        <p className="message error-message" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
