// SPDX-License-Identifier: MIT
/** The same outstanding prerequisites for build order and change receipts. */
import { bare } from "./plan-records-read.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { EntryProgressState, PlanVersionEntry } from "./plan-versions.js";
import { chunks } from "./view.js";
import { waitsForTarget } from "./waiting-kinds.js";

/** Direction is the order of waiting, which can reverse a recorded link. */
export function plannedWait(item: string, kind: string, target: string) {
  if (kind === "part-of") return { from: target, to: item, because: "part" };
  if (kind === "satisfies")
    return { from: target, to: item, because: "satisfied by" };
  if (waitsForTarget.has(kind))
    return { from: item, to: target, because: kind };
}

export type ExcludedState = "disabled" | "carried" | "dropped";

/** Keep explicit exclusions separate from completed work in both the
 * standalone build order and Overview's single pass over the version. */
export function buildScope() {
  const order: { item: string; group: string; state: EntryProgressState }[] =
    [];
  const excluded = new Map<string, ExcludedState>();
  function collect(
    { item, group }: PlanVersionEntry,
    state: EntryProgressState,
  ) {
    if (state === "planned" || state === "unverified")
      order.push({ item, group, state });
    else if (state === "disabled" || state === "carried" || state === "dropped")
      excluded.set(item, state);
  }
  return { order, excluded, collect };
}

export function waitGraph(
  plan: PlanReading,
  { order, excluded }: ReturnType<typeof buildScope>,
  /** Called between two chunks. */
  pause: () => void = () => {},
) {
  const position = new Map(order.map((o, index) => [o.item, index]));
  // Only an explicit dependency survives taking its target out of scope.
  const waits = new Map<string, Map<string, string>>(
    order.map((o) => [o.item, new Map()]),
  );
  /** A question taken back is never answered: nothing waits for it. */
  const isTakenBack = (item: string) => {
    if (excluded.get(item) !== "dropped") return false;
    const facts = plan.records.progressFacts(item);
    return facts?.kind === "question" && facts.status === "superseded";
  };
  const wait = (who: string, onWhat: string, because: string) => {
    const needs = waits.get(who);
    if (!needs || who === onWhat || needs.has(onWhat)) return;
    if (
      position.has(onWhat) ||
      (because === "depends-on" && excluded.has(onWhat) && !isTakenBack(onWhat))
    )
      needs.set(onWhat, because);
  };
  // Each record's own connections (its links, then its parent) from the
  // definition `record` reads, a chunk of records read together, taken
  // in version order: nothing is read whole or held beyond a chunk.
  for (const chunk of chunks(order)) {
    pause();
    const connections = plan.records.connectionsNear(chunk.map((o) => o.item));
    for (const { item } of chunk)
      for (const { to, kind } of connections.get(item)!) {
        const edge = plannedWait(item, kind, bare(to));
        if (edge) wait(edge.from, edge.to, edge.because);
      }
  }
  return { position, waits };
}

/** What waits for an item, through others too, from what each waits for. */
export function waitingFor(
  waits: ReadonlyMap<string, ReadonlyMap<string, string>>,
) {
  const direct = new Map<string, string[]>();
  for (const [who, on] of waits)
    for (const what of on.keys()) {
      const held = direct.get(what);
      if (held) held.push(who);
      else direct.set(what, [who]);
    }
  return (items: Iterable<string>): Set<string> => {
    const asked = new Set(items),
      found = new Set<string>(),
      next = [...asked];
    for (let item = next.pop(); item !== undefined; item = next.pop())
      for (const who of direct.get(item) ?? [])
        if (!found.has(who) && !asked.has(who)) {
          found.add(who);
          next.push(who);
        }
    return found;
  };
}

/** Iterative Tarjan, restricted to the work reachable from the given roots. */
export function waitComponents(
  { waits, position }: ReturnType<typeof waitGraph>,
  roots: Iterable<string>,
  included?: ReadonlySet<string>,
) {
  const componentOf = new Map<string, number>();
  const components: string[][] = [];
  {
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    let counter = 0;
    for (const root of roots) {
      if (index.has(root)) continue;
      const frames: { item: string; next: string[]; at: number }[] = [];
      const enter = (item: string) => {
        index.set(item, counter);
        low.set(item, counter++);
        stack.push(item);
        onStack.add(item);
        frames.push({
          item,
          next: [...waits.get(item)!.keys()].filter((w) =>
            (included ?? position).has(w),
          ),
          at: 0,
        });
      };
      enter(root);
      while (frames.length) {
        const frame = frames.at(-1)!;
        if (frame.at < frame.next.length) {
          const w = frame.next[frame.at++]!;
          if (!index.has(w)) enter(w);
          else if (onStack.has(w))
            low.set(frame.item, Math.min(low.get(frame.item)!, index.get(w)!));
          continue;
        }
        frames.pop();
        const parent = frames.at(-1);
        if (parent)
          low.set(
            parent.item,
            Math.min(low.get(parent.item)!, low.get(frame.item)!),
          );
        if (low.get(frame.item) === index.get(frame.item)) {
          const part: string[] = [];
          let w: string;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            part.push(w);
            componentOf.set(w, components.length);
          } while (w !== frame.item);
          part.sort((x, y) => position.get(x)! - position.get(y)!);
          components.push(part);
        }
      }
    }
  }
  return { componentOf, components };
}
