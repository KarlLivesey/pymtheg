// SPDX-License-Identifier: MIT
// A button that opens a menu of actions: for what is used less often than a
// button of its own deserves.
import type React from "react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Tick } from "./Tick";
import "./menu.css";

export interface MenuAction {
  /** Which it is, where its label can change while the menu is open: the focus
   * stays on it. */
  id?: string | undefined;
  label: string;
  onSelect: () => void;
  /** It cannot be chosen now. It can have the focus all the same, and keeps
   * it where that comes while the menu is open. */
  disabled?: boolean | undefined;
  title?: string | undefined;
  /** Why it cannot be used now: said below its name, as a phone shows no
   * title. */
  reason?: string | undefined;
  /** A heading above says it already: it is only read out. */
  isReasonSaid?: boolean | undefined;
  /** One choice of several: whether it is the one now. */
  isChosen?: boolean | undefined;
  /** The keys that do the same: shown beside it, no part of its name. */
  keys?: string | undefined;
}

/** "⌘ F" as the attribute has it: "Meta+F". */
const ariaKeys = (keys: string | undefined) =>
  keys?.replace("⌘", "Meta").replace("Ctrl", "Control").replaceAll(" ", "+");

/** Between a menu and what would cut it off. */
const edge = 8;
/** Between it and its button, as its style has it. */
const gap = 4;
/** It is never lower than two of its actions. */
const least = 88;

/** Opens below its button, moves with the arrow keys over the actions it
 * offers now, closes with Escape, Tab or a click outside, and returns focus
 * to its button when an action's dialog closes. */
export function Menu({
  label,
  ariaLabel,
  title,
  disabled,
  className,
  items,
  intro,
  buttonRef,
  isLeft = false,
  hasArrow = true,
}: {
  label: ReactNode;
  ariaLabel?: string | undefined;
  title?: string;
  disabled?: boolean;
  /** The menu's button, for a caller that returns focus to it later. */
  buttonRef?: React.MutableRefObject<HTMLButtonElement | null> | undefined;
  /** The button's class (its look where the menu sits). */
  className: string;
  /** What one has to know before choosing: a line above the actions. */
  intro?: string | undefined;
  items: readonly MenuAction[];
  /** It begins where its button does, and not where that ends. */
  isLeft?: boolean;
  /** None beside a sign that says "menu" itself. */
  hasArrow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const introId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Right-aligned under its button, and moved to where it is seen whole:
  // again whenever it is drawn, as what comes into it can make it wider.
  useLayoutEffect(() => {
    const list = menu.current;
    if (!open || !list) return;
    // Its own width, as it is drawn smaller while it opens.
    const at = list.offsetParent!.getBoundingClientRect(),
      width = list.offsetWidth;
    const right = isLeft ? at.left + width : at.right,
      left = right - width;
    // What scrolls or is cut off around it is an edge as the window's is.
    // What stands over the page's own edges is named by its `scroll-padding`.
    const page = document.documentElement,
      kept = getComputedStyle(page);
    let from = 0,
      to = page.clientWidth,
      top = parseFloat(kept.scrollPaddingTop) || 0,
      foot = page.clientHeight - (parseFloat(kept.scrollPaddingBottom) || 0);
    for (let box = list.parentElement; box; box = box.parentElement) {
      if (box === page) continue;
      const { overflowX, overflowY } = getComputedStyle(box),
        { left, top: start } = box.getBoundingClientRect();
      if (overflowX !== "visible") {
        from = Math.max(from, left + box.clientLeft);
        to = Math.min(to, left + box.clientLeft + box.clientWidth);
      }
      if (overflowY !== "visible") {
        top = Math.max(top, start + box.clientTop);
        foot = Math.min(foot, start + box.clientTop + box.clientHeight);
      }
    }
    const shift = Math.max(from + edge - left, Math.min(0, to - edge - right));
    list.style.translate = `${shift}px`;
    // Below its button, or above it where there is more room; and where it has
    // too little in both it scrolls.
    const scrolled = list.scrollTop;
    list.style.maxHeight = "";
    const below = foot - at.bottom - gap - edge,
      above = at.top - top - gap - edge,
      isUp = list.offsetHeight > below && above > below;
    list.classList.toggle("from-above", isUp);
    if (list.offsetHeight > (isUp ? above : below))
      list.style.maxHeight = `${Math.max(least, isUp ? above : below)}px`;
    list.scrollTop = scrolled;
  });
  useEffect(() => {
    if (!open) return;
    (
      menu.current?.querySelector<HTMLElement>(
        "[role^=menuitem]:not([aria-disabled])",
      ) ?? menu.current?.querySelector<HTMLElement>("[role^=menuitem]")
    )?.focus();
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  // What is behind it can be read again while it is open. An action that is no
  // longer offered goes with the focus on it: the first takes it.
  useLayoutEffect(() => {
    if (open && document.activeElement === document.body)
      menu.current
        ?.querySelector<HTMLButtonElement>("[role^=menuitem]")
        ?.focus();
  });
  const onKeyDown = (event: React.KeyboardEvent) => {
    const all = [
      ...(menu.current?.querySelectorAll<HTMLButtonElement>(
        "[role^=menuitem]",
      ) ?? []),
    ];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : all.length - 1;
      all[(at + step) % all.length]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
    } else if (event.key === "Tab") setOpen(false);
  };
  return (
    <div className="menu">
      <button
        ref={(element) => {
          button.current = element;
          if (buttonRef) buttonRef.current = element;
        }}
        type="button"
        className={className}
        title={title}
        aria-label={ariaLabel}
        // Not disabled: it would lose the focus, or could not take it back.
        aria-disabled={disabled || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          if (open || !disabled) setOpen(!open);
        }}
      >
        {label} {hasArrow && <span aria-hidden="true">▾</span>}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={
            ariaLabel ?? (typeof label === "string" ? label : undefined)
          }
          aria-describedby={intro ? introId : undefined}
          className={`menu-list${isLeft ? " from-left" : ""}`}
          onKeyDown={onKeyDown}
        >
          {intro && (
            <small id={introId} role="presentation" className="menu-intro">
              {intro}
            </small>
          )}
          {items.map((item) => {
            const isOff = !!(disabled || item.disabled || item.reason);
            return (
              <button
                key={item.id ?? item.label}
                type="button"
                role={
                  item.isChosen === undefined ? "menuitem" : "menuitemradio"
                }
                aria-checked={item.isChosen}
                title={item.title ?? (disabled ? title : undefined)}
                aria-disabled={isOff || undefined}
                aria-keyshortcuts={ariaKeys(item.keys)}
                onClick={() => {
                  if (isOff) return;
                  setOpen(false);
                  // A dialog the action opens returns focus where it was: here.
                  button.current?.focus();
                  item.onSelect();
                }}
              >
                {item.keys ? (
                  <span className="menu-keyed">
                    {item.label} <kbd aria-hidden="true">{item.keys}</kbd>
                  </span>
                ) : (
                  item.label
                )}
                {item.isChosen && <Tick />}
                {item.reason && <small>{item.reason}</small>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
