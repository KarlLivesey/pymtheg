// SPDX-License-Identifier: MIT
/** One page of work issues with what Needs attention shows of them all:
 * how many there are of each kind, and a kind's advice when every issue of
 * it says the same. Folded as the issues are given (`workIssues`), keeping
 * only the page; a document counted from its summary is walked only when
 * the page reaches into it. */
import type { WorkIssue, WorkItem } from "./work.js";

export interface WorkKind {
  kind: WorkIssue["kind"];
  /** The issues of this kind given. */
  count: number;
  /** How many there are in all, when the check gave only some of them
   * (plan drift is read a page at a time). */
  kindTotal?: number;
  /** The message every issue of this kind has; absent when they differ. */
  message?: string;
}
export interface WorkPage {
  total: number;
  offset: number;
  items: WorkIssue[];
  nextOffset: number | null;
  /** Every kind given, in the order each first appears. */
  kinds: WorkKind[];
}

export function workPage(
  issues: Iterable<WorkItem>,
  offset: number,
  limit: number,
): WorkPage {
  const kinds = new Map<
    WorkIssue["kind"],
    { count: number; kindTotal: number; message: string | null }
  >();
  const count = (
    kind: WorkIssue["kind"],
    n: number,
    message: string | null,
    kindTotal = 0,
  ) => {
    const found = kinds.get(kind);
    if (!found) kinds.set(kind, { count: n, kindTotal, message });
    else {
      found.count += n;
      found.kindTotal = Math.max(found.kindTotal, kindTotal);
      if (found.message !== message) found.message = null;
    }
  };
  const items: WorkIssue[] = [];
  let total = 0;
  for (const item of issues) {
    // A document counted together: its gaps are walked only when the page
    // reaches into them.
    if ("block" in item) {
      if (total < offset + limit && total + item.count > offset) {
        let at = total;
        for (const issue of item.issues()) {
          if (at >= offset + limit) break;
          if (at >= offset) items.push(issue);
          at++;
        }
      }
      total += item.count;
      for (const kind of item.kinds) count(kind.kind, kind.count, kind.message);
      continue;
    }
    if (total >= offset && total < offset + limit) items.push(item);
    total++;
    count(item.kind, 1, item.message, item.kindTotal);
  }
  return {
    total,
    offset,
    items,
    nextOffset: offset + limit < total ? offset + limit : null,
    kinds: [...kinds].map(([kind, { count, kindTotal, message }]) => ({
      kind,
      count,
      ...(kindTotal > count ? { kindTotal } : {}),
      ...(message !== null ? { message } : {}),
    })),
  };
}
