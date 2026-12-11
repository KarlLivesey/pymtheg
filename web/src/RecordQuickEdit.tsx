// SPDX-License-Identifier: MIT
import { useState } from "react";
import { planItemSchema, type PlanItem } from "../../src/architecture/schema";
import { api } from "./api";
import type { PlanTarget } from "./ArchitectureViewData";

/**
 * A planning record's title and note, edited where the record is shown, so
 * saving is the next action after typing. Every other field is in the full
 * form ("All fields"), which opens with what was typed here.
 */
export function RecordQuickEdit({
  record,
  target,
  revision,
  blocked,
  openForm,
  onSaved,
}: {
  record: PlanItem;
  target: PlanTarget;
  /** The revision the record is shown from: a save on an older one is refused. */
  revision: string;
  /** Another edit or draft recovery prevents planning. */
  blocked: boolean;
  openForm: (item: PlanItem) => void;
  onSaved: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(record.title);
  const [note, setNote] = useState(record.detail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = title !== record.title || note !== record.detail;
  const edited = { ...record, title, detail: note };
  function save() {
    setBusy(true);
    setError("");
    api("architecture/plan", {
      revision,
      target,
      item: planItemSchema.parse(edited),
      label: "Update: " + title.slice(0, 140),
      answer: "saved",
    })
      .then((raw) => onSaved((raw as { record: string }).record))
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }
  // One primary action: Save once something changed, else the full form.
  return (
    <form
      className="record-quick-edit"
      inert={busy}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && title.trim() && !blocked) save();
      }}
    >
      <label>
        Short title
        <input
          className="text-input"
          value={title}
          maxLength={240}
          onChange={(e) => {
            setError("");
            setTitle(e.target.value);
          }}
        />
      </label>
      <label>
        What and why
        <textarea
          rows={3}
          value={note}
          onChange={(e) => {
            setError("");
            setNote(e.target.value);
          }}
        />
      </label>
      <div className="record-quick-edit-actions">
        <button
          type="submit"
          className={"button " + (changed ? "primary" : "secondary")}
          disabled={blocked || busy || !changed || !title.trim()}
        >
          {busy ? "Saving record…" : "Save planning record"}
        </button>
        <button
          type="button"
          className={"button " + (changed ? "secondary" : "primary")}
          disabled={blocked || busy}
          onClick={() => openForm(edited)}
        >
          All fields
        </button>
      </div>
      {error && (
        <p role="alert" className="message error-message">
          {error}
        </p>
      )}
    </form>
  );
}
