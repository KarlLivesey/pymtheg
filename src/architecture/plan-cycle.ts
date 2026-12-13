// SPDX-License-Identifier: MIT
/** A bounded example of a new connection on a cycle of outstanding work. */
import { bare } from "./plan-records-read.js";
import type { PlanRecordInput } from "./plan-records.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { PlanItem } from "./schema.js";
import {
  type buildScope,
  plannedWait,
  waitComponents,
  waitGraph,
} from "./plan-waits.js";

type Wait = NonNullable<ReturnType<typeof plannedWait>>;

/** An input can repeat links the record already had. Only highlight additions. */
export function addedWaits(
  inputs: readonly PlanRecordInput[],
  previous: ReadonlyMap<string, PlanItem>,
) {
  const edges: Wait[] = [];
  for (const { item, connections, parent } of inputs) {
    const old = previous.get(item);
    if (connections?.length) {
      const known = new Set(old?.links.map((l) => l.kind + ":" + l.target));
      for (const { kind, to } of connections) {
        const target = bare(to);
        if (known.has(kind + ":plan:" + target)) continue;
        const edge = plannedWait(item, kind, target);
        if (edge) edges.push(edge);
      }
    }
    if (parent && old?.parent !== "plan:" + bare(parent))
      edges.push(plannedWait(item, "part-of", bare(parent))!);
  }
  return edges;
}

/** Find cyclic additions together, then walk just one component breadth
 * first. Component members in version order need not form a path. */
export function dependencyCycle(
  plan: PlanReading,
  scope: ReturnType<typeof buildScope>,
  edges: Wait[],
) {
  const graph = waitGraph(plan, scope);
  const { waits } = graph;
  const live = edges.filter(
    (e) => waits.get(e.from)?.has(e.to) && waits.has(e.to),
  );
  if (!live.length) return;
  const { componentOf } = waitComponents(
    graph,
    live.map((e) => e.from),
  );
  const edge = live.find(
    (e) => componentOf.get(e.from) === componentOf.get(e.to),
  );
  if (!edge) return;
  const { from, to } = edge;
  const queue = [to];
  const previous = new Map([[to, from]]);
  for (const item of queue) {
    for (const next of waits.get(item)!.keys()) {
      if (previous.has(next) || componentOf.get(next) !== componentOf.get(from))
        continue;
      previous.set(next, item);
      if (next === from) {
        const path = [from];
        for (let at = item; at !== from; at = previous.get(at)!) path.push(at);
        path.push(from);
        const shown = 8;
        return {
          edge,
          path: path.reverse().slice(0, shown),
          omitted: Math.max(0, path.length - shown),
        };
      }
      queue.push(next);
    }
  }
}
