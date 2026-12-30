// SPDX-License-Identifier: MIT
// The ways of the map's lines. The records lie in rows with a gap between
// them; a line runs along these gaps, and from one gap to another only beside
// the rows: none is ever behind a record it has nothing to do with.

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface Line {
  id: string;
  path: string;
  /** Where it ends, at the other record. */
  end: { x: number; y: number };
}
/** What it needs goes by the left, what needs it by the right. */
export type Side = "left" | "right";

export type Point = readonly [x: number, y: number];
const middle = ({ top, bottom }: Box) => (top + bottom) / 2;

/** The rows the records lie in, from above, each as wide as it is. */
export function rowsOf(boxes: Iterable<Box>): Box[] {
  const rows: Box[] = [];
  for (const box of [...boxes].toSorted((a, b) => middle(a) - middle(b))) {
    const row = rows.at(-1);
    if (row && middle(box) < row.bottom) {
      row.left = Math.min(row.left, box.left);
      row.right = Math.max(row.right, box.right);
      row.top = Math.min(row.top, box.top);
      row.bottom = Math.max(row.bottom, box.bottom);
    } else rows.push({ ...box });
  }
  return rows;
}

/** Which of the rows a record lies in. */
export const rowOf = (rows: readonly Box[], box: Box) =>
  rows.findIndex(({ top, bottom }) => {
    const at = middle(box);
    return at >= top && at <= bottom;
  });

export function lineTo(
  rows: readonly Box[],
  from: Box,
  to: { id: string; box: Box },
  side: Side,
): Line {
  const start = rowOf(rows, from),
    end = rowOf(rows, to.box),
    isLeft = side === "left";
  // The gap below a row has its number; the two sides do not run on each
  // other in one.
  const gapY = (gap: number) =>
    gap < 0
      ? rows[0]!.top - (isLeft ? 4 : 8)
      : rows[gap]!.bottom + (isLeft ? 4 : 8);
  const isBelow = end >= start,
    leaves = isBelow ? start : start - 1,
    arrives = end > start ? end - 1 : end;
  const inset = Math.min(24, (from.right - from.left) / 3);
  const x = isLeft ? from.left + inset : from.right - inset,
    endX = (to.box.left + to.box.right) / 2 + (isLeft ? -5 : 5),
    endY = arrives === end ? to.box.bottom : to.box.top;
  const points: Point[] = [
    [x, isBelow ? from.bottom : from.top],
    [x, gapY(leaves)],
  ];
  if (leaves !== arrives) {
    // Up and down beside all the rows by the left, where they begin together;
    // by the right no farther out than the rows it passes.
    const passed = rows.slice(
      Math.min(leaves, arrives) + 1,
      Math.max(leaves, arrives) + 1,
    );
    const lane = isLeft
      ? Math.min(...rows.map(({ left }) => left)) - 9
      : Math.max(...passed.map(({ right }) => right)) + 9;
    points.push([lane, gapY(leaves)], [lane, gapY(arrives)]);
  }
  points.push([endX, gapY(arrives)], [endX, endY]);
  return { id: to.id, path: rounded(points), end: { x: endX, y: endY } };
}

/** A way with its corners rounded. */
export function rounded(points: readonly Point[]): string {
  let path = `M${points[0]!.join()}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [ax, ay] = points[i - 1]!,
      [x, y] = points[i]!,
      [bx, by] = points[i + 1]!;
    const before = Math.hypot(x - ax, y - ay),
      after = Math.hypot(bx - x, by - y),
      r = Math.min(4, before / 2, after / 2);
    if (!r) continue;
    const near = (px: number, py: number, length: number) =>
      `${x + ((px - x) / length) * r},${y + ((py - y) / length) * r}`;
    path += `L${near(ax, ay, before)}Q${x},${y} ${near(bx, by, after)}`;
  }
  return `${path}L${points.at(-1)!.join()}`;
}
