// SPDX-License-Identifier: MIT
/** What to build next: the open version's records still to build, in an
 * order where a record comes after the records it waits for.
 *
 * An explicit depends-on also waits for a prerequisite switched off,
 * carried or dropped in this version. Other connections order live work:
 * code connections (calls, uses-type, imports, extends, implements, tests),
 * a requirement after what satisfies it, and a whole after its parts.
 * Records waiting for nothing are ready. The version's order breaks ties.
 * Records blocked by exclusions or cycles come last, each group after
 * those it waits for. Only members of a cycle name it, never a record
 * waiting behind it. Progress is judged as in status. The list is paged. */
import { createHash } from "node:crypto";
import type { CodeLinkOptions } from "./code-links-types.js";
import { progressContext, statusSettled } from "./plan-progress.js";
import { batchedReads } from "./plan-status.js";
import {
  planVersionsSchema,
  type EntryProgressState,
  type PlanVersionEntry,
} from "./plan-versions.js";
import { chunks } from "./view.js";
import * as table from "./plan-versions-table.js";
import { readPlanAt, withPlan } from "./plan-versions-store.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { PlanLocation } from "./schema.js";
import { bare } from "./plan-records-read.js";
import {
  buildScope,
  waitGraph,
  waitComponents,
  type ExcludedState,
} from "./plan-waits.js";
export { buildScope };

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

export const workKinds = [
  "decide",
  "implement",
  "review",
  "answer",
  "design",
  "evidence",
] as const;
export type WorkKind = (typeof workKinds)[number];

/** Suggested next action only. The progress judge determines completion. */
function workFor(
  kind: string | undefined,
  state: EntryProgressState,
): WorkKind {
  if (state === "unverified" || !kind) return "review";
  if (kind === "decision") return "decide";
  if (statusSettled.has(kind)) return "review";
  if (kind === "question") return "answer";
  if (kind === "evidence") return "evidence";
  if (
    kind === "component" ||
    kind === "data-store" ||
    kind === "event" ||
    kind === "milestone"
  )
    return "design";
  return "implement";
}

export interface NextItem {
  item: string;
  title: string;
  kind: string;
  owner: string;
  work: WorkKind;
  group: string;
  state: EntryProgressState;
  /** No outstanding prerequisites. */
  ready: boolean;
  waitsFor: {
    item: string;
    title: string;
    because: string;
    outOfScope?: ExcludedState;
  }[];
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
  /** The ordered work list, independent of the requested page size. */
  orderDigest?: string;
  /** The open version, or null when none is open. */
  version: string | null;
  total: number;
  ready: number;
  /** Whole open version when the work list is filtered. */
  all?: { total: number; ready: number };
  items: NextItem[];
  offset: number;
  nextOffset: number | null;
  cycles: string[][];
  cyclesTotal: number;
}
export interface PlanNextInput extends CodeLinkOptions {
  offset?: number;
  limit?: number;
  includeOrderDigest?: boolean;
  /** Studio pages a subset of the same order and checks its full digest. */
  readiness?: "ready" | "waiting";
  work?: WorkKind;
  owner?: string;
}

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

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  return withPlan({ ...input, orEmpty: true }, false, (store, _opened, code) =>
    // Every batch is read in one state of the store, the plan and its
    // revision read at its start: a save landing between two batches
    // would judge part of the version under another.
    readPlanAt(store, (plan) => {
      const db = store.db;
      const open = table.openVersion(db);
      const scope = buildScope();
      if (!open) return buildOrder(plan, null, scope, offset, limit);
      // Entries are judged a chunk at a time, their records, satisfiers,
      // parts and code links read together as a status pass reads them
      // (`batchedReads`); the judge is one for the whole version.
      // Record matches while the judge has these facts in memory. Every
      // entry still participates in the wait graph, even across owners.
      const selection =
        input.work || input.owner
          ? { work: input.work, owner: input.owner, matches: new Set<string>() }
          : undefined;
      const reads = batchedReads(plan.records, code);
      let entries = new Map<string, PlanVersionEntry>();
      const judge = progressContext(
        reads.records,
        reads.linksOf,
        (id) => entries.get(id) ?? table.versionEntry(db, open.id, id),
      );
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
          scope.collect(entry, state);
          if (!selection || (state !== "planned" && state !== "unverified"))
            continue;
          const facts = reads.records.record(entry.item);
          if (
            (!selection.owner || facts?.owner === selection.owner) &&
            (!selection.work || workFor(facts?.kind, state) === selection.work)
          )
            selection.matches.add(entry.item);
        }
      }
      return buildOrder(plan, open.id, scope, offset, limit, input, selection);
    }),
  );
}

