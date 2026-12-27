// SPDX-License-Identifier: MIT
// The state mark, a small slate: eight shapes, told apart without colour, always with their
// word beside them.
import type { ReactNode } from "react";
import type { Mark, ShownState } from "./state";
import "./state-mark.css";

/** A slate: straight where it hangs, round where the water runs off. */
const slate = "M1 1h12v7.5Q13 13 8.5 13h-3Q1 13 1 8.5z";
const open = "M1.7 1.7h10.6v6.8q0 3.8-3.8 3.8h-3q-3.8 0-3.8-3.8z";
const outline = <path d={open} className="open" />;
const shapes: Record<Mark, ReactNode> = {
  proposed: <path d={open} className="open" strokeDasharray="2.7 1.9" />,
  planned: outline,
  unchecked: (
    <>
      {outline}
      <path d="M1 7h12v1.5Q13 13 8.5 13h-3Q1 13 1 8.5z" />
    </>
  ),
  built: <path d={slate} />,
  accepted: (
    <>
      <path d={slate} />
      <path d="M4 6.9l2.2 2.2 4-4.4" className="tick" />
    </>
  ),
  // It hangs by one nail from its batten.
  drifted: (
    <>
      <path d="M.5 1.2h13" className="open" />
      <path
        d="M0 0h8.6v5.2q0 3-3 3H3q-3 0-3-3z"
        transform="translate(4.6 2.5) rotate(22)"
        className="slipped"
      />
    </>
  ),
  dropped: (
    <>
      {outline}
      <path d="M2.9 10.9l8.6-8.6" className="open" />
    </>
  ),
  waits: (
    <>
      <path d={open} className="waits" />
      <circle cx="7" cy="6.6" r="2.1" className="hole" />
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
        className="slate"
        data-mark={state.mark}
        aria-hidden="true"
      >
        {shapes[state.mark]}
      </svg>
      {children ?? state.word}
    </span>
  );
}
