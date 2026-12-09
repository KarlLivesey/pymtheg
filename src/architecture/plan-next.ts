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
import type { DatabaseSync as Database } from "node:sqlite";
import type { CodeLinkOptions } from "./code-links-types.js";
import { progressContext } from "./plan-progress.js";
import { batchedReads } from "./plan-status.js";
import {
  planVersionsSchema,
  type EntryProgressState,
  type PlanVersionEntry,
} from "./plan-versions.js";
import { chunks } from "./view.js";
import * as table from "./plan-versions-table.js";
import { planReadHooks, withPlan } from "./plan-versions-store.js";
import { storeActiveRevisionId } from "./store.js";
import type { PlanReading } from "./plan-version-shape.js";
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
/** Entry states that settle an entry without its satisfiers or parts
 * (plan-progress.ts `basis`). */
const settledEntry: ReadonlySet<string> = new Set([
  "dropped",
  "carried",
  "disabled",
  "accepted",
  "built",
]);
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

/**
 * Kahn's order of the nodes `0 … keys.length - 1`: each after the nodes it
 * waits for (`waiting[n]` of them, counted down as they are placed; the
 * nodes in `dependents[n]` wait for `n`), the smallest key first among the
 * nodes free to go. The free nodes are kept in a binary heap, so n nodes
 * cost O(n log n) comparisons (`less`, which a test counts). Nodes left
 * unplaced (`waiting` above 0 after) wait in a cycle or for one.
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

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  return withPlan(input, false, (store, plan, code) => {
    const db = store.db;
    for (;;) {
      // Who is still to build and who waits for whom, read in one state of
      // the store (a save landing between two batches would judge part of
      // the version under another), the revision with them.
      const read = inOneRead(db, () => {
        const seen = dataVersion(db);
        const at: PlanReading = {
          records: plan.records,
          revision: storeActiveRevisionId(store) ?? "",
        };
        const open = table.openVersion(db);
        if (!open) return { seen, at, open: null, order: [], waits: null };
        // Entries are judged a chunk at a time, their records, satisfiers,
        // parts and code links read together as a status pass reads them
        // (`batchedReads`); the judge is one for the whole version.
        const reads = batchedReads(at.records, code);
        let entries = new Map<string, PlanVersionEntry>();
        const judge = progressContext(
          reads.records,
          reads.linksOf,
          (id) => entries.get(id) ?? table.versionEntry(db, open.id, id),
        );
        // The records still to build, in version order.
        const order: ToBuild[] = [];
        for (const chunk of chunks(table.versionEntries(db, open.id))) {
          // An entry its own state settles is judged without its
          // satisfiers or parts: they are not read ahead for it.
          reads.read(
            chunk.map((entry) => entry.item),
            chunk
              .filter((entry) => !settledEntry.has(entry.state))
              .map((entry) => entry.item),
          );
          entries = new Map(chunk.map((entry) => [entry.item, entry]));
          for (const entry of chunk) {
            const state = judge.state(entry.item);
            if (state === "planned" || state === "unverified")
              order.push({ item: entry.item, group: entry.group, state });
          }
        }
        return { seen, at, open: open.id, order, waits: waitsOf(at, order) };
      });
      // Ordered with no read open: a writer is not kept waiting meanwhile.
      planReadHooks.ordering?.();
      if (!read.open || !read.waits)
        return buildOrder(read.at, null, [], offset, limit);
      const ordered = orderOf(read.order, read.waits);
      // The page's records, read in the same state: when another
      // connection saved since, all of it is read again.
      const page = inOneRead(db, () =>
        dataVersion(db) === read.seen
          ? pageOf(
              read.at,
              emptyNext(read.at.revision, read.open, offset),
              read.order,
              read.waits,
              ordered,
              limit,
            )
          : null,
      );
      if (page) return page;
    }
  });
}

/** One record of a version still to build, as its judging pass found it. */
export interface ToBuild {
  item: string;
  group: string;
  state: EntryProgressState;
}

/** The build order of `order`, the open version's records still to build
 * in version order (as one judging pass over its entries found them): who
 * waits for whom from each record's own connections, read a chunk at a
 * time, then ordered. */
