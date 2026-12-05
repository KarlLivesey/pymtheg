// SPDX-License-Identifier: MIT
// Reads cut by a cycle, remembered with the context they depend on. A read
// that meets a node an outer read is still reading is cut there, and its
// answer is not cached: read again from another outer read, it can differ.
// On a large minified file the same cut subtrees were read again on every
// visit, in every order: three.js's light state, 14 array members each
// written with a dynamic key, made one lookup pass 100 million reads.
//
// A read whose answer is "no producers" only because of such cuts is
// remembered with what it depended on:
// - the outer nodes it was cut on (`cutOn`);
// - every node read below it, and every write-target list it examined up
//   to a position (`visited`, `examined`);
// - the reads below it that the cuts left unsettled (`unsettled`);
// - how many levels below it were read (`reach`).
// It is reused only when exactly the same outer nodes are being read, no
// other node it touched is, none it left unsettled has settled since, and
// the depth limit is not reached. Reading again would then cut at the same
// nodes and give the same answer, so the answer and its cut are reused.
import type ts from "typescript";

/** A write-target list (object-producers-writes.ts), by its positions. */
interface TargetList {
  readonly position: ReadonlyMap<ts.Expression, number>;
}

/** A read in progress. */
interface ReadFrame {
  readonly node: ts.Node;
  readonly depth: number;
  readonly visited: Set<ts.Node>;
  /** Each write-target list examined, up to the furthest position. */
  readonly examined: Map<TargetList, number>;
  readonly cutOn: Set<ts.Node>;
  readonly unsettled: Set<ts.Node>;
  deepest: number;
  depthCut: boolean;
}

/** A read remembered for one context (see the file comment). */
interface ContextRead {
  readonly visited: ReadonlySet<ts.Node>;
  readonly examined: ReadonlyMap<TargetList, number>;
  readonly cutOn: ReadonlySet<ts.Node>;
  readonly unsettled: ReadonlySet<ts.Node>;
  readonly reach: number;
}

/** One program's reads in progress and remembered cut reads. */
export interface CutReads {
  readonly frames: ReadFrame[];
  /** Remembered reads by node, keyed by the outer nodes they were cut on. */
  readonly remembered: WeakMap<ts.Node, Map<string, ContextRead>>;
  /** The outer nodes any remembered read of a node was cut on. */
  readonly outerNodes: WeakMap<ts.Node, Set<ts.Node>>;
  readonly ids: WeakMap<ts.Node, number>;
  nextId: number;
}

export function cutReads(): CutReads {
  return {
    frames: [],
    remembered: new WeakMap(),
    outerNodes: new WeakMap(),
    ids: new WeakMap(),
    nextId: 0,
  };
}

const current = (state: CutReads) => state.frames[state.frames.length - 1];

function keyOf(state: CutReads, nodes: Iterable<ts.Node>): string {
  const ids: number[] = [];
  for (const node of nodes) {
    let id = state.ids.get(node);
    if (id === undefined) state.ids.set(node, (id = state.nextId++));
    ids.push(id);
  }
  return ids.sort((a, b) => a - b).join(",");
}

/** A read of `node` at `depth` was asked for. */
export function noteRead(state: CutReads, node: ts.Node, depth: number) {
  const frame = current(state);
  if (!frame) return;
  frame.visited.add(node);
  if (depth > frame.deepest) frame.deepest = depth;
}

/** A step at `depth` that compares it with the depth limit (`mayWrite`). */
export function noteDepth(state: CutReads, depth: number) {
  const frame = current(state);
  if (frame && depth > frame.deepest) frame.deepest = depth;
}

/** A read was cut because `node` is being read by an outer read. */
export function noteCut(state: CutReads, node: ts.Node) {
  const frame = current(state);
  if (!frame) return;
  frame.visited.add(node);
  frame.cutOn.add(node);
}

/** A read was cut by the depth limit: what it gave depends on the depth. */
export function noteDepthCut(state: CutReads) {
  const frame = current(state);
  if (frame) frame.depthCut = true;
}

/** A write-target list was examined up to `end` (see `reachedBy`). */
export function noteExamined(state: CutReads, list: TargetList, end: number) {
  const frame = current(state);
  if (frame)
    frame.examined.set(list, Math.max(frame.examined.get(list) ?? -1, end));
}

export function openRead(state: CutReads, node: ts.Node, depth: number) {
  state.frames.push({
    node,
    depth,
    visited: new Set(),
    examined: new Map(),
    cutOn: new Set(),
    unsettled: new Set(),
    deepest: depth,
    depthCut: false,
  });
}

/**
 * Ends the innermost read. An unsettled read (no producers, because of a
 * cut) is remembered, and the read around it depends on what it did.
 */
export function closeRead(state: CutReads, settled: boolean): void {
  const frame = state.frames.pop()!;
  if (settled) return;
  // A cut on the node itself is reproduced by reading it again.
  frame.cutOn.delete(frame.node);
  if (!frame.depthCut) {
    const entry: ContextRead = {
      visited: frame.visited,
      examined: frame.examined,
      cutOn: frame.cutOn,
      unsettled: frame.unsettled,
      reach: frame.deepest - frame.depth,
    };
    let byKey = state.remembered.get(frame.node);
    if (!byKey)
      state.remembered.set(
        frame.node,
        (byKey = new Map<string, ContextRead>()),
      );
    byKey.set(keyOf(state, frame.cutOn), entry);
    let outer = state.outerNodes.get(frame.node);
    if (!outer) state.outerNodes.set(frame.node, (outer = new Set<ts.Node>()));
    for (const node of frame.cutOn) outer.add(node);
  }
  const parent = current(state);
  if (!parent) return;
  absorb(parent, frame, frame.depth + (frame.deepest - frame.depth));
  if (frame.depthCut) parent.depthCut = true;
  parent.unsettled.add(frame.node);
}

function absorb(
  parent: ReadFrame,
  read: Omit<ContextRead, "reach">,
  deepest: number,
) {
  for (const node of read.visited) parent.visited.add(node);
  for (const node of read.cutOn) parent.cutOn.add(node);
  for (const [list, end] of read.examined)
    parent.examined.set(list, Math.max(parent.examined.get(list) ?? -1, end));
  for (const node of read.unsettled) parent.unsettled.add(node);
  if (deepest > parent.deepest) parent.deepest = deepest;
}

/**
 * Whether a read of `node` at `depth` would cut at the same outer nodes as
 * a remembered read, and so find no producers again. On a hit the read
 * around it depends on what the remembered read did.
 */
export function rememberedRead(
  state: CutReads,
  node: ts.Node,
  depth: number,
  active: ReadonlySet<ts.Node>,
  settled: (node: ts.Node) => boolean,
  maxDepth: number,
): boolean {
  const byKey = state.remembered.get(node);
  if (!byKey) return false;
  const outer = state.outerNodes.get(node)!;
  const reading: ts.Node[] = [];
  for (const other of active) if (outer.has(other)) reading.push(other);
  const entry = byKey.get(keyOf(state, reading));
  if (!entry || depth + entry.reach >= maxDepth) return false;
  for (const other of active) {
    if (entry.cutOn.has(other)) continue;
    if (entry.visited.has(other)) return false;
    for (const [index, end] of entry.examined) {
      const at = index.position.get(other as ts.Expression);
      if (at !== undefined && at <= end) return false;
    }
  }
  for (const below of entry.unsettled) if (settled(below)) return false;
  const parent = current(state);
  if (parent) {
    parent.visited.add(node);
    absorb(parent, entry, depth + entry.reach);
    parent.unsettled.add(node);
  }
  return true;
}
