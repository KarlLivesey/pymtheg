// SPDX-License-Identifier: MIT
// One more line in a machine, and one more change in what happens. Each is one
// edit, and one Undo takes it back; what is not said yet stays a question.
import { useEffect, useId, useRef, useState } from "react";
import type { LinePart, MachineLine } from "../../../src/editing/machine-line";
import type { DesignBlock } from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { isComposing } from "../search-keys";
import { changed } from "./change-step";

type Kind = Exclude<MachineLine["kind"], "change">;

/** One asks for a change, and may go away before it has been made: then it is
 * not made any more. And who goes away is back at the link that led here. */
function useAsking() {
  const asked = useRef(0);
  const [isOpen, setOpen] = useState(false);
  const [isBack, setBack] = useState(false);
  const leave = (isCancelled: boolean) => {
    asked.current++;
    setBack(isCancelled);
    setOpen(false);
  };
  /** Says from then on whether this one is still wanted. */
  const ask = () => {
    const mine = ++asked.current;
    return () => asked.current === mine;
  };
  return { isOpen, isBack, open: () => setOpen(true), leave, ask };
}

/** Asks what the new line is called, and puts it after the others. */
export function AddLine({
  cards: { props, editable, structure },
  machine,
  kind,
  target,
  words,
}: {
  cards: BlockCards;
  machine: DesignBlock;
  kind: Kind;
  /** The line it will be. */
  target: string;
  words: string;
}) {
  const { isOpen, isBack, open, leave, ask } = useAsking();
  const [name, setName] = useState("");
  const [range, setRange] = useState<{ min: string; max: string } | null>(null);
  /** Why not, and at which field. */
  const [refused, setRefused] = useState<{ why: string; at: LinePart } | null>(
    null,
  );
  const form = useRef<HTMLDivElement>(null),
    reason = useId();
  const refuse = (why: string, at: LinePart) => setRefused({ why, at });
  // While the server looks at it no field can be used: the focus goes back.
  const at = editable ? refused?.at : undefined;
  useEffect(() => {
    if (at)
      form.current?.querySelector<HTMLElement>(`[data-part="${at}"]`)?.focus();
  }, [at, refused]);
  const close = (isCancelled: boolean) => {
    leave(isCancelled);
    setName("");
    setRange(null);
    setRefused(null);
  };
  if (!isOpen)
    return (
      <button
        type="button"
        className="text-link line-add"
        autoFocus={isBack}
        onClick={open}
      >
        {words}
      </button>
    );
  const add = async () => {
    const called = name.trim();
    if (!called) return refuse("Say what it is called.", "name");
    if (range && !range.min.trim())
      return refuse("Say where it begins.", "min");
    if (range && !range.max.trim())
      return refuse("Say how far it goes.", "max");
    const line: MachineLine =
      kind === "state"
        ? { kind, name: called, ...(range && { range }) }
        : { kind, name: called };
    const isWanted = ask();
    const isDone = await structure(
      async (doc) => {
        const text = await changed(
          props,
          doc,
          machine.span,
          { line },
          (why, part = "name") => {
            if (isWanted()) refuse(why, part);
          },
        );
        return isWanted() ? text : null;
      },
      // What it begins with nobody was asked: that is there to be changed.
      { blockId: target, isLast: kind === "state" },
      false,
    );
    if (isDone) close(false);
  };
  const field = (
    label: string,
    part: LinePart,
    value: string,
    onValue: (value: string) => void,
  ) => (
    <label className="visual-field">
      <span>{label}</span>
      <input
        data-part={part}
        value={value}
        readOnly={!editable}
        autoFocus={part === "name"}
        aria-invalid={refused?.at === part || undefined}
        aria-describedby={refused?.at === part ? reason : undefined}
        onChange={(e) => {
          onValue(e.target.value);
          setRefused(null);
        }}
      />
    </label>
  );
  const why = (...parts: LinePart[]) =>
    refused &&
    parts.includes(refused.at) && (
      <small role="alert" id={reason}>
        {refused.why}
      </small>
    );
  return (
    <div
      ref={form}
      className="step-kept line-add"
      role="group"
      aria-label={words}
      onKeyDown={(e) => {
        if (isComposing(e)) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          close(true);
        } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          void add();
        }
      }}
    >
      <div className="line-part">
        {field("What is it called?", "name", name, setName)}
        {why("name")}
      </div>
      {kind === "state" && (
        <label className="visual-field">
          <span>What is it?</span>
          <select
            value={range ? "number" : "yes-no"}
            disabled={!editable}
            onChange={(e) => {
              setRange(
                e.target.value === "number" ? { min: "0", max: "" } : null,
              );
              setRefused(null);
            }}
          >
            <option value="yes-no">Yes or no</option>
            <option value="number">A number</option>
          </select>
        </label>
      )}
      {range && (
        <div className="line-part is-range">
          {field("From", "min", range.min, (min) =>
            setRange({ ...range, min }),
          )}
          {field("To", "max", range.max, (max) => setRange({ ...range, max }))}
          {why("min", "max")}
        </div>
      )}
      <div className="line-done">
        <button
          type="button"
          className="button secondary"
          disabled={!editable}
          onClick={() => void add()}
        >
          Add
        </button>
        <button type="button" className="text-link" onClick={() => close(true)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** What else changes in an event: one of what the machine keeps. */
export function ChangeMore({
  cards: { props, editable, structure },
  event,
}: {
  cards: BlockCards;
  event: DesignBlock;
}) {
  const { isOpen, isBack, open, leave, ask } = useAsking();
  const [refused, setRefused] = useState("");
  const { others = [] } = event;
  if (!others.length) return null;
  // Its first field says when it can happen; the others are what it changes.
  const isMore = event.fields.length > 1;
  if (!isOpen)
    return (
      <button
        type="button"
        className="text-link"
        autoFocus={isBack}
        onClick={open}
      >
        {isMore ? "Change something else as well" : "Change something"}
      </button>
    );
  const question = isMore ? "What else changes?" : "What changes?";
  return (
    <div className="change-more" role="group" aria-label={question}>
      <span>{question}</span>
      {others.map((name, i) => (
        <button
          key={name}
          type="button"
          className="button secondary"
          disabled={!editable}
          autoFocus={i === 0}
          onClick={() => {
            const isWanted = ask();
            void structure(
              async (doc) => {
                const text = await changed(
                  props,
                  doc,
                  event.span,
                  { line: { kind: "change", name } },
                  setRefused,
                );
                return isWanted() ? text : null;
              },
              { blockId: event.id, isLast: true },
              false,
            ).then((isDone) => {
              if (isDone) leave(false);
            });
          }}
        >
          {name}
        </button>
      ))}
      <button type="button" className="text-link" onClick={() => leave(true)}>
        Cancel
      </button>
      {refused && <small role="alert">{refused}</small>}
    </div>
  );
}
