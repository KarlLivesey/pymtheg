// SPDX-License-Identifier: MIT
// A button that opens a small panel of settings below it, for what is set
// now and then. It stays open while it is used; Escape or a click outside
// closes it.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import "./popover.css";

export function Popover({
  label,
  name,
  children,
}: {
  /** What the button says. */
  label: ReactNode;
  /** What the panel is, for assistive technology. */
  name: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div
      className="popover"
      ref={box}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.defaultPrevented) return;
        event.preventDefault();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <Button
        ref={button}
        type="button"
        look="quiet"
        bar
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {label} <span aria-hidden="true">▾</span>
      </Button>
      {open && (
        <div id={id} className="popover-panel" role="group" aria-label={name}>
          {children}
        </div>
      )}
    </div>
  );
}
