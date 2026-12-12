// SPDX-License-Identifier: MIT
import { useRef, useState } from "react";
import type { DesignFocus } from "../../src/studio/design-focus";
import { api } from "./api";
import { RecordPicker, type PickedRecord } from "./RecordPicker";

type Caller = Pick<DesignFocus, "id" | "title" | "revision">;

export function DesignCall({
  record,
  ready,
  refresh,
}: {
  record: Caller;
  ready: boolean;
  refresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // A refresh behind the dialog must not silently change either endpoint.
  const [caller, setCaller] = useState<Caller>();
  const [target, setTarget] = useState<PickedRecord>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  async function save() {
    if (!caller || !target || busy) return;
    setBusy(true);
    setError("");
    try {
      await api("architecture/design-call", {
        revision: caller.revision,
        from: caller.id,
        to: target.id,
      });
      setSaved(target.name);
      dialog.current?.close();
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="button secondary"
        aria-haspopup="dialog"
        aria-disabled={!ready}
        onClick={() => {
          if (!ready) return;
          setSaved("");
          setError("");
          setTarget(undefined);
          setCaller(record);
          dialog.current?.showModal();
        }}
      >
        Add call
      </button>
      {saved && <span role="status">Saved call to {saved}.</span>}
      <dialog
        ref={dialog}
        className="design-call"
        aria-label="Add call"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={(e) => {
          if (!e.currentTarget.open) setCaller(undefined);
        }}
      >
        {caller && (
          <>
            <h2>Add call</h2>
            <p>
              <strong>{caller.title}</strong> ({caller.id.slice(5)}) calls
            </p>
            {target ? (
              <p>
                <strong>{target.name}</strong> ({target.id.slice(5)}){" "}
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
            {error && <p role="alert">{error}</p>}
            <div className="design-actions">
              {target && (
                <button
                  className="button primary"
                  autoFocus
                  disabled={busy}
                  onClick={() => void save()}
                >
                  {busy ? "Saving…" : "Save call"}
                </button>
              )}
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => dialog.current?.close()}
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
