// SPDX-License-Identifier: MIT
// The one button. Quiet for a tool in a bar, secondary by default, primary for
// the one thing a view is for. A control that cannot be used now says why.
import { useState, type ComponentProps } from "react";
import { Reason } from "./Reason";
import "./button.css";

export function Button({
  look = "secondary",
  bar,
  reason,
  className = "",
  ...button
}: ComponentProps<"button"> & {
  look?: "primary" | "secondary" | "quiet";
  /** The lower height of a control in a bar. */
  bar?: boolean;
  /** Why it cannot be used now: it stays reachable, and all a press does is
   * to say so. */
  reason?: string | undefined;
}) {
  const [pressed, setPressed] = useState<HTMLElement | null>(null);
  // It can be used now: later, for another reason, one presses it again.
  if (!reason && pressed) setPressed(null);
  return (
    <>
      <button
        // One that sends a form says so: Enter in a field presses no other.
        type="button"
        {...button}
        {...(reason && {
          "aria-disabled": true,
          "aria-description": reason,
          title: reason,
          onClick: (event) => {
            event.preventDefault();
            setPressed(event.currentTarget);
          },
        })}
        className={`button ${look} ${bar ? "in-bar" : ""} ${className}`.trim()}
      />
      {reason && pressed && (
        <Reason of={pressed} onGone={() => setPressed(null)}>
          {reason}
        </Reason>
      )}
    </>
  );
}
