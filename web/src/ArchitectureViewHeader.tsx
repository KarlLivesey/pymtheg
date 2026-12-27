// SPDX-License-Identifier: MIT
import type {
  ArchitectureIndex,
  PlanItem,
} from "../../src/architecture/schema";
import { useState } from "react";
import { HistorySpaceDialog } from "./HistorySpaceDialog";
import { ArchitectureExportDialog } from "./ArchitectureExportDialog";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import type { PlanTarget } from "./ArchitectureViewData";
import { Menu, type MenuAction } from "./ui/Menu";
import { Slot } from "./Slots";
import { usePhone } from "./useCompactArchitecture";
import { menuReason, SaveButton, useSavingWaits } from "./SaveButton";

/** The workspace title and the actions that start an edit or an export. */
export function ArchitectureViewHeader({
  index,
  empty,
  activeRevision,
  draft,
  planning,
  editing,
  naming,
  busy,
  planningActionHelp,
  startPlanning,
  editDocument,
  setImporting,
  setNaming,
  setVersionName,
  moreButton,
  view,
  setView,
  onAsk,
  isQuestionOpen,
}: {
  index: ArchitectureIndex | null;
  /** Nothing is stored yet: both ways to begin are offered. */
  empty: boolean;
  activeRevision: string;
  draft: ReturnType<typeof useArchitectureDraft>;
  planning: boolean;
  editing: boolean;
  naming: boolean;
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
  /** The More menu's button: where focus returns when naming ends. */
  moreButton?: React.MutableRefObject<HTMLButtonElement | null>;
  view: string;
  setView: (view: string) => void;
  onAsk: () => void;
  /** One has the page on a phone: there "Ask" is in the menu. */
  isQuestionOpen: boolean;
}) {
  const [review, setReview] = useState<"space" | { revision?: string }>();
  const phone = usePhone();
  const waits = useSavingWaits();
  const locked = planning || editing || naming || !!draft.restored;
  const documentActions: MenuAction[] = [
    {
      label: "Import documents",
      disabled: locked || busy,
      onSelect: () => setImporting((v) => !v),
    },
    {
      label: "Add document",
      disabled: locked || !draft.ready,
      onSelect: () => {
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
      },
    },
  ];

  return (
    <>
      <Slot name="actions">
        {!phone &&
          (view === "documents" || (empty && view !== "questions")) &&
          documentActions.map(({ label, disabled, onSelect }) => (
            <SaveButton key={label} bar disabled={disabled} onClick={onSelect}>
              {label}
            </SaveButton>
          ))}
        {view === "questions" && !(phone && isQuestionOpen) && (
          <SaveButton bar look="primary" onClick={onAsk}>
            Ask
          </SaveButton>
        )}
        {view !== "documents" && view !== "questions" && (
          <SaveButton
            bar
            look="primary"
            disabled={!!planningActionHelp}
            aria-describedby={
              planningActionHelp ? "planning-action-help" : undefined
            }
            title={planningActionHelp || undefined}
            onClick={() => startPlanning(undefined, undefined)}
          >
            New record
          </SaveButton>
        )}
        {/* There and open to a press from the start: nothing moves, and no
            press is lost, when the plan comes. Its entries wait for it. */}
        <Menu
          label="More"
          className="button secondary in-bar"
          buttonRef={moreButton}
          items={[
            ...(phone && view === "documents"
              ? documentActions.map((action) => ({
                  ...action,
                  reason: waits && menuReason,
                }))
              : []),
            {
              label: "History",
              disabled: !index,
              onSelect: () => setView("changes"),
            },
            {
              label: "Name current version",
              reason: waits && menuReason,
              disabled:
                busy ||
                planning ||
                editing ||
                !!draft.restored ||
                index?.id !== activeRevision,
              onSelect: () => {
                setNaming(true);
                setVersionName("");
              },
            },
            {
              label: "History space",
              disabled: !index,
              onSelect: () => setReview("space"),
            },
            {
              label: "Export documents and records",
              disabled: !index,
              onSelect: () =>
                setReview({ ...(index ? { revision: index.id } : {}) }),
            },
            {
              label: "Export all history",
              disabled: !index,
              onSelect: () => setReview({}),
            },
          ]}
        />
      </Slot>
      {review === "space" ? (
        <HistorySpaceDialog
          activeRevision={activeRevision}
          close={() => setReview(undefined)}
        />
      ) : review ? (
        <ArchitectureExportDialog
          initialRevision={review.revision}
          close={() => setReview(undefined)}
        />
      ) : null}
    </>
  );
}
