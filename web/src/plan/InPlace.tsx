// SPDX-License-Identifier: MIT
// A text changed where it stands: a click on it or its pencil opens it, Enter
// or leaving keeps it, Escape puts back what was there. Until then the words
// are in the tab (edit-drafts.ts), and stand here again when one comes back.
import { useEffect, useId, useRef, type ReactNode } from "react";
import { isComposing } from "../search-keys";
import { useSavingWaits } from "../SaveButton";
import { IconButton } from "../ui/IconButton";
import { beginEdit, dropEdit, keepEdit, useEdit } from "./edit-drafts";
import { toAdd } from "./to-add";
import "./in-place.css";

export const pencil = (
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
  hint,
  notNow,
  of,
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
  /** What to know while one writes. */
  hint?: string;
  /** Why nothing can be kept here now. What is begun stays as it is. */
  notNow: string | undefined;
  /** Whose words these are, among those of the tab. */
  of: string;
}) {
  /** Nothing can be saved now, and why. */
  const waits = useSavingWaits() ?? notNow;
  const blocked = !!waits;
  const edit = useEdit(of);
  const refused = edit?.refused;
  const text = edit && !edit.isSent && !refused ? edit.words : null;
  const root = useRef<HTMLDivElement>(null);
  /** Closed by a key: what follows is not one's leaving. */
  const closed = useRef(false);
  const list = useId(),
    told = useId();
  // The browser asks before what is written here is lost.
  useEffect(() => {
    if (text === null) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (text.trim() === edit?.was) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [text, edit?.was]);
  /** What was refused goes on where it was, and against what stood there then:
   * what someone else wrote since is not taken for what one saw. */
  const open = () => {
    if (blocked) return;
    closed.current = false;
    if (refused) beginEdit(of, edit.was, edit.words);
    else beginEdit(of, value);
  };
  const isTheirs = refused && (refused.elsewhere || value !== edit.was);
  /** To its place, also where an invitation stands in it again. */
  function goBack() {
    const place = root.current?.closest("[data-field]");
    const record = place?.closest(".architecture-detail");
    requestAnimationFrame(() => {
      closed.current = false;
      if (place?.isConnected) place.querySelector("button")?.focus();
      else toAdd(record);
    });
  }
  function close(isKept: boolean, back: boolean) {
    if (closed.current || !edit || (isKept && blocked)) return;
    closed.current = true;
    const next = edit.words.trim();
    if (isKept && next !== edit.was && (next || !needed)) {
      onKeep(next, edit.was);
    } else dropEdit(of, edit);
    if (back) goBack();
    else closed.current = false;
  }
  if (text !== null) {
    const field = {
      className: "text-input",
      "aria-label": label,
      "aria-describedby": told,
      autoFocus: !!edit?.isAsked,
      value: text,
      maxLength: most,
      onChange: ({ target: { value } }: { target: { value: string } }) =>
        keepEdit(of, {
          words: long ? value : value.replace(/\s*\n\s*/g, " "),
          was: edit!.was,
        }),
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
      <div className="in-place-open" ref={root}>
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
        <small id={told}>
          {waits ? (
            `Not kept yet. ${waits}`
          ) : (
            <>
              {hint && <span>{hint} </span>}
              <span className="for-keys">
                Enter keeps it{long && ", Shift Enter begins a line"}, Escape
                puts it back
              </span>
              <span className="for-touch">
                Enter or a tap beside it keeps it
              </span>
            </>
          )}
        </small>
      </div>
    );
  }
  return (
    <>
      <div
        ref={root}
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
          open();
        }}
      >
        <div>{children ?? value}</div>
        <IconButton
          label={`Change ${label}`}
          title={waits ?? `Change ${label}`}
          // Not disabled: it would lose the focus for good.
          aria-disabled={blocked || undefined}
          onClick={open}
        >
          {pencil}
        </IconButton>
      </div>
      {refused && (
        <span role="alert" className="in-place-refused">
          “{edit.words || "nothing"}”
          {refused.isUnknown ? ":" : " was not kept."} {refused.reason}{" "}
          <button
            type="button"
            className="text-link"
            disabled={blocked}
            onClick={() => {
              if (!isTheirs) return open();
              // In the place of what is seen now, and of nothing newer.
              onKeep(edit.words, value);
              root.current?.querySelector("button")?.focus();
            }}
          >
            {isTheirs ? "Use mine instead" : "Try again"}
          </button>{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              goBack();
              dropEdit(of, edit);
            }}
          >
            Throw it away
          </button>
        </span>
      )}
    </>
  );
}
