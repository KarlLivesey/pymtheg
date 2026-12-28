// SPDX-License-Identifier: MIT
// A layered layout for one level of the code graph (at most about a hundred
// nodes): cycles are broken in a fixed order, each node goes one row below
// the nodes that depend on it, rows are ordered to reduce crossings, and
// every node gets a fixed-size box, so labels never overlap. The same input
// always gives the same picture.

export interface LayoutEdge {
  from: string;
  to: string;
  weight: number;
}
export interface Placed {
  x: number;
  y: number;
}
export const NODE_WIDTH = 190,
  NODE_HEIGHT = 62;
const WIDE = { gapX: 34, gapY: 70, inRow: 8 };
/** Two beside each other can still be read there. */
const ON_PHONE = { gapX: 24, gapY: 40, inRow: 2 };
const SWEEPS = 6;

export interface Layout {
  positions: Map<string, Placed>;
  width: number;
  height: number;
  /** From one row to the next. */
  pitch: number;
  /** Where lines go down past rows, between two columns of boxes. */
  gutter?: number;
}

export function layout(
  ids: readonly string[],
  edges: readonly LayoutEdge[],
  onPhone = false,
): Layout {
  const { gapX, gapY, inRow } = onPhone ? ON_PHONE : WIDE;
  const known = new Set(ids);
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  const usable = edges.filter(
    (e) => e.from !== e.to && known.has(e.from) && known.has(e.to),
  );
  // Heavier links first, so a cycle is broken at its lightest link.
  for (const e of [...usable].sort(
    (a, b) =>
      b.weight - a.weight ||
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to),
  ))
    out.get(e.from)!.push(e.to);
  // Depth-first order; a link back to a node on the stack is ignored for layering.
  const state = new Map<string, 1 | 2>();
  const forward: [string, string][] = [];
  const visit = (id: string) => {
    state.set(id, 1);
    for (const next of out.get(id)!) {
      const seen = state.get(next);
      if (seen === 1) continue;
      forward.push([id, next]);
      if (!seen) visit(next);
    }
    state.set(id, 2);
  };
  const incoming = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const e of usable) incoming.set(e.to, incoming.get(e.to)! + 1);
  for (const id of [...ids].sort(
    (a, b) => incoming.get(a)! - incoming.get(b)! || a.localeCompare(b),
  ))
    if (!state.has(id)) visit(id);
  // Longest path from the nodes nothing depends on.
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  const parents = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [a, b] of forward) parents.get(b)!.push(a);
  const order = topological(ids, forward);
  for (const id of order)
    for (const parent of parents.get(id)!)
      rank.set(id, Math.max(rank.get(id)!, rank.get(parent)! + 1));
  // Rows, wrapped at `inRow` nodes, in a stable first order.
  let rows: string[][] = [];
  for (const id of order) {
    const r = rank.get(id)!;
    (rows[r] ??= []).push(id);
  }
  // The last box of a wrapped row on a phone leaves the gutter free.
  const besideGutter = new Set<string[]>();
  rows = rows
    .filter((row) => row?.length)
    .flatMap((row) => {
      const parts: string[][] = [];
      for (let i = 0; i < row.length; i += inRow)
        parts.push(row.slice(i, i + inRow));
      const last = parts.at(-1)!;
      if (onPhone && parts.length > 1 && last.length === 1)
        besideGutter.add(last);
      return parts;
    });
  // Barycentre sweeps down and up over all links (both directions).
  const neighbours = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of usable) {
    neighbours.get(e.from)!.push(e.to);
    neighbours.get(e.to)!.push(e.from);
  }
  const position = new Map<string, number>();
  const place = () =>
    rows.forEach((row) =>
      row.forEach((id, i) => position.set(id, i - (row.length - 1) / 2)),
    );
  place();
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const sequence = sweep % 2 ? [...rows].reverse() : rows;
    for (const row of sequence) {
      const centre = new Map(
        row.map((id) => {
          const near = neighbours.get(id)!.filter((n) => !row.includes(n));
          return [
            id,
            near.length
              ? near.reduce((t, n) => t + position.get(n)!, 0) / near.length
              : position.get(id)!,
          ];
        }),
      );
      row.sort((a, b) => centre.get(a)! - centre.get(b)! || a.localeCompare(b));
      row.forEach((id, i) => position.set(id, i - (row.length - 1) / 2));
    }
  }
  const widest = Math.max(1, ...rows.map((row) => row.length));
  const width = widest * (NODE_WIDTH + gapX) + gapX;
  const positions = new Map<string, Placed>();
  rows.forEach((row, r) =>
    row.forEach((id, i) =>
      positions.set(id, {
        x:
          width / 2 +
          (i - (besideGutter.has(row) ? 1 : row.length - 1) / 2) *
            (NODE_WIDTH + gapX) -
          NODE_WIDTH / 2,
        y: gapY / 2 + r * (NODE_HEIGHT + gapY),
      }),
    ),
  );
  return {
    positions,
    width,
    height: rows.length * (NODE_HEIGHT + gapY) + gapY / 2,
    pitch: NODE_HEIGHT + gapY,
    ...(onPhone ? { gutter: width / 2 } : {}),
  };
}

/** The line between two boxes. Past other rows it goes through the gutter,
 * where there is one, and not behind boxes it has nothing to do with. */
export function linePath(
  a: Placed,
  b: Placed,
  { pitch, gutter }: Pick<Layout, "pitch" | "gutter">,
): string {
  const down = b.y > a.y;
  if (gutter !== undefined && Math.abs(b.y - a.y) > pitch) {
    const turn = down ? 12 : -12;
    const [x1, y1, isSide1] = end(a, gutter, down);
    const [x2, y2, isSide2] = end(b, gutter, !down);
    return (
      `M ${x1} ${y1} ` +
      (isSide1 ? `Q ${gutter} ${y1}, ${gutter} ${y1 + turn} ` : "") +
      `L ${gutter} ${isSide2 ? y2 - turn : y2}` +
      (isSide2 ? ` Q ${gutter} ${y2}, ${x2} ${y2}` : "")
    );
  }
  const x1 = a.x + NODE_WIDTH / 2,
    x2 = b.x + NODE_WIDTH / 2;
  const y1 = down ? a.y + NODE_HEIGHT : a.y,
    y2 = down ? b.y : b.y + NODE_HEIGHT;
  const bend = b.y === a.y ? -60 : (y2 - y1) / 2;
  return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
}

/** Where a line through the gutter meets a box: at its side towards the
 * gutter, or at its lower or upper edge where the box stands in it. */
function end(
  { x, y }: Placed,
  gutter: number,
  isBelow: boolean,
): [number, number, boolean] {
  if (x < gutter && x + NODE_WIDTH > gutter)
    return [gutter, isBelow ? y + NODE_HEIGHT : y, false];
  return [x > gutter ? x : x + NODE_WIDTH, y + NODE_HEIGHT / 2, true];
}

/** Kahn's order over an acyclic set of links, ties by the given id order. */
function topological(
  ids: readonly string[],
  links: readonly [string, string][],
): string[] {
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const [a, b] of links) {
    next.get(a)!.push(b);
    indegree.set(b, indegree.get(b)! + 1);
  }
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    order.push(id);
    for (const b of next.get(id)!) {
      indegree.set(b, indegree.get(b)! - 1);
      if (indegree.get(b) === 0) ready.push(b);
    }
  }
  return order;
}
