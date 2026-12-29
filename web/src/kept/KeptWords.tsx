// SPDX-License-Identifier: MIT
// One quiet line: what was written is kept, and how to go on with it. It
// stands at what it belongs to, or above the list where that is not open.
import { useEffect, type ReactNode } from "react";
import { focusDocuments } from "../documents/focus-documents";
import { Button } from "../ui/Button";
import { Menu, type MenuAction } from "../ui/Menu";
import "./kept-words.css";

export function KeptWords({
  children,
  isSaving,
  more,
  onGoOn,
  onDiscard,
}: {
  /** What is kept. */
  children: ReactNode;
  /** It may be these very words: what becomes of them is known by the answer. */
  isSaving: boolean;
  more: MenuAction[];
  onGoOn: () => void;
  onDiscard: () => void;
}) {
  const waits = isSaving ? "Saving…" : undefined;
  useEffect(
    () => () => {
      // The button that was pressed goes with the line.
      if (document.activeElement === document.body) focusDocuments();
    },
    [],
  );
  return (
    <section className="kept-words" aria-label="What you wrote">
      <p>{children}</p>
      <Button bar reason={waits} onClick={onGoOn}>
        Go on with it
      </Button>
      <Button bar look="quiet" reason={waits} onClick={onDiscard}>
        Discard
      </Button>
      <Menu
        label="More"
        ariaLabel="More for what you wrote"
        className="button quiet in-bar"
        items={more}
      />
    </section>
  );
}

/** What another tab keeps, open or since closed. It is in nobody's way. */
export function KeptElsewhere({
  children,
  isSaving,
  onTake,
}: {
  children: ReactNode;
  isSaving: boolean;
  onTake: () => void;
}) {
  return (
    <section
      className="kept-words elsewhere"
      aria-label="What another tab keeps"
    >
      <p>{children}</p>
      <Button
        bar
        look="quiet"
        reason={isSaving ? "Saving…" : undefined}
        onClick={onTake}
      >
        Take it over
      </Button>
    </section>
  );
}
