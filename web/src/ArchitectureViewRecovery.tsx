// SPDX-License-Identifier: MIT
import { draftPlace, keepDraftPlace, type NewPlace } from "./plan/draft-place";
import type { revisionSchema, PlanItem } from "../../src/architecture/schema";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import type { WrittenDocument } from "./documents/DocumentEditor";
import type { ArchitectureDraft } from "../../src/architecture/draft";
import {
  status,
  type PlanTarget,
  type useArchitectureOverview,
} from "./ArchitectureViewData";

/** What an unfinished edit is, in a few words. */
const draftSummary = (d: ArchitectureDraft) =>
  d.kind === "document"
    ? `Unsaved document ${d.document.path}`
    : `Unsaved ${status(d.item.kind)} “${d.item.title.trim() || "Untitled " + status(d.item.kind)}”`;

/**
 * Offers a stored, unfinished architecture edit for restoring, as a new
 * document, download or discard. Nothing is applied until the user chooses.
 * A draft another tab left is only mentioned, with a way to take it over:
 * it never blocks this tab.
 */
export function ArchitectureViewRecovery({
  draft,
  isSaving,
  revisions,
  activeRevision,
  load,
  setError,
  setRecoveryWarning,
  write,
  openPlanEditor,
}: {
  draft: ReturnType<typeof useArchitectureDraft>;
  /** It may be this very draft: what becomes of it is known by the answer. */
  isSaving: boolean;
  revisions: import("zod").infer<typeof revisionSchema>[];
  activeRevision: string;
  load: ReturnType<typeof useArchitectureOverview>["load"];
  setError: (message: string) => void;
  setRecoveryWarning: (warning: string) => void;
  /** Opens the editor on a document's text. */
  write: (document: WrittenDocument) => void;
  openPlanEditor: (
    base: string,
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    recovered: boolean,
    place: NewPlace | undefined,
  ) => void;
}) {
  const waits = isSaving && { disabled: true, title: "Saving…" };
  if (!draft.restored) {
    if (!draft.elsewhere) return null;
    return (
      <section
        aria-label="Draft in another tab"
        className="message notice-message"
      >
        <p>
          {draftSummary(draft.elsewhere.draft)} is kept for another tab, open or
          since closed. This tab can work on without it.
        </p>
        <button
          className="button secondary"
          {...waits}
          onClick={() => {
            // What this tab kept was chosen for another record.
            keepDraftPlace();
            void draft.takeOver().catch((e) => setError(String(e)));
          }}
        >
          Take over that draft
        </button>{" "}
        <button className="button secondary" onClick={draft.leaveElsewhere}>
          Leave it there
        </button>
      </section>
    );
  }
  return (
    <section className="architecture-import">
      <h2>Recover an unfinished architecture edit</h2>
      <p>
        Your stored draft is available. It has not been applied to the
        architecture.
      </p>
      <p>
        {/* What the draft is first, then the revision it started from with
            that revision's own origin (where it was saved). */}
        {draftSummary(draft.restored)}, started from{" "}
        {(() => {
          const base = revisions.find(
            (r) => r.id === draft.restored?.baseRevision,
          );
          return base
            ? `the revision “${base.label}”${base.source ? ` (${base.source})` : ""}`
            : "an earlier revision";
        })()}
        .
      </p>
      {draft.restored.baseRevision !== activeRevision && (
        <p>
          The current architecture is a different revision. Restoring does not
          apply this draft or overwrite current work.
        </p>
      )}
      <button className="button secondary" onClick={draft.download}>
        Download recovered draft
      </button>
      {draft.restored.kind === "document" && (
        <button
          className="button secondary"
          {...waits}
          onClick={() => {
            const saved = draft.restored;
            if (!saved || saved.kind !== "document" || !activeRevision) return;
            void load(activeRevision)
              .then((current) => {
                if (!current.index)
                  throw Error(
                    "Open a current architecture before restoring a document.",
                  );
                const existing = new Set(
                  current.index.documents.map((d) => d.path),
                );
                const suffix = saved.document.path.lastIndexOf(".");
                const base =
                    suffix < 0
                      ? saved.document.path
                      : saved.document.path.slice(0, suffix),
                  ext = suffix < 0 ? ".md" : saved.document.path.slice(suffix);
                let path = base + "-recovered" + ext,
                  n = 2;
                while (existing.has(path))
                  path = base + "-recovered-" + n++ + ext;
                write({
                  path,
                  text: saved.document.text,
                  from: { revision: current.index.id },
                  isNew: true,
                });
                draft.dismiss();
                setRecoveryWarning(
                  "Recovered text is a new document. Review its path and save explicitly; existing architecture documents have not changed.",
                );
              })
              .catch((e) => setError(String(e)));
          }}
        >
          Restore as new document
        </button>
      )}
      <button
        className="button primary"
        {...waits}
        onClick={() => {
          const saved = draft.restored!;
          if (saved.kind === "plan")
            openPlanEditor(
              saved.baseRevision,
              saved.item,
              saved.target,
              true,
              saved.target ? undefined : draftPlace(),
            );
          else
            write({
              ...saved.document,
              from: { revision: saved.baseRevision },
              isNew: saved.createOnly ?? false,
            });
          draft.dismiss();
        }}
      >
        Restore architecture draft
      </button>
      <button
        className="button secondary"
        {...waits}
        onClick={() => {
          keepDraftPlace();
          void draft.clear().catch((e) => setError(String(e)));
        }}
      >
        Discard recovered draft
      </button>
    </section>
  );
}
