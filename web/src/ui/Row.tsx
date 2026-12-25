// SPDX-License-Identifier: MIT
// One line of a list: a mark, what it is, a note, and a value on the right.
// With somewhere to go it is a button, else it only tells.
import type { ReactNode } from "react";
import "./row.css";

export function Row({
  mark,
  label,
  note,
  value,
  tone = "",
  onClick,
}: {
  mark?: ReactNode;
  label: ReactNode;
  note?: ReactNode;
  value?: ReactNode;
  tone?: "warn" | "bad" | "" | undefined;
  /** Opens exactly what the row tells of. */
  onClick?: (() => void) | undefined;
}) {
  const content = (
    <>
      {mark}
      <span className="row-text">
        {label}
        {note && <small>{note}</small>}
      </span>
      {value !== undefined && <strong className={tone}>{value}</strong>}
    </>
  );
  return onClick ? (
    <button type="button" className="row" onClick={onClick}>
      {content}
    </button>
  ) : (
    <div className="row">{content}</div>
  );
}
