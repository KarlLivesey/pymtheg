// SPDX-License-Identifier: MIT
// A part of a screen with its name. Never inside another panel.
import type { ReactNode } from "react";
import "./panel.css";

export function Panel({
  label,
  title = label,
  note,
  children,
}: {
  /** Its name for assistive technology, and its title unless one is given. */
  label: string;
  title?: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className="panel" aria-label={label}>
      <h2>
        {title}
        {note && <span>{note}</span>}
      </h2>
      {children}
    </article>
  );
}
