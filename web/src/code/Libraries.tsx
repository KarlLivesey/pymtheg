// SPDX-License-Identifier: MIT
import { Beside } from "./Columns";
import { counted } from "./tie-words";

/** Names out of libraries that are told. */
const NAMES = 5;

/** What is used of libraries, in one line. */
export function Libraries({
  links,
  calls,
  names = [],
}: {
  links: number;
  calls: number;
  names?: readonly string[];
}) {
  if (!links) return null;
  const all = calls ? counted(calls, "call") : counted(links, "link");
  return (
    <Beside title={`${all} into libraries`}>
      {names.length > 0 && (
        <small>
          {names.slice(0, NAMES).join(", ")}
          {names.length > NAMES && " and more"}
        </small>
      )}
    </Beside>
  );
}
