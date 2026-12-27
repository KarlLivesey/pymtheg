// SPDX-License-Identifier: MIT
// What is said beside records of other worktrees. It is asked for once what it
// stands beside is shown, and never waited for.
import { useEffect, useState } from "react";
import type { PlanList } from "../../../src/shared/plan-list";
import type { Remarks } from "../../../src/shared/elsewhere";
import { readUntilAnswered } from "../api";

/** As it was found last, on whatever screen that was. */
let last: Remarks = {};

export function useElsewhere(
  /** Looked at again with every change of it. */
  round: number,
  isShown: boolean,
): Remarks {
  const [remarks, setRemarks] = useState(last);
  useEffect(() => {
    if (!isShown) return;
    const request = new AbortController();
    readUntilAnswered("plan-versions/elsewhere", request.signal)
      .then((answer) => {
        if (!request.signal.aborted) setRemarks((last = answer as Remarks));
      })
      // It is an addition: what is known stays.
      .catch(() => {});
    return () => request.abort();
  }, [round, isShown]);
  return remarks;
}

export const remarkOf = (remarks: Remarks, row: { id: string }) =>
  remarks[row.id.replace(/^plan:/, "")];
/** What can be started, with what looks built elsewhere as the last of it. */
export function builtLast(list: PlanList, remarks: Remarks): PlanList {
  const { items, ready = 0 } = list,
    start = items.slice(0, ready),
    isThere = (row: { id: string }) => !!remarkOf(remarks, row)?.elsewhere;
  return start.some(isThere)
    ? {
        ...list,
        items: [
          ...start.filter((row) => !isThere(row)),
          ...start.filter(isThere),
          ...items.slice(ready),
        ],
      }
    : list;
}
