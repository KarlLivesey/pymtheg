// SPDX-License-Identifier: MIT
// Things by their names where there can be thousands: how many there are more
// is said, and a press shows them.
import type { ReactNode } from "react";
import { few } from "../../../src/shared/project-sentence";

export interface One {
  id: string;
  title: string;
}
/** The first of them; the others are a press away. */
export function Named({
  all,
  count,
  nameOf = ({ title }) => title,
}: {
  all: readonly One[];
  /** There can be more than are named. */
  count: number;
  nameOf?: (one: One) => ReactNode;
}) {
  const lines = all.map((one) => <li key={one.id}>{nameOf(one)}</li>);
  return (
    <>
      <ul>{lines.slice(0, named)}</ul>
      {count > named && (
        <details>
          <summary>and {few(count - named, "more", "more")}</summary>
          <ul>
            {lines.slice(named)}
            {count > all.length && (
              <li>and {(count - all.length).toLocaleString("en")} others</li>
            )}
          </ul>
        </details>
      )}
    </>
  );
}
/** So many stand there at once. */
const named = 5;
