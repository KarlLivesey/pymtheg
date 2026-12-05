// SPDX-License-Identifier: MIT
import type {
  ArchitectureIndex,
  PlanItem,
} from "../../src/architecture/schema";
import { api } from "./api";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import type { PlanTarget } from "./ArchitectureViewData";

/** The workspace title and the actions that start an edit or an export. */
export function ArchitectureViewHeader({
  index,
  activeRevision,
  draft,
  planning,
  editing,
  naming,
  busy,
  implementationOpen,
  setImplementationOpen,
  planningActionHelp,
  startPlanning,
  editDocument,
  setImporting,
  setNaming,
  setVersionName,
  setError,
}: {
  index: ArchitectureIndex | null;
  activeRevision: string;
  draft: ReturnType<typeof useArchitectureDraft>;
  planning: boolean;
  editing: boolean;
  naming: boolean;
  busy: boolean;
  implementationOpen: boolean;
  setImplementationOpen: React.Dispatch<React.SetStateAction<boolean>>;
  planningActionHelp: string;
  startPlanning: (
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
  ) => void;
  editDocument: (
    path: string,
    text: string,
    label: string,
    createOnly: boolean,
  ) => void;
  setImporting: React.Dispatch<React.SetStateAction<boolean>>;
  setNaming: (naming: boolean) => void;
  setVersionName: (name: string) => void;
  setError: (message: string) => void;
}) {
  async function exportHistory() {
    try {
      const archive = await api("architecture/history"),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(archive, null, 2)], {
            type: "application/json",
          }),
        ),
        link = document.createElement("a");
      link.href = url;
      link.download = "pymtheg-architecture-history.json";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setError(String(error));
    }
  }
  async function exportBundle() {
    if (!index) return;
    try {
      const bundle = await api("architecture/export?revision=" + index.id),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(bundle, null, 2)], {
            type: "application/json",
          }),
        ),
        link = document.createElement("a");
      link.href = url;
      link.download = "architecture-" + index.id.slice(0, 8) + ".json";
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      setError(String(e));
    }
  }
  return (
    <header className="architecture-heading">
      <div>
        <span className="eyebrow">THE WHOLE DESIGN</span>
        <h1>Architecture workspace</h1>
        <p>
          Keep contracts, decisions, source documents and review history
          together. Importing information does not prove it correct.
        </p>
      </div>
      <div className="architecture-actions">
        <button
          className="button secondary"
          aria-pressed={implementationOpen}
          disabled={planning || editing || naming}
          onClick={() => setImplementationOpen((v) => !v)}
        >
          {implementationOpen ? "Back to architecture" : "Plan & code graphs"}
        </button>
        <button
          className="button primary"
          disabled={
            !draft.ready || !!draft.restored || planning || editing || naming
          }
          aria-describedby={
            planningActionHelp ? "planning-action-help" : undefined
          }
          title={planningActionHelp || undefined}
          onClick={() => startPlanning(undefined, undefined)}
        >
          Add planning record
        </button>
        <button
          className="button secondary"
          disabled={planning || editing || naming || busy || !!draft.restored}
          onClick={() => setImporting((v) => !v)}
        >
          Import documents
        </button>
        {index && (
          <>
            <button
              className="button secondary"
              disabled={
                !draft.ready ||
                !!draft.restored ||
                planning ||
                editing ||
                naming
              }
              onClick={() => {
                let number = 1,
                  candidate = "notes/decision.md";
                while (index.documents.some((d) => d.path === candidate))
                  candidate = `notes/decision-${++number}.md`;
                editDocument(
                  candidate,
                  "# New decision\n\nStatus: proposed\n\nReason and consequences:\n",
                  "Record architecture decision",
                  true,
                );
              }}
            >
              Add document
            </button>
            <button
              className="button secondary"
              disabled={
                busy ||
                planning ||
                editing ||
                !!draft.restored ||
                index.id !== activeRevision
              }
              onClick={() => {
                setNaming(true);
                setVersionName("");
              }}
            >
              Name current version
            </button>
            <button
              className="button secondary"
              onClick={() => void exportBundle()}
            >
              Export this revision
            </button>
            <button
              className="button secondary"
              onClick={() => void exportHistory()}
            >
              Export all history
            </button>
          </>
        )}
      </div>
    </header>
  );
}
