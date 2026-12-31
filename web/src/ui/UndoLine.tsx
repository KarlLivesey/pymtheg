// SPDX-License-Identifier: MIT
// The one line about what was just done, on every screen, with the way back.
// The button works everywhere; Ctrl/Cmd Z only where it was done, and never
// while someone types or edits: text and blocks have their own.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { withMod } from "./keys";
import { IconButton } from "./IconButton";
import {
  doneThings,
  forgetDone,
  forgetOld,
  holdDone,
  isOver,
  onDoneThings,
  takeBack,
  type Told,
} from "./undo";
import "./undo-line.css";

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches(
      "textarea, select, input:not([type=checkbox], [type=radio], [type=button])",
    ));

export function UndoLine({
  blocked,
}: {
  /** A dialog is open. */ blocked: boolean;
}) {
  const last = useSyncExternalStore(onDoneThings, doneThings).at(-1);
  const line = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Its button may have gone from under the pointer or the focus.
    const box = line.current;
    if (!box?.contains(document.activeElement) && !box?.matches(":hover"))
      holdDone(false);
    if (!last) return;
    // A timer can come a little early, and the line may be held: looked at
    // again for as long as something is left.
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      forgetOld();
      if (doneThings().length)
        timer = setTimeout(look, Math.max(100, last.until - performance.now()));
    };
    look();
    return () => clearTimeout(timer);
  }, [last]);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      const done = doneThings().at(-1);
      if (
        blocked ||
        !done?.undo ||
        isOver(done) ||
        event.defaultPrevented ||
        event.key.toLowerCase() !== "z" ||
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        typing(event.target) ||
        !done.here()
      )
        return;
      event.preventDefault();
      void takeBack(done);
    };
    document.addEventListener("keydown", press);
    return () => document.removeEventListener("keydown", press);
  }, [blocked]);
  /** The line goes with the focus on it: the focus goes back to the work. */
  const leave = (done: Told, go: () => void) => {
    const inside = line.current?.contains(document.activeElement);
    go();
    if (inside && !doneThings().length) {
      holdDone(false);
      done.focus?.();
      // Its place may not be on this screen.
      if (line.current?.contains(document.activeElement))
        document.querySelector("main")?.focus({ preventScroll: true });
    }
  };
  return (
    <section
      ref={line}
      className="undo-line"
      aria-label="Just done"
      data-shown={last ? true : undefined}
      inert={blocked}
      onPointerEnter={() => holdDone(true)}
      onPointerLeave={({ currentTarget }) => {
        if (!currentTarget.contains(document.activeElement)) holdDone(false);
      }}
      onFocus={() => holdDone(true)}
      onBlur={({ currentTarget }) => {
        if (!currentTarget.matches(":hover")) holdDone(false);
      }}
    >
      {/* Always in the page, so that what comes into it is read out. */}
      <span role="status">
        {last && (
          <span key={`${last.id} ${last.trouble}`}>
            {last.trouble ? `${last.text}. ${last.trouble}` : last.text}
          </span>
        )}
      </span>
      {last?.look && (
        <button
          type="button"
          className="undo-button"
          onClick={() =>
            leave(last, () => {
              forgetDone(last.id);
              last.look!();
            })
          }
        >
          Look
        </button>
      )}
      {last?.undo && (
        <button
          type="button"
          className="undo-button"
          onClick={() => leave(last, () => void takeBack(last))}
        >
          Undo <kbd>{withMod("Z")}</kbd>
        </button>
      )}
      {last && (
        <IconButton
          label="Dismiss"
          onClick={() => leave(last, () => forgetDone(last.id))}
        >
          <span aria-hidden="true">×</span>
        </IconButton>
      )}
    </section>
  );
}
