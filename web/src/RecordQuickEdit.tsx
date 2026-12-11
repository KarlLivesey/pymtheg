// SPDX-License-Identifier: MIT
import { useState } from "react";
import { planItemSchema, type PlanItem } from "../../src/architecture/schema";
import { api } from "./api";
import type { PlanTarget } from "./ArchitectureViewData";

/** A record's unsaved title and note, kept while another record is shown,
 * with the revision and record the edit began from. */
export interface UnsavedRecord {
  revision: string;
  record: PlanItem;
  title: string;
  note: string;
}
/** The tab's unsaved edits by record ID. */
export type UnsavedRecords = Map<string, UnsavedRecord>;

const fieldNames: Record<string, string> = {
  title: "Short title",
  detail: "What and why",
};

/**
 * A planning record's title and note, edited where the record is shown, so
 * saving is the next action after typing. Every other field is in the full
 * form ("All fields"), which opens with what was typed here.
 *
 * Like the full form, an edit keeps the revision and record it began from: a
 * save is refused when the record changed since. An unsaved edit is kept in
 * `unsaved` while another record is shown, and back when this one is.
 */
export function RecordQuickEdit({
  record,
  target,
  revision,
  blocked,
  unsaved,
  openForm,
  onSaved,
}: {
  record: PlanItem;
  target: PlanTarget;
  /** The revision the record was read at. */
  revision: string;
  /** Another edit or draft recovery prevents planning. */
  blocked: boolean;
  unsaved: UnsavedRecords;
  openForm: (revision: string, item: PlanItem) => void;
  onSaved: (id: string) => Promise<void>;
}) {
  const id = target.originalId;
  // The record as last read or saved here, and the one this edit began
  // from: older only for an edit kept while the record changed elsewhere.
  const [shown, setShown] = useState({ revision, record });
  const [kept] = useState(() => unsaved.get(id));
  const [base, setBase] = useState(() => kept ?? shown);
  const [title, setTitle] = useState(kept?.title ?? record.title);
  const [note, setNote] = useState(kept?.note ?? record.detail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = title !== base.record.title || note !== base.record.detail;
  // Changed elsewhere since this edit began: a save is refused.
  const stale =
    changed && JSON.stringify(base.record) !== JSON.stringify(shown.record);
  const edited = { ...base.record, title, detail: note };
  function edit(nextTitle: string, nextNote: string) {
    setError("");
    setTitle(nextTitle);
    setNote(nextNote);
    if (nextTitle === base.record.title && nextNote === base.record.detail)
      unsaved.delete(id);
    else
      unsaved.set(id, {
        revision: base.revision,
        record: base.record,
        title: nextTitle,
        note: nextNote,
      });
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
    api("architecture/plan", {
      revision: base.revision,
      target,
      item: parsed.data,
      label: "Update: " + title.slice(0, 140),
      answer: "saved",
    })
      .then((raw) => {
        const saved = raw as { id: string; record: string };
        // This edit is saved: what it began from is now its own write.
        unsaved.delete(id);
        const now = { revision: saved.id, record: parsed.data };
        setShown(now);
        setBase(now);
        return onSaved(saved.record);
      })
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
      {stale && (
        <p className="message error-message">
          This record changed since your edit began. Open All fields to compare,
          or discard your changes.
        </p>
      )}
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
          onClick={() => openForm(base.revision, edited)}
        >
          All fields
        </button>
        {changed && (
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => {
              unsaved.delete(id);
              setBase(shown);
              setTitle(shown.record.title);
              setNote(shown.record.detail);
              setError("");
            }}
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
