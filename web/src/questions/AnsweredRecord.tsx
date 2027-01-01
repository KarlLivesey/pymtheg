// SPDX-License-Identifier: MIT
// What was answered about a decision or a risk that is still open, and what the
// plan says: one below the other, as they need not say the same, and nobody
// judges that here. What is accepted is the plan's own words, so they stand
// right before the press, whole.
import type { ReactNode } from "react";
import {
  answeredWords,
  type AnsweredAbout,
} from "../../../src/shared/answered-line";
import { SaveButton } from "../SaveButton";
import "./questions.css";

export function AnsweredRecord({
  answered,
  you,
  title,
  note,
  isAccepting,
  waits,
  onAccept,
  children,
}: {
  answered: AnsweredAbout;
  /** Whoever looks, by name. */
  you: string | null;
  title: string;
  /** What it says besides, where that does not stand right below. */
  note?: string;
  isAccepting: boolean;
  /** Why nothing can be kept now. */
  waits?: string | undefined;
  onAccept: () => void;
  /** The way to change it. */
  children: ReactNode;
}) {
  return (
    <>
      <p>{answeredWords(answered, you)}</p>
      <p>
        The plan says: “{title}”{/[.?!…]$/.test(title) ? "" : "."}
      </p>
      {note && <blockquote>{note}</blockquote>}
      <p className="accept-answered-do">
        <SaveButton
          reason={isAccepting ? "It is being accepted" : waits}
          onClick={onAccept}
        >
          Accept what the plan says
        </SaveButton>
        {children}
      </p>
    </>
  );
}
