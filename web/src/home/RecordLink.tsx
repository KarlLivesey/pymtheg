// SPDX-License-Identifier: MIT
// A record of the plan as a link to it.
import type { ReactNode } from "react";
import { writeAddress } from "../address";
import { follow } from "../Rail";

export function RecordLink({
  id,
  className,
  onOpen,
  children,
}: {
  id: string;
  className: string;
  onOpen: (record: string) => void;
  children: ReactNode;
}) {
  return (
    <a
      href={writeAddress({ view: "plan", record: id })}
      className={className}
      onClick={(event) => follow(event, () => onOpen(id))}
    >
      {children}
    </a>
  );
}
