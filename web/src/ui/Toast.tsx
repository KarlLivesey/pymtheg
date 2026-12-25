// SPDX-License-Identifier: MIT
// One line about what was just done, with the way back: ten seconds, longer
// while the pointer or the focus is on it, and Ctrl/Cmd Z while it shows.
import { useEffect, useEffectEvent, useState } from "react";
import { IconButton } from "./IconButton";
import "./toast.css";

export interface Done {
  /** What was done: "Dropped R6". */
  text: string;
  undo?: (() => void) | undefined;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

/** Key it by the action, so that each one gets its own ten seconds. */
export function Toast({ done, onClose }: { done: Done; onClose: () => void }) {
  const [held, setHeld] = useState(false);
  const close = useEffectEvent(onClose);
  const takeBack = () => {
    onClose();
    done.undo?.();
  };
  const undo = useEffectEvent(takeBack);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => close(), 10_000);
    return () => clearTimeout(timer);
  }, [held]);
  const undoable = !!done.undo;
  useEffect(() => {
    if (!undoable) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "z" ||
        !(event.ctrlKey || event.metaKey) ||
        event.shiftKey ||
        event.altKey ||
        typing(event.target)
      )
        return;
      event.preventDefault();
      undo();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [undoable]);
  return (
    <div
      className="toast"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span role="status">{done.text}</span>
      {undoable && (
        <button type="button" className="toast-undo" onClick={takeBack}>
          Undo <kbd>{/Mac|iP/.test(navigator.platform) ? "⌘ Z" : "Ctrl Z"}</kbd>
        </button>
      )}
      <IconButton label="Dismiss" onClick={onClose}>
        <span aria-hidden="true">×</span>
      </IconButton>
    </div>
  );
}
