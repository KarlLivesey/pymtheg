// SPDX-License-Identifier: MIT
// What has to be said on the screen as a whole. All notices stand in one
// line at the lower edge, the most important first; the others are behind a
// button that tells how many there are.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Slot } from "../Slots";
import { Button } from "./Button";
import "./notice.css";

export function Notice({
  slot = "notices",
  level = "info",
  role,
  label,
  actions,
  children,
}: {
  /** Where it goes: with its view, beside the plan's map too, or anywhere. */
  slot?: "notices" | "planNotice" | "anywhere" | undefined;
  /** First of all what is true of everything on the screen; then danger, what
   * to look at, and what is good to know. */
  level?: "first" | "danger" | "look" | "info" | undefined;
  role?: "alert" | "status" | "region" | undefined;
  /** Its name for assistive technology, where its text does not say it. */
  label?: string | undefined;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Slot name={slot}>
      <div
        className={`notice ${level}`}
        role={role ?? (label ? "region" : undefined)}
        aria-label={label}
      >
        <div className="notice-text">{children}</div>
        {actions && <div className="notice-actions">{actions}</div>}
      </div>
    </Slot>
  );
}

/** The line itself: `onElement` gets the place the notices go to. */
export function NoticeLine({
  onElement,
}: {
  onElement: (element: HTMLElement | null) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [{ count, cut }, setSize] = useState({ count: 0, cut: false });
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    onElement(element);
    const look = () => {
      const count = element.childElementCount;
      const cut = [...element.querySelectorAll(".notice-text")].some(
        (text) => text.scrollWidth > text.clientWidth + 1,
      );
      setSize((old) =>
        old.count === count && old.cut === cut ? old : { count, cut },
      );
    };
    const changes = new MutationObserver(look);
    changes.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const sizes = new ResizeObserver(look);
    sizes.observe(element);
    return () => {
      changes.disconnect();
      sizes.disconnect();
      onElement(null);
    };
  }, [onElement]);
  // The page keeps as much room free below as the line takes.
  const line = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = line.current;
    if (!element) return;
    const { style } = document.documentElement;
    const room = new ResizeObserver(() =>
      style.setProperty("--notices-height", `${element.offsetHeight}px`),
    );
    room.observe(element, { box: "border-box" });
    return () => {
      room.disconnect();
      style.removeProperty("--notices-height");
    };
  }, []);
  const more = count > 1 || cut;
  if (open && !count) setOpen(false);
  return (
    <section
      ref={line}
      className="notice-line"
      aria-label="Notices"
      data-open={open || undefined}
    >
      <div ref={list} className="notices" />
      {(more || open) && (
        <Button
          bar
          look="quiet"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Show less" : count > 1 ? `${count - 1} more` : "Show all"}
        </Button>
      )}
    </section>
  );
}
