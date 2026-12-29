// SPDX-License-Identifier: MIT
// One document being written, in the place where it is read. Saving makes a
// new revision; one that somebody else changed meanwhile is reviewed first.
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { ArchitectureConflictReview } from "../ArchitectureConflictReview";
import { HistorySpaceDialog } from "../HistorySpaceDialog";
import { useSavingWaits } from "../SaveButton";
import { Button } from "../ui/Button";
import "./document-editor.css";

export interface WrittenDocument {
  path: string;
  text: string;
  /** The revision it was begun from. */
  base: string;
  /** It is a new one: its path is still to be chosen. */
  isNew: boolean;
  /** What it was when it was opened; none for a draft that came back. */
  before?: { path: string; text: string };
}
export const isChanged = ({ path, text, before }: WrittenDocument) =>
  !before || before.path !== path || before.text !== text;

/** What the revision that it makes is called. */
export const revisionName = ({ isNew }: WrittenDocument, title: string) =>
  `${isNew ? "Add" : "Change"} “${title.slice(0, 140)}”`;

export function DocumentEditor({
  written,
  title,
  onChange,
  isConflict,
  onConflict,
  draftStatus,
  busy,
  setBusy,
  setError,
  activeRevision,
  onSaved,
  onCancel,
}: {
  written: WrittenDocument;
  /** What it is called in the list; its revision is named by it. */
  title: string;
  onChange: (change: Partial<WrittenDocument>) => void;
  /** Somebody else changed it: both are reviewed before it can be saved. */
  isConflict: boolean;
  onConflict: (isConflict: boolean) => void;
  draftStatus: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  activeRevision: string;
  onSaved: (written: WrittenDocument) => Promise<void>;
  /** Closes it. What was changed is kept as a draft. */
  onCancel: () => void;
}) {
  const { path, text, base, isNew } = written;
  const [limitError, setLimitError] = useState("");
  const [isReviewing, setReviewing] = useState(false);
  const review = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLElement | null>(null);
  const isCancelled = useRef(false);
  useEffect(() => {
    first.current?.focus();
    return () => {
      // Back to what it was opened from, unless someone has gone on.
      if (!isCancelled.current || document.activeElement !== document.body)
        return;
      const at = (part: string) => document.querySelector<HTMLElement>(part);
      (at(".document-top button") ?? at("[data-filter]"))?.focus();
    };
  }, []);
  useEffect(() => {
    // Disabling Save drops focus. Leave it alone if the user moved on.
    if (limitError && document.activeElement === document.body)
      review.current?.focus();
  }, [limitError]);
  const waits = useSavingWaits();
  const reason =
    waits ??
    (isConflict
      ? "Choose first which version to go on with"
      : isChanged(written) || isNew
        ? undefined
        : "Nothing is changed yet");

  async function save() {
    if (busy || reason) return;
    setBusy(true);
    setError("");
    setLimitError("");
    try {
      await api("architecture/document", {
        revision: base,
        label: revisionName(written, title),
        path,
        text,
        createOnly: isNew,
        answer: "saved",
      });
      await onSaved(written);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      if (e instanceof ApiError && e.status === 507) {
        setLimitError(e.message);
        return;
      }
      setError(String(e));
      if (e instanceof ApiError && e.status === 409) onConflict(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="document-editor"
      data-conflict={isConflict ? "" : undefined}
      aria-label={isNew ? "New document" : `Edit ${path}`}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (
          !(event.ctrlKey || event.metaKey) ||
          event.altKey ||
          event.shiftKey ||
          event.key.toLowerCase() !== "s"
        )
          return;
        // Studio's own key, or the browser saves the page.
        event.preventDefault();
        void save();
      }}
    >
      {isNew ? (
        <label className="document-editor-path">
          Document path
          <input
            ref={(input) => {
              first.current ??= input;
            }}
            className="text-input"
            value={path}
            onChange={(event) => onChange({ path: event.target.value })}
          />
        </label>
      ) : (
        <div className="document-top">
          <code title={path}>{path}</code>
        </div>
      )}
      <textarea
        ref={(area) => {
          first.current ??= area;
        }}
        aria-label="Document text"
        spellCheck
        value={text}
        onChange={(event) => onChange({ text: event.target.value })}
      />
      {isConflict && (
        <ArchitectureConflictReview
          path={path}
          baseRevision={base}
          local={text}
          onChoose={(revision, current, useCurrent) => {
            onChange({
              base: revision,
              isNew: current === null,
              ...(useCurrent && typeof current === "string"
                ? { text: current }
                : {}),
            });
            onConflict(false);
            setError("");
          }}
        />
      )}
      {limitError && (
        <p className="message error-message" role="alert">
          {limitError}
          <Button bar ref={review} onClick={() => setReviewing(true)}>
            Review history space
          </Button>
        </p>
      )}
      {isReviewing && (
        <HistorySpaceDialog
          activeRevision={activeRevision}
          close={() => setReviewing(false)}
        />
      )}
      <div className="document-editor-end">
        <Button type="submit" look="primary" disabled={busy} reason={reason}>
          Save
        </Button>
        <Button
          onClick={() => {
            isCancelled.current = true;
            onCancel();
          }}
        >
          Cancel
        </Button>
        <span role="status">{isChanged(written) && draftStatus}</span>
      </div>
    </form>
  );
}
