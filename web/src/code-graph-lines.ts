// SPDX-License-Identifier: MIT
// The lines of a drawing of the code. Where there is room they go straight
// from box to box. On a phone the rows lie close, so a line that passes a row
// goes through the gap between its two boxes, or beside a box that stands
// alone: never behind one it has nothing to do with, and none on another.
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  PHONE_GAPS,
  type Placed,
} from "./code-graph-layout";
import { rounded, type Point } from "./map/map-lines";

const middleOf = ({ x }: Placed) => x + NODE_WIDTH / 2;

/** From box to box, whatever is between them. */
export function straightLine(a: Placed, b: Placed, shift = 0): string {
  const x1 = middleOf(a) + shift,
    x2 = middleOf(b) + shift;
  const down = b.y > a.y;
  const y1 = down ? a.y + NODE_HEIGHT : a.y,
    y2 = down ? b.y : b.y + NODE_HEIGHT;
  const bend = b.y === a.y ? -60 : (y2 - y1) / 2;
  return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
}

/** The lines on a phone, in the order of their ends. */
export function phoneLines(
  boxes: Iterable<Placed>,
  ends: readonly (readonly [from: Placed, to: Placed])[],
): string[] {
  const rows = new Map<number, Placed[]>();
  for (const box of boxes) rows.set(box.y, [...(rows.get(box.y) ?? []), box]);
  const pitch = NODE_HEIGHT + PHONE_GAPS.y;
  const isPassing = ([a, b]: readonly [Placed, Placed]) =>
    Math.abs(a.y - b.y) > pitch;
  const passing = ends.filter(isPassing);
  let nth = 0;
  return ends.map(([a, b]) => {
    if (a.y === b.y) return besideEachOther(a, b);
    // One that goes back up stands beside the one that goes down.
    if (!isPassing([a, b])) return straightLine(a, b, b.y < a.y ? 14 : 0);
    return pastRows(a, b, rows, nth++, passing.length);
  });
}

function besideEachOther(a: Placed, b: Placed): string {
  const toRight = b.x > a.x,
    y = a.y + NODE_HEIGHT / 2 + (toRight ? -9 : 9);
  return `M ${toRight ? a.x + NODE_WIDTH : a.x} ${y} L ${toRight ? b.x : b.x + NODE_WIDTH} ${y}`;
}

/** `nth` of `all` that pass a row: each has its own way in every gap. */
function pastRows(
  a: Placed,
  b: Placed,
  rows: ReadonlyMap<number, readonly Placed[]>,
  nth: number,
  all: number,
): string {
  const down = b.y > a.y,
    pitch = (NODE_HEIGHT + PHONE_GAPS.y) * (down ? 1 : -1);
  const goesRight =
    middleOf(a) === middleOf(b) ? nth % 2 === 0 : middleOf(b) > middleOf(a);
  /** Where it passes the row at `y`. */
  const laneAt = (y: number) => {
    const row = rows.get(y) ?? [];
    const left = Math.min(...row.map(({ x }) => x)),
      right = Math.max(...row.map(({ x }) => x)) + NODE_WIDTH;
    if (row.length > 1) {
      const room = PHONE_GAPS.x - 6;
      const step = all > 1 ? Math.min(6, room / (all - 1)) : 0;
      return (left + right) / 2 + (nth - (all - 1) / 2) * step;
    }
    const out = 10 + ((nth * 6) % 96);
    // One at the side has the free half of the row beside it.
    const centre = centreOf(rows);
    if (right < centre) return right + out;
    if (left > centre) return left - out;
    return goesRight ? right + out : left - out;
  };
  /** Where a line at `lane` meets a box, on its edge. */
  const inset = 16 + ((nth * 7) % 63);
  const meets = ({ x }: Placed, lane: number) =>
    Math.min(x + NODE_WIDTH - inset, Math.max(x + inset, lane));
  /** In the gap after the row at `y`, as it goes. */
  const across = 8 + ((nth * 5) % 20);
  const gapAfter = (y: number) =>
    down ? y + NODE_HEIGHT + across : y - PHONE_GAPS.y + across;
  const lanes: { y: number; x: number }[] = [];
  for (let y = a.y + pitch; down ? y < b.y : y > b.y; y += pitch)
    lanes.push({ y, x: laneAt(y) });
  let at = meets(a, lanes[0]!.x);
  const points: Point[] = [[at, down ? a.y + NODE_HEIGHT : a.y]];
  const goTo = (x: number, gapY: number) => {
    if (x !== at) points.push([at, gapY], [x, gapY]);
    at = x;
  };
  let last = a.y;
  for (const lane of lanes) {
    goTo(lane.x, gapAfter(last));
    last = lane.y;
  }
  goTo(meets(b, at), gapAfter(last));
  points.push([at, down ? b.y : b.y + NODE_HEIGHT]);
  return rounded(points);
}

/** The middle of the drawing: rows of two and boxes alone stand about it. */
function centreOf(rows: ReadonlyMap<number, readonly Placed[]>): number {
  const all = [...rows.values()];
  const pair = all.find((row) => row.length > 1);
  if (pair)
    return (
      (Math.min(...pair.map(({ x }) => x)) +
        Math.max(...pair.map(({ x }) => x)) +
        NODE_WIDTH) /
      2
    );
  return middleOf(all[0]![0]!);
}
