// SPDX-License-Identifier: MIT
// One more line in a machine, and one more change in what happens. Each is one
// edit, and one Undo takes it back; what is not said yet stays a question.
import { useEffect, useId, useRef, useState } from "react";
import type { LinePart, MachineLine } from "../../../src/editing/machine-line";
import type { DesignBlock } from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { isComposing } from "../search-keys";
import { changed } from "./change-step";
import { useRefusal, useRequest } from "./use-request";

type Kind = Exclude<MachineLine["kind"], "change">;

/** A link, and the form in its place; who goes away from that is back at it. */
function useForm() {
  const [isOpen, setOpen] = useState(false);
  const [isBack, setBack] = useState(false);
  const leave = (isCancelled: boolean) => {
    setBack(isCancelled);
    setOpen(false);
  };
  return { isOpen, isBack, open: () => setOpen(true), leave };
}

interface NewLine {
  cards: BlockCards;
  machine: DesignBlock;
  kind: Kind;
  /** The line it will be. */
  target: string;
  words: string;
}
/** Puts one more line after the others of its kind. */
export function AddLine(line: NewLine) {
  const { isOpen, isBack, open, leave } = useForm();
  return isOpen ? (
    <LineForm {...line} onLeave={leave} />
  ) : (
    <button
      type="button"
      className="text-link line-add"
      autoFocus={isBack}
      onClick={open}
    >
      {line.words}
    </button>
  );
}

/** Asks what the new line is called. */
function LineForm({
  cards,
  machine,
  kind,
  target,
  words,
  onLeave,
}: NewLine & { onLeave: (isCancelled: boolean) => void }) {
  const { props, editable } = cards,
    { request, stop } = useRequest(cards);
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
    const active = document.activeElement;
    // Who has gone on meanwhile stays where they are.
    if (at && (active === document.body || form.current?.contains(active)))
      form.current?.querySelector<HTMLElement>(`[data-part="${at}"]`)?.focus();
  }, [at, refused]);
  const cancel = () => {
    stop();
    onLeave(true);
  };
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
    const isDone = await request(
      (doc, signal) =>
        changed(
          props,
          doc,
          machine.span,
          { line },
          (why, part = "name") => refuse(why, part),
          signal,
        ),
      // What it begins with nobody was asked: that is there to be changed.
      { blockId: target, isLast: kind === "state" },
    );
    if (isDone) onLeave(false);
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
          cancel();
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
          aria-disabled={!editable}
          onClick={() => void add()}
        >
          Add
        </button>
        <button type="button" className="text-link" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

interface Change {
  cards: BlockCards;
  event: DesignBlock;
  question: string;
}
/** What else changes in an event: one of what the machine keeps. */
export function ChangeMore({ cards, event }: Omit<Change, "question">) {
  const { isOpen, isBack, open, leave } = useForm();
  if (!event.others?.length) return null;
  // Its first field says when it can happen; the others are what it changes.
  const isMore = event.fields.length > 1;
  return isOpen ? (
    <ChangeForm
      cards={cards}
      event={event}
      question={isMore ? "What else changes?" : "What changes?"}
      onLeave={leave}
    />
  ) : (
    <button
      type="button"
      className="text-link"
      autoFocus={isBack}
      onClick={open}
    >
      {isMore ? "Change something else as well" : "Change something"}
    </button>
  );
}

function ChangeForm({
  cards,
  event,
  question,
  onLeave,
}: Change & { onLeave: (isCancelled: boolean) => void }) {
  const { props, editable } = cards,
    { request, stop } = useRequest(cards),
    { refused, refuse } = useRefusal(cards);
  const cancel = () => {
    stop();
    onLeave(true);
  };
  const change = async (name: string) => {
    const isDone = await request(
      (doc, signal) =>
        changed(
          props,
          doc,
          event.span,
          { line: { kind: "change", name } },
          refuse,
          signal,
        ),
      { blockId: event.id, isLast: true },
    );
    if (isDone) onLeave(false);
  };
  return (
    <div
      className="change-more"
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        cancel();
      }}
    >
      <span>{question}</span>
      {event.others?.map((name, i) => (
        <button
          key={name}
          type="button"
          className="button secondary"
          // It keeps the focus, so that Escape is still heard here.
          aria-disabled={!editable}
          autoFocus={i === 0}
          onClick={() => void change(name)}
        >
          {name}
        </button>
      ))}
      <button type="button" className="text-link" onClick={cancel}>
        Cancel
      </button>
      {refused && <small role="alert">{refused}</small>}
    </div>
  );
}
