// SPDX-License-Identifier: MIT
/** Order the outstanding work once, independently of filters and pages. */
import type { PlanReading } from "./plan-version-shape.js";
import { waitGraph, waitComponents, type buildScope } from "./plan-waits.js";

/**
 * Kahn's order of the nodes `0 … keys.length - 1`: each after the nodes it
 * waits for (`waiting[n]` of them, counted down as they are placed; the
 * nodes in `dependents[n]` wait for `n`), the smallest key first among the
 * nodes free to go. The free nodes are kept in a binary heap, so n nodes
 * cost O(n log n) comparisons (`less`, which a test counts). Nodes left
 * unplaced (`waiting` above 0 after) wait on a cycle or an excluded record.
 */
export function readyOrder(
  keys: readonly number[],
  waiting: number[],
  dependents: readonly (readonly number[])[],
  less: (a: number, b: number) => boolean = (a, b) => a < b,
): number[] {
  const heap: number[] = [];
  const before = (i: number, j: number) =>
    less(keys[heap[i]!]!, keys[heap[j]!]!);
  const swap = (i: number, j: number) => {
    [heap[i], heap[j]] = [heap[j]!, heap[i]!];
  };
  const push = (node: number) => {
    heap.push(node);
    for (let i = heap.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (!before(i, parent)) break;
      swap(i, parent);
      i = parent;
    }
  };
  const pop = () => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1,
          r = l + 1;
        let least = i;
        if (l < heap.length && before(l, least)) least = l;
        if (r < heap.length && before(r, least)) least = r;
        if (least === i) break;
        swap(i, least);
        i = least;
      }
    }
    return top;
  };
  keys.forEach((_, node) => {
    if (!waiting[node]) push(node);
  });
  const placed: number[] = [];
  while (heap.length) {
    const node = pop();
    placed.push(node);
    for (const dependent of dependents[node]!)
      if (!--waiting[dependent]!) push(dependent);
  }
  return placed;
}

export function orderedWork(
  plan: PlanReading,
  scope: ReturnType<typeof buildScope>,
  pause?: () => void,
) {
  const { order, excluded } = scope;
  const graph = waitGraph(plan, scope, pause);
  pause?.();
  const { position, waits } = graph;
  // Kahn's order, the version's order breaking ties (by position).
  const waiting = order.map((o) => waits.get(o.item)!.size);
  const dependents = order.map((): number[] => []);
  for (const [who, on] of waits)
    for (const what of on.keys()) {
      // An excluded prerequisite cannot be placed or release its dependants.
      const at = position.get(what);
      if (at !== undefined) dependents[at]!.push(position.get(who)!);
    }
  const placed = readyOrder(
    order.map((_, index) => index),
    waiting,
    dependents,
  ).map((index) => order[index]!.item);
  // What is left waits on an exclusion or a cycle. The cycles are its
  // strongly connected parts with more than one record (Tarjan, without
  // recursion); a record outside them waits, it is not in a cycle.
  const left = order
    .map((o) => o.item)
    .filter((_, index) => waiting[index]! > 0);
  const inLeft = new Set(left);
  const { componentOf, components } = waitComponents(graph, left, inLeft);
  // The parts in an order where each comes after the parts it waits for,
  // the first record's plan position breaking ties.
  const partWaits = components.map(() => new Set<number>());
  const partDependents = components.map(() => new Set<number>());
  for (const who of left)
    for (const on of waits.get(who)!.keys())
      if (inLeft.has(on) && componentOf.get(on) !== componentOf.get(who)) {
        partWaits[componentOf.get(who)!]!.add(componentOf.get(on)!);
        partDependents[componentOf.get(on)!]!.add(componentOf.get(who)!);
      }
  const leftOrder = readyOrder(
    components.map((part) => position.get(part[0]!)!),
    partWaits.map((w) => w.size),
    partDependents.map((d) => [...d]),
  ).flatMap((part) => components[part]!);
  const cycleOf = new Map<string, string[]>();
  const cycles = components
    .filter((part) => part.length > 1)
    .sort((x, y) => position.get(x[0]!)! - position.get(y[0]!)!);
  for (const part of cycles) for (const item of part) cycleOf.set(item, part);
  const sequence = [...placed, ...leftOrder];
  return { order, excluded, position, waits, sequence, cycles, cycleOf };
}
