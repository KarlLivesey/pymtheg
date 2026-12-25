// SPDX-License-Identifier: MIT
// A question and its answer: the label above the control, a hint below.
import type { ReactNode } from "react";
import "./field.css";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** The control: an input, a select or a textarea. */
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
