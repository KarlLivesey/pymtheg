// SPDX-License-Identifier: MIT
// One document being written, in the place where it is read. Saving makes a
// new revision; one that somebody else changed meanwhile is reviewed first.
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api";
import { HistorySpaceDialog } from "../HistorySpaceDialog";
import { useSavingWaits } from "../SaveButton";
import { Button } from "../ui/Button";
import { focusDocuments } from "./focus-documents";
import { withLineEndsOf } from "./line-ends-kept";
import { ChangedByAnother } from "./ChangedByAnother";
import { useTheirs, type Theirs } from "./useTheirs";
import { forgetDone, tellDone } from "../ui/undo";
import "./document-editor.css";

export interface WrittenDocument {
  path: string;
  text: string;
  /** It is not saved yet, and never goes over one that is. */
  isNew: boolean;
  /** Which edit this is: each that is begun has its own, and what comes back
   * for one touches no other. */
  edit: number;
  /** Somebody else changed it: both are compared before it can be saved. */
  isConflict?: boolean;
  /** What it is a change of: a revision, and what stood there. Only the
   * revision is known of a draft that came back. */
  from: { revision: string; path?: string; text?: string };
}
export const isChanged = ({ path, text, from }: WrittenDocument) =>
  from.path !== path || from.text !== text;

/** What the revision that it makes is called. */
export const revisionName = ({ isNew }: WrittenDocument, title: string) =>
  `${isNew ? "Add" : "Change"} “${title.slice(0, 140)}”`;

export function DocumentEditor({
  written,
  title,
  changes,
  onChange,
  draftStatus,
  busy,
  setBusy,
  setError,
  activeRevision,
  onSaved,
  onRefused,
  onCancel,
}: {
  written: WrittenDocument;
  /** What it is called in the list; its revision is named by it. */
  title: string;
  /** Counts the changes of the plan that are not shown yet; 0 is none. */
  changes: number;
  onChange: (change: Partial<WrittenDocument>) => void;
  draftStatus: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  activeRevision: string;
  /** It is saved as `revision`. More can have been written since. */
  onSaved: (written: WrittenDocument, revision: string) => Promise<void>;
  /** It is not saved, for whatever reason. `isSaidHere`: the editor says it
   * to whoever is still at it. */
  onRefused: (reason: unknown, isSaidHere: boolean) => void;
  /** Closes it. What was changed is kept as a draft. */
  onCancel: () => void;
}) {
  const { path, text, from, isNew, isConflict } = written;
  /** Whose line ends its lines keep: the text that is written on, whatever it
   * is compared with. */
  const endsOf = useRef(text);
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
      focusDocuments();
    };
  }, []);
  useEffect(() => {
    // Disabling Save drops focus. Leave it alone if the user moved on.
    if (limitError && document.activeElement === document.body)
      review.current?.focus();
  }, [limitError]);
  const area = useRef<HTMLTextAreaElement>(null);
  const [tries, setTries] = useState(0);
  const { theirs, error } = useTheirs(
    written,
    changes + tries + (isConflict ? 1 : 0),
    // What they changed was put back: there is nothing to choose.
    () => {
      if (!isConflict) return;
      if (document.activeElement?.closest(".changed-by-another"))
        area.current?.focus();
      onChange({ isConflict: false });
    },
  );
  /** The way back from what was taken goes with the first key: it would take
   * that along. */
  const taken = useRef<number>(undefined);
  const forgetTaken = () => {
    if (taken.current !== undefined) forgetDone(taken.current);
    taken.current = undefined;
  };
  useEffect(() => forgetTaken, []);
  /** From here on it is a change of what they made of it. Where they removed
   * it, it is new again. */
  const goOnFrom = ({ revision, text }: Theirs) => {
    onChange({
      from: { revision, ...(text !== undefined && { path, text }) },
      isNew: text === undefined,
      isConflict: false,
    });
    area.current?.focus();
  };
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
      const saved = await api("architecture/document", {
        revision: from.revision,
        label: revisionName(written, title),
        path,
        text,
        createOnly: isNew,
        answer: "saved",
      });
      await onSaved(written, (saved as { id: string }).id);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      const isFull = e instanceof ApiError && e.status === 507;
      // Said at the text, with what was changed. A new one only needs another
      // path: there is nothing to compare.
      const isTheirs =
        !isNew && e instanceof ApiError && e.conflictKind === "document";
      if (isFull) setLimitError(e.message);
      if (isTheirs) {
        setTries(tries + 1);
        onChange({ isConflict: true });
      }
      onRefused(e, isFull || isTheirs);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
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
              // What was sent stays the same document.
              readOnly={busy}
              onChange={(event) => {
                setError("");
                onChange({ path: event.target.value });
              }}
            />
          </label>
        ) : (
          <div className="document-top">
            <code title={path}>{path}</code>
          </div>
        )}
        <ChangedByAnother
          theirs={theirs}
          error={error}
          isAsked={!!isConflict}
          onAgain={() => setTries(tries + 1)}
          onMine={goOnFrom}
          onTheirs={(theirText, theirs) => {
            goOnFrom(theirs);
            onChange({ text: theirText });
            const mine = endsOf.current;
            endsOf.current = theirText;
            taken.current = tellDone({
              text: "Took what somebody else wrote",
              here: () => !!area.current?.isConnected,
              undo: () => {
                onChange({ text });
                endsOf.current = mine;
                // Also where something done before it stands there next.
                area.current?.focus();
                return Promise.resolve();
              },
              focus: () => area.current?.focus(),
            });
          }}
        />
        <textarea
          ref={(element) => {
            area.current = element;
            first.current ??= element;
          }}
          aria-label="Document text"
          spellCheck
          value={text}
          onChange={(event) => {
            forgetTaken();
            onChange({
              text: withLineEndsOf(endsOf.current, event.target.value),
            });
          }}
        />
        {limitError && (
          <p className="message error-message" role="alert">
            {limitError}
            <Button bar ref={review} onClick={() => setReviewing(true)}>
              Review history space
            </Button>
          </p>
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
      {/* Not in the form: it would be sent from there. */}
      {isReviewing && (
        <HistorySpaceDialog
          activeRevision={activeRevision}
          close={() => setReviewing(false)}
        />
      )}
    </>
  );
}
