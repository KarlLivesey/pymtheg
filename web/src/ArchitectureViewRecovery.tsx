// SPDX-License-Identifier: MIT
import type { revisionSchema, PlanItem } from "../../src/architecture/schema";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import {
  status,
  type PlanTarget,
  type useArchitectureOverview,
} from "./ArchitectureViewData";

/**
 * Offers a stored, unfinished architecture edit for restoring, as a new
 * document, download or discard. Nothing is applied until the user chooses.
 */
export function ArchitectureViewRecovery({
  draft,
  revisions,
  activeRevision,
  load,
  setError,
  setRecoveryWarning,
  openDocumentEditor,
  openPlanEditor,
}: {
  draft: ReturnType<typeof useArchitectureDraft>;
  revisions: import("zod").infer<typeof revisionSchema>[];
  activeRevision: string;
  load: ReturnType<typeof useArchitectureOverview>["load"];
  setError: (message: string) => void;
  setRecoveryWarning: (warning: string) => void;
  openDocumentEditor: (
    path: string,
    text: string,
    label: string,
    base: string,
    createOnly: boolean,
  ) => void;
  openPlanEditor: (
    base: string,
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
  ) => void;
}) {
  if (!draft.restored) return null;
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
        {draft.restored.kind === "document"
          ? `Unsaved document ${draft.restored.document.path}`
          : `Unsaved ${status(draft.restored.item.kind)} “${draft.restored.item.title.trim() || "Untitled " + status(draft.restored.item.kind)}”`}
        , started from{" "}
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
                openDocumentEditor(
                  path,
                  saved.document.text,
                  saved.label || "Recovered document",
                  current.index.id,
                  true,
                );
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
        onClick={() => {
          const saved = draft.restored!;
          if (saved.kind === "plan")
            openPlanEditor(saved.baseRevision, saved.item, saved.target);
          else
            openDocumentEditor(
              saved.document.path,
              saved.document.text,
              saved.label,
              saved.baseRevision,
              saved.createOnly ?? false,
            );
          draft.dismiss();
        }}
      >
        Restore architecture draft
      </button>
      <button
        className="button secondary"
        onClick={() => void draft.clear().catch((e) => setError(String(e)))}
      >
        Discard recovered draft
      </button>
    </section>
  );
}
