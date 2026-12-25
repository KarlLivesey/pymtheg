// SPDX-License-Identifier: MIT
// Nothing here yet: says so in a line, and offers the first step.
import type { ReactNode } from "react";
import "./empty.css";

export function Empty({
  title,
  children,
}: {
  title: string;
  /** What to do, and the control that does it. */
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <h2>{title}</h2>
      {children}
    </div>
  );
}
