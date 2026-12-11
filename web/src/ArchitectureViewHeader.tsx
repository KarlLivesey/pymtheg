// SPDX-License-Identifier: MIT
import type {
  ArchitectureIndex,
  PlanItem,
} from "../../src/architecture/schema";
import { useEffect, useRef } from "react";
import { api } from "./api";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import type { PlanTarget } from "./ArchitectureViewData";
import { ActionMenu } from "./ActionMenu";

/** The workspace title and the actions that start an edit or an export. */
export function ArchitectureViewHeader({
  index,
  activeRevision,
  draft,
  planning,
  editing,
  naming,
  recordEdited,
  busy,
  planningActionHelp,
  startPlanning,
  editDocument,
  setImporting,
  setNaming,
  setVersionName,
  setError,
  moreButton,
  detailShown = false,
}: {
  index: ArchitectureIndex | null;
  activeRevision: string;
  draft: ReturnType<typeof useArchitectureDraft>;
  planning: boolean;
  editing: boolean;
  naming: boolean;
  /** The shown record has unsaved changes made in place. */
  recordEdited: boolean;
  busy: boolean;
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
  /** The More menu's button: where focus returns when naming ends. */
  moreButton?: React.MutableRefObject<HTMLButtonElement | null>;
  /** A record's detail is shown: its action is the view's main one. */
  detailShown?: boolean;
}) {
  // Wide layouts keep this header at the top as the records scroll (see
  // .architecture-heading): what scrolls beneath it, the selected record's
  // detail and a focused row, stops below it, at its height.
  const header = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const element = header.current;
    const scroller = element?.closest<HTMLElement>(".main-workspace");
    if (!element || !scroller) return;
    const observer = new ResizeObserver(() =>
      scroller.style.setProperty(
        "--architecture-heading-height",
        `${element.offsetHeight}px`,
      ),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      scroller.style.removeProperty("--architecture-heading-height");
    };
  }, []);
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
    <header className="architecture-heading" ref={header}>
      <div>
        <h1>Architecture workspace</h1>
      </div>
      <div className="architecture-actions">
        <button
          className={`button ${detailShown ? "secondary" : "primary"}`}
          disabled={
            !draft.ready ||
            !!draft.restored ||
            planning ||
            editing ||
            naming ||
            recordEdited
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
          disabled={
            planning ||
            editing ||
            naming ||
            recordEdited ||
            busy ||
            !!draft.restored
          }
          onClick={() => setImporting((v) => !v)}
        >
          Import documents
        </button>
        <button
          className="button secondary"
          disabled={
            !draft.ready ||
            !!draft.restored ||
            planning ||
            editing ||
            naming ||
            recordEdited
          }
          onClick={() => {
            let number = 1,
              candidate = "notes/decision.md";
            while (index?.documents.some((d) => d.path === candidate))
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
        {index && (
          // Less used: naming a version and the exports, in one menu.
          <ActionMenu
            label="More"
            className="button secondary"
            buttonRef={moreButton}
            items={[
              {
                label: "Name current version",
                disabled:
                  busy ||
                  planning ||
                  editing ||
                  !!draft.restored ||
                  index.id !== activeRevision,
                onSelect: () => {
                  setNaming(true);
                  setVersionName("");
                },
              },
              {
                label: "Export documents and records",
                title:
                  "This revision's documents and planning records; plan versions and code links are in Export all history.",
                onSelect: () => void exportBundle(),
              },
              {
                label: "Export all history",
                onSelect: () => void exportHistory(),
              },
            ]}
          />
        )}
      </div>
    </header>
  );
}
