// SPDX-License-Identifier: MIT
// A phone's menu: the actions of a view in one sheet from the lower edge, in
// groups. Each group is put there by the part of the view that it is about.
import { useContext, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { SlotsContext } from "../Slots";
import { Dots } from "./Dots";
import { Tick } from "./Tick";
import type { MenuAction } from "./Menu";
import { useModal } from "./useModal";
import "./sheet.css";

/** The places for its groups, from above: they come in any order, and are read
 * and gone through as they are seen. */
const places = [0, 1, 2, 3, 4] as const;

/** Closes by Escape, by a press beside it and by whoever says so; the focus
 * goes back to its button. */
export function Sheet({
  label,
  isOpen,
  onOpen,
  onClose,
  buttonRef,
  onElement,
}: {
  label: string;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** Where the groups go. */
  onElement: (element: HTMLElement | null) => void;
}) {
  const modal = useModal(isOpen, onClose);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="icon-button"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={onOpen}
      >
        <Dots />
      </button>
      <dialog {...modal} className="sheet" aria-label={label}>
        <div ref={onElement}>
          {places.map((place) => (
            <div key={place} />
          ))}
        </div>
        <button type="button" className="sheet-close" onClick={onClose}>
          Close
        </button>
      </dialog>
    </>
  );
}

export function ActionGroup({
  title,
  isPlain,
  order,
  items = [],
  onDone,
  children,
}: {
  title: string;
  /** What stands above it says the title: it is only read out. */
  isPlain?: boolean;
  /** Its place among the groups of the sheet. */
  order: (typeof places)[number];
  items?: readonly MenuAction[];
  /** Closes the sheet. */
  onDone: () => void;
  /** Above its actions; it says the title then. */
  children?: ReactNode;
}) {
  const place = useContext(SlotsContext)?.sheet?.children[order];
  if (!place) return null;
  return createPortal(
    <section aria-label={title}>
      {children ?? (!isPlain && <h2>{title}</h2>)}
      {items.map((item) => (
        <button
          key={item.id ?? item.label}
          type="button"
          disabled={!item.reason && item.disabled}
          title={item.title}
          aria-disabled={!!item.reason || undefined}
          aria-pressed={item.isChosen}
          onClick={(event) => {
            if (item.reason) return;
            // One chooses on after a choice; an action is the end of it, and
            // what it opens gives the focus back to the sheet's button.
            if (item.isChosen === undefined) {
              event.currentTarget.closest("dialog")?.close();
              onDone();
            }
            item.onSelect();
          }}
        >
          {item.label}
          {item.isChosen && <Tick />}
          {item.reason && (
            <small className={item.isReasonSaid ? "sr-only" : ""}>
              {item.reason}
            </small>
          )}
        </button>
      ))}
    </section>,
    place,
  );
}
