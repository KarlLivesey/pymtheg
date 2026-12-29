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

/** Below its button, but wholly in the window. */
function placeInWindow(panel: HTMLElement | null) {
  // One whose button is not shown has no place.
  if (!panel?.offsetParent) return;
  panel.style.left = "0px";
  // Its own width, as it is drawn smaller while it opens.
  const { left } = panel.offsetParent.getBoundingClientRect(),
    right = left + panel.offsetWidth;
  const over = right - (document.documentElement.clientWidth - 8);
  if (over > 0)
    panel.style.left = `${-Math.min(over, Math.max(0, left - 8))}px`;
}

export function Popover({
  label,
  ariaLabel,
  name,
  isWide,
  isOpen,
  onOpen,
  children,
}: {
  /** What the button says. */
  label: ReactNode;
  /** Its name, where it shows a sign alone. */
  ariaLabel?: string | undefined;
  /** As wide as the window, for a phone. */
  isWide?: boolean;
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
  const panel = useRef<HTMLDivElement>(null);
  // Anew with each drawing: what is chosen in it can move its button.
  useLayoutEffect(() => placeInWindow(panel.current));
  useEffect(() => {
    if (!open) return;
    const place = () => placeInWindow(panel.current);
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
      // Who goes on elsewhere by a key has done with it.
      onBlur={({ relatedTarget }) => {
        if (relatedTarget && !box.current?.contains(relatedTarget))
          setOpen(false);
      }}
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
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {label} {!ariaLabel && <span aria-hidden="true">▾</span>}
      </Button>
      {open && (
        <div
          ref={panel}
          id={id}
          className={`popover-panel ${isWide ? "wide" : ""}`.trim()}
          role="group"
          aria-label={name}
        >
          {children}
        </div>
      )}
    </div>
  );
}
