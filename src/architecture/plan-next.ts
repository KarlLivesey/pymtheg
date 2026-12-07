// SPDX-License-Identifier: MIT
/** What to build next: the open version's records still to build, in an
 * order where a record comes after the records it waits for.
 *
 * A record waits for another still to build when the plan says it needs it:
 * a code connection to it (depends-on, calls, uses-type, imports, extends,
 * implements, tests), a requirement for the records that satisfy it, and a
 * whole for its parts. Records waiting for nothing are ready. Among records
 * free to come next, the version's own order decides. Records in a cycle of
 * waiting (a strongly connected group) cannot be ordered within it: they
 * come last with the records waiting for them, each group after the groups
 * it waits for, and each member names its cycle; a record that only waits
 * for a cycle is not in it. The cycles are listed, never hidden. Progress is the version's own (as status
 * judges it); the list is paged. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { progressContext } from "./plan-progress.js";
import {
  planVersionsSchema,
  type EntryProgressState,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { withPlan } from "./plan-versions-store.js";
import type { PlanLocation } from "./schema.js";

/** Planned connection kinds by which a record waits for its target. */
const waitsForTarget = new Set([
  "depends-on",
  "calls",
  "uses-type",
  "imports",
  "extends",
  "implements",
  "tests",
]);
const bare = (id: string) => id.replace(/^plan:/, "");
const shownCycles = 20;
const shownCycleMembers = 10;

