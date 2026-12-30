// SPDX-License-Identifier: MIT
import type { ReactNode } from "react";
import "./file-ties.css";

/** What stands in a side without a file of its own. */
export function Beside({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="tie-file tie-beside">
      <h4>{title}</h4>
      {children}
    </div>
  );
}