/** The build order of `order`, the open version's records still to build
 * in version order (as one judging pass over its entries found them): who
 * waits for whom from each record's own connections, read a chunk at a
 * time, then ordered. */
export function buildOrder(
  plan: PlanReading,
  version: string | null,
  scope: ReturnType<typeof buildScope>,
  offset: number,
  limit: number,
  {
    includeOrderDigest,
    readiness,
  }: Pick<PlanNextInput, "includeOrderDigest" | "readiness"> = {},
  selection?: {
    work: WorkKind | undefined;
    owner: string | undefined;
    matches: ReadonlySet<string>;
  },
): PlanNext {
  const empty: PlanNext = {
    schema: planVersionsSchema,
    revision: plan.revision,
    version,
    total: 0,
    ready: 0,
    items: [],
    offset,
    nextOffset: null,
    cycles: [],
    cyclesTotal: 0,
  };
  if (version === null) return empty;
  const { order, excluded } = scope;
  const graph = waitGraph(plan, scope);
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
  // Code edits can swap records across a page boundary without changing
  // the plan revision or how many records are left to build.
  const digest = includeOrderDigest ? createHash("sha256") : null;
  if (digest) {
    digest.update(JSON.stringify(["next", version, plan.revision]) + "\n");
    if (selection)
      digest.update(JSON.stringify([selection.work, selection.owner]) + "\n");
    // A carry can become a drop without changing the revision or work list.
    for (const [item, state] of excluded)
      digest.update(JSON.stringify([item, state]) + "\n");
    for (const item of sequence) {
      const row = order[position.get(item)!]!;
      digest.update(JSON.stringify([item, row.group, row.state]) + "\n");
    }
  }
  // Several rows can wait on the same record. Keep only titles for this
  // page, including those of records already read to display their rows.
  const titles = new Map<string, string>();
  function title(item: string) {
    const known = titles.get(item);
    if (known !== undefined) return known;
    const name = plan.records.record(item)?.title ?? "";
    titles.set(item, name);
    return name;
  }
  // A ready record can follow a long chain of earlier work. Keep the
  // order, but select across the whole queue before taking a page.
  const visible =
    selection || readiness
      ? sequence.filter(
          (item) =>
            (!selection || selection.matches.has(item)) &&
            (!readiness ||
              (waits.get(item)!.size === 0) === (readiness === "ready")),
        )
      : sequence;
  const ready = (ids: string[]) =>
    ids.reduce((n, id) => n + Number(!waits.get(id)!.size), 0);
  const items = visible.slice(offset, offset + limit).map((item) => {
    const record = plan.records.record(item);
    titles.set(item, record?.title ?? "");
    const waitsFor = [...waits.get(item)!].map(([on, because]) => {
      const outOfScope = excluded.get(on);
      return {
        item: on,
        title: title(on),
        because,
        ...(outOfScope ? { outOfScope } : {}),
      };
    });
    const cycle = cycleOf.get(item);
    const state = order[position.get(item)!]!.state;
    const row: NextItem = {
      item,
      title: record?.title ?? "",
      kind: record?.kind ?? "",
      group: order[position.get(item)!]!.group,
      state,
      owner: record?.owner ?? "",
      work: workFor(record?.kind, state),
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
    ...(digest ? { orderDigest: digest.digest("hex") } : {}),
    total: visible.length,
    ready: ready(visible),
    ...(selection || readiness
      ? { all: { total: sequence.length, ready: ready(sequence) } }
      : {}),
    items,
    nextOffset: offset + limit < visible.length ? offset + limit : null,
    cycles: cycles
      .slice(0, shownCycles)
      .map((c) => c.slice(0, shownCycleMembers)),
    cyclesTotal: cycles.length,
  };
}
