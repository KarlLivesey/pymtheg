// SPDX-License-Identifier: MIT
// The actions of a view in groups: on a phone in one sheet from the lower edge,
// on a wide page under its button. Each group is put there by the part of the view that it is about.
import {
  useContext,
  useEffect,
  useLayoutEffect,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { SlotsContext } from "../Slots";
import { stepWithArrows } from "./arrow-keys";
import { Dots } from "./Dots";
import { Tick } from "./Tick";
import { ariaKeys, type MenuAction } from "./Menu";
import { useModal } from "./useModal";
import "./sheet.css";

/** The places for its groups, from above: they come in any order, and are read
 * and gone through as they are seen. */
const places = [0, 1, 2, 3, 4, 5] as const;

/** Closes by Escape, by a press beside it and by whoever says so; the focus
 * goes back to its button. */
export function Sheet({
  label,
  isUnder = false,
  isOpen,
  onOpen,
  onClose,
  buttonRef,
  onElement,
}: {
  label: string;
  /** It opens under its button, which has its name as a word. */
  isUnder?: boolean;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** Where the groups go. */
  onElement: (element: HTMLElement | null) => void;
}) {
  const modal = useModal(isOpen, onClose);
  useLayoutEffect(() => {
    const sheet = modal.ref.current,
      button = buttonRef.current;
    if (!isOpen || !isUnder || !sheet || !button) return;
    const place = () => {
      const { bottom, right } = button.getBoundingClientRect();
      sheet.style.setProperty("--from", `${bottom + 4}px`);
      sheet.style.setProperty(
        "--beside",
        `${Math.max(8, document.documentElement.clientWidth - right)}px`,
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [isOpen, isUnder, buttonRef, modal.ref]);
  // Its groups come from other parts of the page, and React tells those of a key
  // pressed in them: so it listens itself.
  useEffect(() => {
    const sheet = modal.ref.current;
    if (!isOpen || !sheet) return;
    const pressed = (event: KeyboardEvent) => {
      const all = sheet.querySelectorAll<HTMLElement>(
        "button, select, input, textarea",
      );
      stepWithArrows(
        event,
        [...all].filter(
          (one) => !one.matches(":disabled") && one.getClientRects().length,
        ),
      );
    };
    sheet.addEventListener("keydown", pressed);
    return () => sheet.removeEventListener("keydown", pressed);
  }, [isOpen, modal.ref]);
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`opens-sheet ${isUnder ? "button secondary in-bar" : "icon-button"}`}
        aria-label={label}
        title={isUnder ? undefined : label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={onOpen}
      >
        {isUnder ? (
          <>
            {label} <span aria-hidden="true">▾</span>
          </>
        ) : (
          <Dots />
        )}
      </button>
      <dialog
        {...modal}
        className={isUnder ? "sheet is-under" : "sheet"}
        aria-label={label}
      >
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
          aria-keyshortcuts={ariaKeys(item.keys)}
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
          {item.keys ? (
            <span className="sheet-keyed">
              {item.label} <kbd aria-hidden="true">{item.keys}</kbd>
            </span>
          ) : (
            item.label
          )}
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
