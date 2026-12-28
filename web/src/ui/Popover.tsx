// SPDX-License-Identifier: MIT
// A button that opens a small panel of settings below it, for what is set
// now and then. It stays open while it is used; Escape or a click outside
// closes it.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "./Button";
import "./popover.css";

export function Popover({
  label,
  name,
  isOpen,
  onOpen,
  children,
}: {
  /** What the button says. */
  label: ReactNode;
  /** What the panel is, for assistive technology. */
  name: string;
  /** Where something else opens it too. */
  isOpen?: boolean;
  onOpen?: (isOpen: boolean) => void;
  children: ReactNode;
}) {
  const [isOwn, setOwn] = useState(false),
    open = isOpen ?? isOwn,
    setOpen = onOpen ?? setOwn;
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  // Below its button, but wholly in the window.
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const { current } = panel;
      if (!current) return;
      current.style.left = "0px";
      const { left, right } = current.getBoundingClientRect();
      const over = right - (document.documentElement.clientWidth - 8);
      if (over > 0)
        current.style.left = `${-Math.min(over, Math.max(0, left - 8))}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, setOpen]);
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
        <div
          ref={panel}
          id={id}
          className="popover-panel"
          role="group"
          aria-label={name}
        >
          {children}
        </div>
      )}
    </div>
  );
}
