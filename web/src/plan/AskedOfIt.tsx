// SPDX-License-Identifier: MIT
// The question that stands in place of what to do next with a record: one for
// whoever looks, with the way to answer it, or whom it was put to.
import type { ReactNode } from "react";
import { capital } from "../../../src/shared/project-sentence";
import { writeAddress } from "../address";
import { forWhom } from "../questions/question-words";
import { StateMark } from "../ui/StateMark";
import { waitsForYou } from "../ui/state";

export interface AskedOfIt {
  /** By its ID in the plan. */
  question: string;
  title: string;
  /** Whoever looks is to answer it; else whom it waits for, where that is
   * known. */
  isYours: boolean;
  waitsFor?: string | undefined;
  /** The record cannot be built before it is answered. */
  holdsUp: boolean;
}

export function AskedOfItBox({
  asked: { question, title, isYours, waitsFor, holdsUp },
  isOwn,
  isAwaited,
  children,
}: {
  asked: AskedOfIt;
  /** It is the question's own page: its title stands above. */
  isOwn: boolean;
  /** Its place alone, for what comes. */
  isAwaited: boolean;
  /** What one can do meanwhile. */
  children?: ReactNode;
}) {
  const address = writeAddress({ view: "plan", show: "questions", question });
  return (
    <div
      className={`next-step asked ${isYours ? "waits" : ""} ${isAwaited ? "awaited" : ""}`.trim()}
      role="group"
      aria-label="What to do next"
    >
      {isYours && (
        <StateMark state={waitsForYou}>
          <span className="sr-only">{waitsForYou.word}</span>
        </StateMark>
      )}
      <span>
        {isYours ? (
          <>
            <strong>{isOwn ? "Waits for your answer" : title}</strong>
            {!isOwn && holdsUp && "Waits for your answer"}
          </>
        ) : (
          <>
            {holdsUp
              ? `Waits for ${waitsFor ? forWhom(waitsFor) : "an answer"}: `
              : waitsFor
                ? `${capital(forWhom(waitsFor))} is asked: `
                : "Asked: "}
            <a className="text-link" href={address}>
              {title}
            </a>
          </>
        )}
        {children && <small>{children}</small>}
      </span>
      {isYours && (
        <a className="button primary" href={address}>
          Answer
        </a>
      )}
    </div>
  );
}
