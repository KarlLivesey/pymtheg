// SPDX-License-Identifier: MIT
// A dialog over the page: its title, its text, its actions below. Which one
// is open, focus and Escape are useDialogFocus's.
import { useId, type ReactNode } from "react";
import { IconButton } from "./IconButton";
import { isDialogHeld } from "./useStaysOpen";
import "./dialog.css";

export function Dialog({
  title,
  wide,
  light,
  onClose,
  closeLabel = "Close this dialog",
  actions,
  children,
}: {
  title: string;
  /** For forms and text that need the room. */
  wide?: boolean;
  /** Only to read: a click beside it closes it too. */
  light?: boolean;
  onClose: () => void;
  closeLabel?: string;
  /** The buttons, the main one last. They stay in sight as the text scrolls. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const leave = () => {
    if (!isDialogHeld()) onClose();
  };
  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (light && event.target === event.currentTarget) leave();
      }}
    >
      <section
        className={`modal framed ${wide ? "wide" : ""}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <header className="modal-head">
          <h2 id={id}>{title}</h2>
          <IconButton label={closeLabel} onClick={leave}>
            <span aria-hidden="true">×</span>
          </IconButton>
        </header>
        {/* Focusable, so that the keyboard can scroll it. */}
        <div
          className="modal-body"
          role="region"
          aria-label={title}
          tabIndex={0}
        >
          {children}
        </div>
        {actions && <div className="modal-actions">{actions}</div>}
      </section>
    </div>
  );
}
