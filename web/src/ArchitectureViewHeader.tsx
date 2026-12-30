// SPDX-License-Identifier: MIT
import { ownFiles } from "./ArchitectureViewBrowser";
import { designCounts } from "./ArchitectureViewOverview";
import type { ArchitectureIndex } from "../../src/architecture/schema";
import { useState } from "react";
import { HistorySpaceDialog } from "./HistorySpaceDialog";
import { ArchitectureExportDialog } from "./ArchitectureExportDialog";
import type { useArchitectureDraft } from "./useArchitectureDraft";
import { Dots } from "./ui/Dots";
import { Menu, type MenuAction } from "./ui/Menu";
import { Slot } from "./Slots";
import { usePhone } from "./useCompactArchitecture";
import { menuReason, SaveButton, useSavingWaits } from "./SaveButton";

/** The workspace title and the actions that start an edit or an export. */
export function ArchitectureViewHeader({
  index,
  empty,
  noDocuments,
  activeRevision,
  draft,
  planning,
  editing,
  naming,
  busy,
  planningActionHelp,
  saysWhy,
  editDocument,
  importing,
  setImporting,
  onShowPart,
  setNaming,
  setVersionName,
  moreButton,
  view,
  setView,
  onCopyId,
  onAsk,
  isAsked,
  isNew,
  onNew,
}: {
  index: ArchitectureIndex | null;
  /** Begins a new record, in a line. */
  onNew: () => void;
  /** It is being written: that is what one does now. */
  isNew: boolean;
  /** Nothing is stored yet, or it is not known: the page offers the one thing
   * to do, and this menu the rest. What stood in the bar would go from under
   * the pointer. */
  empty: boolean;
  /** The same for the documents alone. */
  noDocuments: boolean;
  activeRevision: string;
  draft: ReturnType<typeof useArchitectureDraft>;
  planning: boolean;
  editing: boolean;
  naming: boolean;
  busy: boolean;
  planningActionHelp: string;
  /** A press on "New record" is answered on the page: why not, and what to
   * do about it. */
  saysWhy: boolean;
  editDocument: (path: string, text: string, isNew: boolean) => void;
  /** The form for it is open. */
  importing: boolean;
  setImporting: React.Dispatch<React.SetStateAction<boolean>>;
  /** Opens a part at the end of the list of documents, by its ID. */
  onShowPart: (id: string) => void;
  setNaming: (naming: boolean) => void;
  setVersionName: (name: string) => void;
  /** The More menu's button: where focus returns when naming ends. */
  moreButton?: React.MutableRefObject<HTMLButtonElement | null>;
  view: string;
  setView: (view: string) => void;
  /** Copies the ID of the version that is shown. */
  onCopyId: () => void;
  onAsk: () => void;
  /** One question is open, in the place of the list on a phone. */
  isAsked: boolean;
}) {
  const [review, setReview] = useState<"space" | { revision?: string }>();
  const phone = usePhone();
  const waits = useSavingWaits();
  const locked = planning || editing || naming || !!draft.restored;
  /** Words that wait keep one from beginning anything else. */
  const keptFirst = draft.restored ? planningActionHelp : undefined;
  /** Nothing is added to an earlier version. */
  const isPast = !!index && index.id !== activeRevision;
  const documentActions: MenuAction[] = [
    {
      label: "Import documents",
      disabled: locked || busy || importing,
      onSelect: () => setImporting(true),
    },
    {
      label: "Add document",
      disabled: locked || busy || !draft.ready,
      onSelect: () => {
        let number = 1,
          candidate = "notes/decision.md";
        while (index?.documents.some((d) => d.path === candidate))
          candidate = `notes/decision-${++number}.md`;
        editDocument(
          candidate,
          "# New decision\n\nStatus: proposed\n\nReason and consequences:\n",
          true,
        );
      },
    },
  ];

  const isOfRecords = !isPast && view !== "documents" && view !== "questions";
  // Where a phone has nothing else in that row, it is in the menu.
  const hasNew = isOfRecords && !empty && (!phone || view === "records");
  // There and open to a press from the start: nothing moves, and no press is
  // lost, when the plan comes. Its entries wait for it.
  const more = (
    <Menu
      label={phone ? <Dots /> : "More"}
      ariaLabel={phone ? "More" : undefined}
      hasArrow={!phone}
      className={phone ? "icon-button" : "button secondary in-bar"}
      buttonRef={moreButton}
      items={[
        ...(isOfRecords && !hasNew
          ? [
              {
                label: "New record",
                disabled: !!planningActionHelp && !saysWhy,
                reason: waits && menuReason,
                onSelect: onNew,
              },
            ]
          : []),
        ...(!isPast && (view === "documents" || (empty && view !== "questions"))
          ? documentActions
              // The bar has room for the one.
              .slice(0, view !== "documents" || phone || noDocuments ? 2 : 1)
              .map((action) => ({
                ...action,
                reason: waits ? menuReason : keptFirst,
              }))
          : []),
        ...(view === "documents" && !noDocuments
          ? [
              {
                label: "Pymtheg\u2019s own files",
                onSelect: () => onShowPart(ownFiles),
              },
              {
                label: "Counts and imported sections",
                onSelect: () => onShowPart(designCounts),
              },
            ]
          : []),
        {
          label: "History",
          disabled: !index,
          onSelect: () => setView("changes"),
        },
        ...(isPast
          ? []
          : [
              {
                label: "Name current version",
                reason: waits && menuReason,
                disabled:
                  busy || planning || editing || !!draft.restored || !index,
                onSelect: () => {
                  setNaming(true);
                  setVersionName("");
                },
              },
            ]),
        {
          label: "Copy the ID of this version",
          disabled: !index,
          onSelect: onCopyId,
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
  );
  return (
    <>
      <Slot name="actions">
        {!phone &&
          !isPast &&
          view === "documents" &&
          !noDocuments &&
          documentActions.slice(1).map(({ label, disabled, onSelect }) => (
            <SaveButton
              key={label}
              bar
              look="primary"
              disabled={disabled && !keptFirst}
              reason={keptFirst}
              onClick={onSelect}
            >
              {label}
            </SaveButton>
          ))}
        {/* A phone has it in the first row too, everywhere. */}
        {view === "questions" && !(phone && isAsked) && (
          <SaveButton bar look="primary" onClick={onAsk}>
            Say something
          </SaveButton>
        )}
        {hasNew && (
          <SaveButton
            bar
            look={view === "versions" || isNew ? "secondary" : "primary"}
            disabled={!!planningActionHelp && !saysWhy}
            aria-describedby={
              planningActionHelp ? "planning-action-help" : undefined
            }
            title={planningActionHelp || undefined}
            aria-label={phone ? "New record" : undefined}
            onClick={onNew}
          >
            {phone ? (
              <span className="short-label">
                <span>+</span> <span>New</span>
              </span>
            ) : (
              "New record"
            )}
          </SaveButton>
        )}
        {!phone && more}
      </Slot>
      {phone && <Slot name="more">{more}</Slot>}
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