export interface NextItem {
  item: string;
  title: string;
  kind: string;
  group: string;
  state: EntryProgressState;
  /** Waits for nothing still to build. */
  ready: boolean;
  /** The records still to build it waits for, and why. */
  waitsFor: { item: string; title: string; because: string }[];
  location?: PlanLocation;
  parent?: string;
  /** Its planned connections, each saying whether the other record is
   * still to build in this version. */
  connections: { kind: string; to: string; toBuild: boolean }[];
  /** Records in a cycle of waiting cannot be ordered: the cycle. */
  cycle?: string[];
}
export interface PlanNext {
  schema: typeof planVersionsSchema;
  revision: string;
  /** The open version, or null when none is open. */
  version: string | null;
  total: number;
  ready: number;
  items: NextItem[];
  offset: number;
  nextOffset: number | null;
  cycles: string[][];
  cyclesTotal: number;
}
export interface PlanNextInput extends CodeLinkOptions {
  offset?: number;
  limit?: number;
}

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  return withPlan(input, false, (store, plan, code) => {
    const db = store.db;
    const open = table.openVersion(db);
    const empty: PlanNext = {
      schema: planVersionsSchema,
      revision: plan.revision,
      version: open?.id ?? null,
      total: 0,
      ready: 0,
      items: [],
      offset,
      nextOffset: null,
      cycles: [],
      cyclesTotal: 0,
    };
    if (!open) return empty;
    const judge = progressContext(plan.records, code.linksOf, (id) =>
      table.versionEntry(db, open.id, id),
    );
    // The records still to build, in version order.
    const order: { item: string; group: string; state: EntryProgressState }[] =
      [];
    for (const entry of table.versionEntries(db, open.id)) {
      const state = judge.state(entry.item);
      if (state === "planned" || state === "unverified")
        order.push({ item: entry.item, group: entry.group, state });
    }
    const position = new Map(order.map((o, index) => [o.item, index]));
    // Who waits for whom (both still to build), and why.
    const waits = new Map<string, Map<string, string>>(
      order.map((o) => [o.item, new Map()]),
    );
    const wait = (who: string, onWhat: string, because: string) => {
      if (who !== onWhat && position.has(who) && position.has(onWhat))
        if (!waits.get(who)!.has(onWhat)) waits.get(who)!.set(onWhat, because);
    };
    for (const { item } of order) {
      const record = plan.records.record(item);
      if (!record) continue;
      for (const link of record.links) {
        if (!link.target.startsWith("plan:")) continue;
        const target = bare(link.target);
        if (waitsForTarget.has(link.kind)) wait(item, target, link.kind);
        else if (link.kind === "satisfies") wait(target, item, "satisfied by");
      }
      if (record.parent) wait(bare(record.parent), item, "part");
    }
    // Kahn's order, the version's order breaking ties.
    const blocking = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const [who, on] of waits) {
      blocking.set(who, on.size);
      for (const what of on.keys())
        dependents.set(what, [...(dependents.get(what) ?? []), who]);
    }
    const free = order
      .filter((o) => !blocking.get(o.item))
      .map((o) => position.get(o.item)!);
    const placed: string[] = [];
    while (free.length) {
      free.sort((a, b) => a - b);
      const next = order[free.shift()!]!.item;
      placed.push(next);
      for (const who of dependents.get(next) ?? []) {
        const waiting = blocking.get(who)! - 1;
        blocking.set(who, waiting);
        if (!waiting) free.push(position.get(who)!);
      }
    }
    // What is left waits in a cycle, or for one. The cycles are its
    // strongly connected parts with more than one record (Tarjan, without
    // recursion); a record outside them waits, it is not in a cycle.
    const left = order
      .map((o) => o.item)
      .filter((item) => blocking.get(item)! > 0);
    const inLeft = new Set(left);
    const componentOf = new Map<string, number>();
    const components: string[][] = [];
    {
      const index = new Map<string, number>();
      const low = new Map<string, number>();
      const stack: string[] = [];
      const onStack = new Set<string>();
      let counter = 0;
      for (const root of left) {
        if (index.has(root)) continue;
        const frames: { item: string; next: string[]; at: number }[] = [];
        const enter = (item: string) => {
          index.set(item, counter);
          low.set(item, counter++);
          stack.push(item);
          onStack.add(item);
          frames.push({
            item,
            next: [...waits.get(item)!.keys()].filter((w) => inLeft.has(w)),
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
              low.set(
                frame.item,
                Math.min(low.get(frame.item)!, index.get(w)!),
              );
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
    const first = (part: number) => position.get(components[part]![0]!)!;
    const freeParts = components
      .map((_, part) => part)
      .filter((part) => !partWaits[part]!.size);
    const remaining = partWaits.map((w) => w.size);
    const leftOrder: string[] = [];
    while (freeParts.length) {
      freeParts.sort((x, y) => first(x) - first(y));
      const part = freeParts.shift()!;
      leftOrder.push(...components[part]!);
      for (const dependent of partDependents[part]!)
        if (!--remaining[dependent]!) freeParts.push(dependent);
    }
    const cycleOf = new Map<string, string[]>();
    const cycles = components
      .filter((part) => part.length > 1)
      .sort((x, y) => position.get(x[0]!)! - position.get(y[0]!)!);
    for (const part of cycles) for (const item of part) cycleOf.set(item, part);
    const sequence = [...placed, ...leftOrder];
    const title = (item: string) => plan.records.record(item)?.title ?? "";
    const items = sequence.slice(offset, offset + limit).map((item) => {
      const record = plan.records.record(item);
      const waitsFor = [...waits.get(item)!].map(([on, because]) => ({
        item: on,
        title: title(on),
        because,
      }));
      const cycle = cycleOf.get(item);
      const row: NextItem = {
        item,
        title: record?.title ?? "",
        kind: record?.kind ?? "",
        group: order[position.get(item)!]!.group,
        state: order[position.get(item)!]!.state,
        ready: !waitsFor.length,
        waitsFor,
        ...(record?.location ? { location: record.location } : {}),
        ...(record?.parent ? { parent: bare(record.parent) } : {}),
        connections: (record?.links ?? [])
          .filter((l) => l.target.startsWith("plan:"))
          .map((l) => ({
            kind: l.kind,
            to: bare(l.target),
            toBuild: position.has(bare(l.target)),
          })),
        ...(cycle ? { cycle: cycle.slice(0, shownCycleMembers) } : {}),
      };
      return row;
    });
    return {
      ...empty,
      total: sequence.length,
      ready: order.filter((o) => !waits.get(o.item)!.size).length,
      items,
      nextOffset: offset + limit < sequence.length ? offset + limit : null,
      cycles: cycles
        .slice(0, shownCycles)
        .map((c) => c.slice(0, shownCycleMembers)),
      cyclesTotal: cycles.length,
    };
  });
}
