// SPDX-License-Identifier: MIT
// The one button. Quiet for a tool in a bar, secondary by default, primary for
// the one thing a view is for. A control that cannot be used now says why.
import type { ComponentProps } from "react";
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
  /** Why it cannot be used now: it stays reachable and says so, and does
   * nothing when pressed. */
  reason?: string | undefined;
}) {
  return (
    <button
      // One that sends a form says so: Enter in a field presses no other.
      type="button"
      {...button}
      {...(reason && {
        "aria-disabled": true,
        "aria-description": reason,
        title: reason,
        onClick: (event) => event.preventDefault(),
      })}
      className={`button ${look} ${bar ? "in-bar" : ""} ${className}`.trim()}
    />
  );
}
