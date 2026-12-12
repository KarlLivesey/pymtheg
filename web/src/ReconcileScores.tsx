// SPDX-License-Identifier: MIT
import { useState } from "react";

interface Decision {
  by: string;
  total: number;
  reason: string;
  expectedRevision: string;
}

export function ReconcileScores({
  target,
  revision,
  max,
  busy,
  onSave,
}: {
  target: string;
  revision: string;
  max: number;
  busy: boolean;
  onSave: (decision: Decision, done: () => void) => void;
}) {
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  if (openedAt === null)
    return (
      <>
        {" "}
        <button disabled={busy} onClick={() => setOpenedAt(revision)}>
          Reconcile
        </button>
      </>
    );
  const changed = openedAt !== revision;
  const close = () => setOpenedAt(null);
  return (
    <form
      aria-label={`Reconcile ${target}`}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || changed) return;
        const fields = new FormData(e.currentTarget);
        const value = (name: string) => {
          const field = fields.get(name);
          return typeof field === "string" ? field.trim() : "";
        };
        onSave(
          {
            by: value("by"),
            total: Number(value("total")),
            reason: value("reason"),
            expectedRevision: openedAt,
          },
          close,
        );
      }}
    >
      {changed && (
        <p role="alert">
          The design changed. Cancel and review the scores again.
        </p>
      )}
      <label>
        Reconciled by{" "}
        <input
          name="by"
          required
          autoFocus
          maxLength={120}
          pattern=".*\S.*"
          disabled={busy}
        />
      </label>{" "}
      <label>
        Agreed total (0–{max}){" "}
        <input
          name="total"
          type="number"
          required
          min={0}
          max={max}
          disabled={busy}
        />
      </label>{" "}
      <label>
        Reason{" "}
        <input
          name="reason"
          required
          maxLength={10000}
          pattern=".*\S.*"
          disabled={busy}
        />
      </label>{" "}
      <button type="submit" disabled={busy || changed}>
        Save reconciliation
      </button>{" "}
      <button type="button" disabled={busy} onClick={close}>
        Cancel
      </button>
    </form>
  );
}
