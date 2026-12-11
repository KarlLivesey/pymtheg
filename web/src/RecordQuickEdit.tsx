// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { planItemSchema, type PlanItem } from "../../src/architecture/schema";
import { api } from "./api";
import type { PlanTarget } from "./ArchitectureViewData";

const fieldNames: Record<string, string> = {
  title: "Short title",
  detail: "What and why",
};

/**
 * A planning record's title and note, edited where the record is shown, so
 * saving is the next action after typing. Every other field is in the full
 * form ("All fields"), which opens with what was typed here.
 *
 * Shown for one record (keyed by its document, ID and place) read at the
 * current revision. Like the full form, a save sends the record's place and
 * the revision it was read at, so a record changed since is refused. An
 * unsaved edit is reported (`onDirty`) so that leaving the record asks first;
 * it lives only while the record is shown.
 */
export function RecordQuickEdit({
  record,
  target,
  revision,
  blocked,
  onDirty,
  openForm,
  beginSave,
}: {
  record: PlanItem;
  target: PlanTarget;
  /** The revision the record was read at. */
  revision: string;
  /** Another edit or draft recovery prevents planning. */
  blocked: boolean;
  onDirty: (dirty: boolean) => void;
  openForm: (revision: string, item: PlanItem) => void;
  /** A save begins; its completion is returned, called once it is saved. */
  beginSave: () => () => void;
}) {
  // The record this edit began from, and the record as last read: a newer
  // read replaces the first while nothing is changed (`seen`).
  const [base, setBase] = useState({ revision, record });
  const [seen, setSeen] = useState({ revision, record });
  const [title, setTitle] = useState(record.title);
  const [note, setNote] = useState(record.detail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = title !== base.record.title || note !== base.record.detail;
  if (
    seen.revision !== revision ||
    JSON.stringify(seen.record) !== JSON.stringify(record)
  ) {
    setSeen({ revision, record });
    if (!changed && !busy) {
      setBase({ revision, record });
      setTitle(record.title);
      setNote(record.detail);
    }
  }
  useEffect(() => onDirty(changed), [changed, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const edited = { ...base.record, title, detail: note };
  function edit(nextTitle: string, nextNote: string) {
    setError("");
    setTitle(nextTitle);
    setNote(nextNote);
  }
  function save() {
    const parsed = planItemSchema.safeParse(edited);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const field = fieldNames[String(issue.path[0])];
      setError(field ? `${field}: ${issue.message}` : issue.message);
      return;
    }
    setBusy(true);
    setError("");
    const saved = beginSave();
    api("architecture/plan", {
      revision: base.revision,
      target,
      item: parsed.data,
      label: "Update: " + title.slice(0, 140),
      answer: "saved",
    })
      .then((raw) => {
        // Saved: what a further edit begins from is this save.
        setBase({ revision: (raw as { id: string }).id, record: parsed.data });
        saved();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }
  function reset() {
    setTitle(base.record.title);
    setNote(base.record.detail);
    setError("");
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
          onChange={(e) => edit(e.target.value, note)}
        />
      </label>
      <label>
        What and why
        <textarea
          rows={3}
          value={note}
          onChange={(e) => edit(title, e.target.value)}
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
          onClick={() => {
            // The form holds what was typed here from now on.
            openForm(base.revision, edited);
            reset();
          }}
        >
          All fields
        </button>
        {changed && (
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={reset}
          >
            Discard changes
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="message error-message">
          {error}
        </p>
      )}
    </form>
  );
}
