// SPDX-License-Identifier: MIT
import { sortedJson } from "../shared/order.js";
export interface FieldChange {
  path: string;
  before: string;
  after: string;
  truncated: boolean;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
/** Linear structural comparison, bounded presentation. Arrays remain ordered
 * values; object key order is no change, except in the top-level fields
 * named in `ordered`, whose key order is content (a function's `args`). */
export function fieldChanges(
  before: unknown,
  after: unknown,
  limit = 200,
  ordered: readonly string[] = [],
) {
  const orderedPaths = new Set(
    ordered.map(
      (field) => "/" + field.replaceAll("~", "~0").replaceAll("/", "~1"),
    ),
  );
  const changes: FieldChange[] = [];
  let truncated = false;
  const display = (v: unknown) =>
    v === undefined
      ? "Not present"
      : typeof v === "string"
        ? v
        : JSON.stringify(v, null, 2);
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b) return;
    if (changes.length >= limit) {
      truncated = true;
      return;
    }
    if (object(a) && object(b)) {
      const [was, now] = [Object.keys(a), Object.keys(b)];
      if (
        orderedPaths.has(path) &&
        was.length === now.length &&
        was.some((key, i) => key !== now[i]) &&
        was.every((key) => Object.hasOwn(b, key))
      )
        changes.push({
          path: path + " (order)",
          before: was.join(", "),
          after: now.join(", "),
          truncated: false,
        });
      for (const key of new Set([...was, ...now]))
        visit(
          a[key],
          b[key],
          path + "/" + key.replaceAll("~", "~0").replaceAll("/", "~1"),
        );
    } else {
      // Values equal but for object key order are the same field.
      if (sortedJson(a) === sortedJson(b)) return;
      const left = display(a),
        right = display(b);
      if (left === right) return;
      changes.push({
        path: path || "/",
        before: left.slice(0, 6000),
        after: right.slice(0, 6000),
        truncated: left.length > 6000 || right.length > 6000,
      });
    }
  }
  visit(before, after, "");
  return { changes, truncated };
}
export function changedText(before: string, after: string) {
  const left = before.split("\n"),
    right = after.split("\n");
  let prefix = 0,
    suffix = 0;
  while (
    prefix < left.length &&
    prefix < right.length &&
    left[prefix] === right[prefix]
  )
    prefix++;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - suffix - 1] === right[right.length - suffix - 1]
  )
    suffix++;
  const start = Math.max(0, prefix - 2),
    leftEnd = Math.min(left.length, left.length - suffix + 2),
    rightEnd = Math.min(right.length, right.length - suffix + 2);
  const a = left.slice(start, leftEnd).join("\n"),
    b = right.slice(start, rightEnd).join("\n");
  return {
    startLine: start + 1,
    before: a.slice(0, 12000),
    after: b.slice(0, 12000),
    truncated: a.length > 12000 || b.length > 12000,
  };
}
