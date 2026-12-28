// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import type { DesignFocus, Neighbour } from "../../src/studio/design-focus";
import { api } from "./api";
import { RecordPicker, type PickedRecord } from "./RecordPicker";
import { SaveButton } from "./SaveButton";
import { Button } from "./ui/Button";

// Keep both endpoints and the revision as seen when the dialog opened.
export interface CallChange {
  caller: Pick<DesignFocus, "id" | "title" | "revision">;
  remove?: Neighbour;
}

export function DesignCall({
  change: { caller, remove },
  close,
  saved,
  refresh,
}: {
  change: CallChange;
  close: () => void;
  saved: (message: string) => void;
  refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState<
    Pick<PickedRecord, "id" | "name"> | undefined
  >(
    remove && {
      id: remove.id,
      name: remove.unresolved ? remove.id : remove.title,
    },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const title = remove ? "Remove call" : "Add call",
    /** Not off: what was pressed keeps the focus, and the dialog the keys. */
    saving = busy ? "Saving…" : undefined;
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  // It stays until the answer is there. Escape is taken at the key, wherever
  // the focus is: the `cancel` it sends the second time cannot be prevented.
  useEffect(() => {
    if (!busy) return;
    const hold = (event: KeyboardEvent) => {
      if (event.key === "Escape") event.preventDefault();
    };
    document.addEventListener("keydown", hold, true);
    return () => document.removeEventListener("keydown", hold, true);
  }, [busy]);
  async function save() {
    if (!target || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("architecture/design-call", {
        revision: caller.revision,
        from: caller.id,
        to: target.id,
        action: remove ? "remove" : "add",
      });
      dialog.current?.close();
      saved(`${remove ? "Removed" : "Saved"} call to ${target.name}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="design-call"
      aria-label={title}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      onClose={close}
    >
      <h2>{title}</h2>
      <p>
        <strong>{caller.title}</strong> ({caller.id.slice(5)}) calls
      </p>
      {target ? (
        <p>
          <strong>{target.name}</strong>{" "}
          {remove?.unresolved
            ? "(missing or ambiguous)"
            : `(${target.id.slice(5)})`}{" "}
          {!remove && (
            <button
              className="text-link"
              disabled={busy}
              onClick={() => {
                setTarget(undefined);
                setError("");
              }}
            >
              Change destination
            </button>
          )}
        </p>
      ) : (
        <RecordPicker
          label="Function or method"
          placeholder="Search functions and methods"
          autoFocus
          scope="functions"
          exclude={[caller.id]}
          revision={caller.revision}
          onPick={setTarget}
        />
      )}
      {remove && (
        <p>Remove this call from the plan? No records will be deleted.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="design-actions">
        <Button reason={saving} onClick={() => dialog.current?.close()}>
          Cancel
        </Button>
        {target && (
          <SaveButton
            look="primary"
            autoFocus={!remove}
            reason={saving}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : remove ? "Remove call" : "Save call"}
          </SaveButton>
        )}
      </div>
    </dialog>
  );
}
