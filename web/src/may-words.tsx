// SPDX-License-Identifier: MIT
// What is said of calls that may lead to a declaration, the same wherever it
// is said.
import type { MayReason, MayUse } from "../../src/graph/may-use";

const reasons = {
  "target-hint": "with a hint in the code to this one, which is not confirmed",
  "receiver-qualified": "by its name and type, which is not confirmed",
};
export const calls = (n: number) => (n === 1 ? "call" : "calls");
/** "calls of `Shelf.find`, which this answers". */
export const Why = ({ match, of, calls: n }: MayReason) => (
  <>
    {calls(n)}{" "}
    {match === "interface-method" ? (
      <>
        of <code>{of}</code>, which this answers
      </>
    ) : (
      reasons[match]
    )}
  </>
);
/** Those that only share its name. */
export function SameName({
  may: { name, named, atLeast },
  under = "",
  isMore,
}: {
  may: MayUse;
  under?: string;
  /** Others are told of before them. */
  isMore: boolean;
}) {
  const more = isMore ? "more " : "";
  const n = named.calls;
  return (
    <>
      {n.toLocaleString("en")}{" "}
      {atLeast
        ? "calls or more use"
        : `${more}${calls(n)} ${n === 1 ? "uses" : "use"}`}{" "}
      the name <code>{name}</code>
      {under && ` in ${under}`}; what {n === 1 ? "it calls" : "they call"} is
      not known.
    </>
  );
}
