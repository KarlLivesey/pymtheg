// SPDX-License-Identifier: MIT
// A text changed where it stands: a click on it or its pencil opens it, Enter
// or leaving keeps it, Escape puts back what was there.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { isComposing } from "../search-keys";
import { useSavingWaits } from "../SaveButton";
import { IconButton } from "../ui/IconButton";
import "./in-place.css";

const pencil = (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="m3 13 .7-3L10.8 2.9l2.3 2.3L6 12.3z" />
  </svg>
);

export function InPlace({
  label,
  value,
  onKeep,
  children,
  long = false,
  needed = false,
  most,
  offers,
  blocked: busy,
  refused,
  onForget,
  open: begun = false,
  onDone,
}: {
  /** What it is, as one would say it: "title". */
  label: string;
  value: string;
  /** With what stood there when it was opened. */
  onKeep: (value: string, was: string) => void;
  /** How it reads; without it, the value. */
  children?: ReactNode;
  /** More than a line: Shift Enter begins another. */
  long?: boolean;
  /** It cannot be empty. */
  needed?: boolean;
  most: number;
  /** What others have here. */
  offers?: readonly string[] | undefined;
  blocked: boolean;
  /** What was not kept, and why. */
  refused: { value: string; reason: string; elsewhere: boolean } | undefined;
  onForget: () => void;
  /** Opened by what stands elsewhere. */
  open?: boolean;
  onDone?: () => void;
}) {
  /** Nothing can be saved now, and why. */
  const waits = useSavingWaits();
  const blocked = busy || !!waits;
  const [text, setText] = useState<string | null>(begun ? value : null);
  const button = useRef<HTMLDivElement>(null);
  const was = useRef(value);
  /** Closed by a key: what follows is not one's leaving. */
  const closed = useRef(false);
  const list = useId();
  // The browser asks before what is written here is lost.
  useEffect(() => {
    if (text === null) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (text.trim() === was.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [text]);
  function open(text: string) {
    closed.current = false;
    was.current = value;
    onForget();
    setText(text);
  }
  function close(keep: boolean, back: boolean) {
    if (closed.current) return;
    closed.current = true;
    const next = (text ?? "").trim();
    setText(null);
    onDone?.();
    if (keep && next !== was.current && (next || !needed))
      onKeep(next, was.current);
    if (back)
      requestAnimationFrame(() =>
        button.current?.querySelector("button")?.focus(),
      );
  }
  if (text !== null) {
    const field = {
      className: "text-input",
      "aria-label": label,
      autoFocus: true,
      value: text,
      maxLength: most,
      onChange: ({ target: { value } }: { target: { value: string } }) =>
        setText(long ? value : value.replace(/\s*\n\s*/g, " ")),
      // One goes on writing at its end.
      onFocus: ({
        target,
      }: {
        target: HTMLInputElement | HTMLTextAreaElement;
      }) => target.setSelectionRange(target.value.length, target.value.length),
      onBlur: () => close(true, false),
      onKeyDown: (event: React.KeyboardEvent) => {
        if (isComposing(event)) return;
        if (event.key === "Escape") close(false, true);
        else if (event.key === "Enter" && !(long && event.shiftKey))
          close(true, true);
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
    };
    return (
      <div className="in-place-open">
        {/* What is being changed keeps its place among the headings. */}
        {children && <div className="sr-only">{children}</div>}
        {offers ? (
          <input list={list} {...field} />
        ) : (
          // As high as what is in it: nothing round it moves, and a long
          // line wraps.
          <textarea rows={1} {...field} />
        )}
        {offers && (
          <datalist id={list}>
            {offers.map((offer) => (
              <option key={offer} value={offer} />
            ))}
          </datalist>
        )}
        <small className="for-keys">
          Enter keeps it{long && ", Shift Enter begins a line"}, Escape puts it
          back
        </small>
        <small className="for-touch">Enter or a tap beside it keeps it</small>
      </div>
    );
  }
  return (
    <>
      <div
        ref={button}
        className="in-place"
        data-blocked={blocked || undefined}
        onClick={(event) => {
          // Text can be selected without opening it; a link in it is a link.
          if (
            blocked ||
            (event.target as Element).closest("a, button") ||
            !getSelection()?.isCollapsed
          )
            return;
          open(value);
        }}
      >
        <div>{children ?? value}</div>
        <IconButton
          label={`Change ${label}`}
          title={waits ?? `Change ${label}`}
          disabled={blocked}
          onClick={() => open(value)}
        >
          {pencil}
        </IconButton>
      </div>
      {refused && (
        <span role="alert" className="in-place-refused">
          “{refused.value || "nothing"}” was not kept. {refused.reason}{" "}
          <button
            type="button"
            className="text-link"
            disabled={blocked}
            onClick={() => {
              if (!refused.elsewhere) return open(refused.value);
              // In the place of what is seen now, and of nothing newer.
              onKeep(refused.value, value);
              button.current?.querySelector("button")?.focus();
            }}
          >
            {refused.elsewhere ? "Use mine instead" : "Try again"}
          </button>
        </span>
      )}
    </>
  );
}
