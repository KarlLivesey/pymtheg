// SPDX-License-Identifier: MIT
// One quiet line: what was written is kept, and how to go on with it. It
// stands at what it belongs to, or above the list where that is not open.
import { useEffect, useRef, type ReactNode } from "react";
import { focusDocuments } from "../documents/focus-documents";
import { Button } from "../ui/Button";
import { Dots } from "../ui/Dots";
import { Menu, type MenuAction } from "../ui/Menu";
import "./kept-words.css";

export function KeptWords({
  children,
  waits,
  more,
  onGoOn,
  onDiscard,
}: {
  /** What is kept. */
  children: ReactNode;
  /** Why nothing can be done with them now. */
  waits: string | undefined;
  more: MenuAction[];
  onGoOn: () => void;
  onDiscard: () => void;
}) {
  const isPressed = useRef(false);
  useEffect(
    () => () => {
      // The button that was pressed goes with the line.
      if (isPressed.current && document.activeElement === document.body)
        focusDocuments();
    },
    [],
  );
  const press = (act: () => void) => () => {
    isPressed.current = true;
    act();
  };
  return (
    <section className="kept-words" aria-label="What you wrote">
      <p>{children}</p>
      <Button bar reason={waits} onClick={press(onGoOn)}>
        Go on with it
      </Button>
      <Button bar look="quiet" reason={waits} onClick={press(onDiscard)}>
        Discard
      </Button>
      <Menu
        label={<Dots />}
        ariaLabel="More for what you wrote"
        hasArrow={false}
        className="icon-button"
        items={more}
      />
    </section>
  );
}

/** What another tab keeps, open or since closed. It is in nobody's way. */
export function KeptElsewhere({
  children,
  waits,
  onTake,
}: {
  children: ReactNode;
  waits: string | undefined;
  onTake: () => void;
}) {
  return (
    <section
      className="kept-words elsewhere"
      aria-label="What another tab keeps"
    >
      <p>{children}</p>
      <Button bar look="quiet" reason={waits} onClick={onTake}>
        Take it over
      </Button>
    </section>
  );
}
