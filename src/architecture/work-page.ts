// SPDX-License-Identifier: MIT
/** One page of work issues with what Needs attention shows of them all:
 * how many there are of each kind, and a kind's advice when every issue of
 * it says the same. Folded as the issues are given (`workIssues`), keeping
 * only the page. */
import type { WorkIssue } from "./work.js";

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
  issues: Iterable<WorkIssue>,
  offset: number,
  limit: number,
): WorkPage {
  const kinds = new Map<
    WorkIssue["kind"],
    { count: number; kindTotal: number; message: string | null }
  >();
  const items: WorkIssue[] = [];
  let total = 0;
  for (const issue of issues) {
    if (total >= offset && total < offset + limit) items.push(issue);
    total++;
    const kind = kinds.get(issue.kind);
    if (!kind)
      kinds.set(issue.kind, {
        count: 1,
        kindTotal: issue.kindTotal ?? 0,
        message: issue.message,
      });
    else {
      kind.count++;
      kind.kindTotal = Math.max(kind.kindTotal, issue.kindTotal ?? 0);
      if (kind.message !== issue.message) kind.message = null;
    }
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
