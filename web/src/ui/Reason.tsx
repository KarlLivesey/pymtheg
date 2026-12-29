// SPDX-License-Identifier: MIT
// Why a button does nothing now, below it, once it was pressed. A mouse finds
// it in the tooltip; a finger has none.
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import "./reason.css";

/** Between it and the button, and the sides of the window. */
const gap = 4,
  edge = 8;

export function Reason({
  of,
  onGone,
  children,
}: {
  /** The button that was pressed. */
  of: HTMLElement;
  /** One went on: a key, a press, the focus elsewhere. */
  onGone: () => void;
  children: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  // Above all else, a dialog too, and no part of the row the button is in.
  useLayoutEffect(() => {
    const words = box.current!;
    words.showPopover();
    const place = () => {
      const at = of.getBoundingClientRect(),
        { clientWidth, clientHeight } = document.documentElement,
        { offsetWidth, offsetHeight } = words;
      const middle = at.left + (at.width - offsetWidth) / 2,
        below = at.bottom + gap;
      words.style.left = `${Math.max(edge, Math.min(middle, clientWidth - edge - offsetWidth))}px`;
      words.style.top = `${below + offsetHeight + edge > clientHeight ? at.top - gap - offsetHeight : below}px`;
    };
    place();
    // The press may close a phone's keyboard, which moves the button.
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [of, children]);
  const gone = useEffectEvent(onGone);
  useEffect(() => {
    const leave = () => gone();
    const events = ["pointerdown", "keydown", "focusin"];
    for (const event of events) window.addEventListener(event, leave, true);
    return () => {
      for (const event of events)
        window.removeEventListener(event, leave, true);
    };
  }, []);
  return (
    <span ref={box} popover="manual" className="button-reason" role="status">
      {children}
    </span>
  );
}
