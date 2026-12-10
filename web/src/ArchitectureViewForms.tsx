// SPDX-License-Identifier: MIT
import { api } from "./api";
import { ArchitectureConflictReview } from "./ArchitectureConflictReview";

/** Saves the current architecture as a named version. */
export function ArchitectureViewNaming({
  revision,
  versionName,
  setVersionName,
  busy,
  setBusy,
  setError,
  setNotice,
  load,
  setNaming,
}: {
  revision: string;
  versionName: string;
  setVersionName: (name: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
  load: () => Promise<unknown>;
  setNaming: (naming: boolean) => void;
}) {
  return (
    <form
      className="architecture-import"
      aria-label="Name current version"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        void api("architecture/checkpoint", {
          revision,
          label: versionName,
        })
          .then(async () => {
            await load();
            setNaming(false);
            setNotice(
              `Saved named version “${versionName}”. Its design documents are unchanged.`,
            );
          })
          .catch((error) => setError(String(error)))
          .finally(() => setBusy(false));
      }}
    >
      <h2>Save a named version</h2>
      <p>
        Keep a checkpoint of the currently saved architecture. Existing versions
        stay available and unchanged document content is stored only once.
      </p>
      <label>
        Version name
        <input
          className="text-input"
          autoFocus
          maxLength={160}
          value={versionName}
          onChange={(event) => setVersionName(event.target.value)}
          placeholder="For example: Ready for API review"
        />
      </label>
      <button
        className="button primary"
        disabled={busy || !versionName.trim()}
        type="submit"
      >
        Save named version
      </button>
      <button
        className="button secondary"
        type="button"
        disabled={busy}
        onClick={() => setNaming(false)}
      >
        Cancel naming
      </button>
    </form>
  );
}

/**
 * Edits one stored architecture document; saving creates a new revision and
 * a conflicting save offers both versions for review.
 */
export function ArchitectureViewDocumentEditor({
  path,
  setPath,
  label,
  setLabel,
  text,
  setText,
  createOnly,
  setCreateOnly,
  draftBase,
  setDraftBase,
  documentConflict,
  setDocumentConflict,
  busy,
  setError,
  saveDocument,
  onCancel,
}: {
  path: string;
  setPath: (path: string) => void;
  label: string;
  setLabel: (label: string) => void;
  text: string;
  setText: (text: string) => void;
  createOnly: boolean;
  setCreateOnly: (createOnly: boolean) => void;
  draftBase: string;
  setDraftBase: (revision: string) => void;
  documentConflict: boolean;
  setDocumentConflict: (conflict: boolean) => void;
  busy: boolean;
  setError: (message: string) => void;
  saveDocument: () => Promise<void>;
  /** Closes the editor and keeps the unfinished draft for recovery. */
  onCancel: () => void;
}) {
  return (
    <section className="architecture-import">
      <h2>Record a decision, requirement or plan</h2>
      <p>
        This edits the stored architecture copy and keeps the previous revision.
        It does not modify the original imported project.
      </p>
      <label>
        Document path
        {/* Opened from the header, wherever the page is scrolled: the form
            takes focus, which brings it into view. */}
        <input
          autoFocus
          className="text-input"
          value={path}
          readOnly={!createOnly}
          onChange={(e) => setPath(e.target.value)}
        />
      </label>
      <label>
        Revision name
        <input
          className="text-input"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <label>
        Decision or document text
        <textarea
          aria-label="Decision or document text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={9}
        />
      </label>
      {documentConflict && (
        <ArchitectureConflictReview
          path={path}
          baseRevision={draftBase}
          local={text}
          onChoose={(revision, current, useCurrent) => {
            setDraftBase(revision);
            setCreateOnly(current === null);
            if (useCurrent && typeof current === "string") setText(current);
            setDocumentConflict(false);
            setError("");
          }}
        />
      )}
      <button
        className="button primary"
        disabled={busy}
        onClick={() => void saveDocument()}
      >
        Save new architecture revision
      </button>
      <button className="button secondary" onClick={onCancel}>
        Cancel edit
      </button>
    </section>
  );
}