export function buildOrder(
  plan: PlanReading,
  version: string | null,
  order: readonly ToBuild[],
  offset: number,
  limit: number,
): PlanNext {
  const empty = emptyNext(plan.revision, version, offset);
  if (version === null) return empty;
  const waits = waitsOf(plan, order);
  return pageOf(plan, empty, order, waits, orderOf(order, waits), limit);
}

function emptyNext(
  revision: string,
  version: string | null,
  offset: number,
): PlanNext {
  return {
    schema: planVersionsSchema,
    revision,
    version,
    total: 0,
    ready: 0,
    items: [],
    offset,
    nextOffset: null,
    cycles: [],
    cyclesTotal: 0,
  };
}

/** Who waits for whom (both still to build), and why: read from each
 * record's own connections, a chunk at a time. */
type Waits = Map<string, Map<string, string>>;
function waitsOf(plan: PlanReading, order: readonly ToBuild[]): Waits {
  const position = new Map(order.map((o, index) => [o.item, index]));
  // Who waits for whom (both still to build), and why.
  const waits = new Map<string, Map<string, string>>(
    order.map((o) => [o.item, new Map()]),
  );
  const wait = (who: string, onWhat: string, because: string) => {
    if (who !== onWhat && position.has(who) && position.has(onWhat))
      if (!waits.get(who)!.has(onWhat)) waits.get(who)!.set(onWhat, because);
  };
  // Each record's own connections (its links, then its parent) from the
  // definition `record` reads, a chunk of records read together, taken
  // in version order: nothing is read whole or held beyond a chunk.
  for (const chunk of chunks(order)) {
    const connections = plan.records.connectionsNear(chunk.map((o) => o.item));
    for (const { item } of chunk)
      for (const { to, kind } of connections.get(item)!) {
        const target = bare(to);
        if (kind === "part-of") wait(target, item, "part");
        else if (waitsForTarget.has(kind)) wait(item, target, kind);
        else if (kind === "satisfies") wait(target, item, "satisfied by");
      }
  }
  return waits;
}

/** The order to build in, from who waits for whom: computed, nothing read. */
interface Ordered {
  sequence: string[];
  cycles: string[][];
  cycleOf: Map<string, string[]>;
}
function orderOf(order: readonly ToBuild[], waits: Waits): Ordered {
  const position = new Map(order.map((o, index) => [o.item, index]));
  // Kahn's order, the version's order breaking ties (by position).
  const waiting = order.map((o) => waits.get(o.item)!.size);
  const dependents = order.map((): number[] => []);
  for (const [who, on] of waits)
    for (const what of on.keys())
      dependents[position.get(what)!]!.push(position.get(who)!);
  const placed = readyOrder(
    order.map((_, index) => index),
    waiting,
    dependents,
  ).map((index) => order[index]!.item);
  // What is left waits in a cycle, or for one. The cycles are its
  // strongly connected parts with more than one record (Tarjan, without
  // recursion); a record outside them waits, it is not in a cycle.
  const left = order
    .map((o) => o.item)
    .filter((_, index) => waiting[index]! > 0);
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
  return { sequence: [...placed, ...leftOrder], cycles, cycleOf };
}

/** One page of the order, with its records read. */
function pageOf(
  plan: PlanReading,
  empty: PlanNext,
  order: readonly ToBuild[],
  waits: Waits,
  { sequence, cycles, cycleOf }: Ordered,
  limit: number,
): PlanNext {
  const { offset } = empty;
  const position = new Map(order.map((o, index) => [o.item, index]));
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
}

/** A count that changes when another connection commits to `db`. */
const dataVersion = (db: Database) =>
  Number(db.prepare("PRAGMA data_version").get()!.data_version);

/** `read()` in one read transaction of `db`, so every statement sees one
 * state of the store (inside one already open, that one). */
function inOneRead<T>(db: Database, read: () => T): T {
  if (db.isTransaction) return read();
  db.exec("BEGIN");
  try {
    return read();
  } finally {
    db.exec("COMMIT");
  }
}
