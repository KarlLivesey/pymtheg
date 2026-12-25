// SPDX-License-Identifier: MIT
// The state mark: seven shapes, told apart without colour, always with their
// word beside them.
import type { ReactNode } from "react";
import type { Mark, ShownState } from "./state";
import "./state-mark.css";

const ring = <circle cx="7" cy="7" r="5.25" className="ring" />;
const full = <circle cx="7" cy="7" r="6" />;
const shapes: Record<Mark, ReactNode> = {
  proposed: (
    <circle
      cx="7"
      cy="7"
      r="5.25"
      className="ring"
      strokeDasharray="2.4 1.72"
    />
  ),
  planned: ring,
  unchecked: (
    <>
      {ring}
      <path d="M7 1.75a5.25 5.25 0 0 1 0 10.5z" />
    </>
  ),
  built: full,
  accepted: (
    <>
      {full}
      <path d="M4.2 7.2l2 2 3.6-4" className="tick" />
    </>
  ),
  drifted: (
    <>
      <path d="M8.6 1.2A6 6 0 0 1 8.6 12.8L6.9 9l2-3.2z" />
      <path d="M5.6 1.2A6 6 0 0 0 5.6 12.8L3.9 9l2-3.2z" />
    </>
  ),
  dropped: (
    <>
      {ring}
      <path d="M3.3 10.7l7.4-7.4" className="ring" />
    </>
  ),
};

/** The mark and its word; `children` say more in the word's place. */
export function StateMark({
  state,
  children,
}: {
  state: ShownState;
  children?: ReactNode;
}) {
  return (
    <span className={`state-mark ${state.tone}`.trim()}>
      <svg
        viewBox="0 0 14 14"
        width="14"
        height="14"
        data-mark={state.mark}
        aria-hidden="true"
      >
        {shapes[state.mark]}
      </svg>
      {children ?? state.word}
    </span>
  );
}
