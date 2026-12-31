// SPDX-License-Identifier: MIT
// A record of the plan as a link to it.
import type { ReactNode } from "react";
import { writeAddress } from "../address";
import { follow } from "../Rail";

export function RecordLink({
  id,
  className,
  onOpen,
  label,
  children,
}: {
  id: string;
  className: string;
  onOpen: (record: string) => void;
  /** Its name as it is read out, where that says more than what is seen. */
  label?: string;
  children: ReactNode;
}) {
  return (
    <a
      href={writeAddress({ view: "plan", record: id })}
      className={className}
      aria-label={label}
      onClick={(event) => follow(event, () => onOpen(id))}
    >
      {children}
    </a>
  );
}
