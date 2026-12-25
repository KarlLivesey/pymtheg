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
import type { DatabaseSync as Database } from "node:sqlite";
import type { PlanCode } from "./plan-code.js";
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
import { withPlan } from "./plan-versions-store.js";
import type { PlanReading } from "./plan-version-shape.js";
import type { ArchitectureStore } from "./store.js";
import type { PlanItem, PlanLocation } from "./schema.js";
import { bare } from "./plan-records-read.js";
import { buildScope, type ExcludedState } from "./plan-waits.js";
import { orderedWork } from "./plan-order.js";
import { codeLinkMark } from "./code-link-changes.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
export { readyOrder } from "./plan-order.js";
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
  /** Only the records it keeps, chosen from the finished order. */
  keep?: (
    record: Pick<PlanItem, "id" | "title" | "kind" | "owner" | "detail">,
  ) => boolean;
}

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  return withPlan(
    { ...input, orEmpty: true },
    false,
    (store, plan, code, root) => {
      const db = store.db;
      const open = table.openVersion(db);
      if (!open) return emptyPage(plan, null, offset);
      const key = () =>
        versionKey(db, root, store, plan, code, open.id, [
          input.work,
          input.owner,
          !!input.includeOrderDigest,
        ]);
      // Keep only the last order per project, never record bodies or pages.
      const work = keptAnswer(
        root,
        "build order",
        key,
        () => readOrder(db, plan, code, open.id, input),
        ({ waits }) => {
          let edges = 0;
          for (const row of waits.values()) {
            edges += row.size;
            if (edges > 40_000) return false;
          }
          return true;
        },
      );
      return workPage(plan, open.id, work, offset, limit, input);
    },
  );
}

/** What an answer about a version is kept under: withPlan holds one read
 * transaction, but entries can change without a revision (disable, carry,
 * replan), and the store files are checked on both sides. */
function versionKey(
  db: Database,
  root: string,
  store: Parameters<typeof storeStateKey>[1],
  plan: PlanReading,
  code: PlanCode,
  version: string,
  asked: unknown[] = [],
): string | null {
  if (code.graphKey === null) return null;
  const state = storeStateKey(root, store);
  const mark = codeLinkMark(db);
  if (!state || !mark) return null;
  const entries = table.versionOrderKey(db, version);
  return (
    entries &&
    JSON.stringify([
      state,
      plan.revision,
      version,
      entries,
      mark,
      code.graphKey,
      ...asked,
    ])
  );
}

type States = Readonly<Record<string, EntryProgressState>>;
export interface VersionStates {
  open: States;
  finished: States;
}
/** The one rule for the state a record is shown with: as the open version
 * judges it now, else what its code (or its answer) says, else how the last
 * finished version it was in ended; undefined for what it recorded. */
export function shownRecordState(
  id: string,
  { open, finished }: VersionStates,
  code: Readonly<Record<string, string>>,
): string | undefined {
  for (const states of [open, code, finished])
    if (Object.hasOwn(states, id)) return states[id];
  return undefined;
}

/** How the records stand by the versions of the plan, in the caller's
 * reading of it; kept while nothing it was read from has changed. */
export function versionStates(
  root: string,
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
): VersionStates {
  const db = store.db;
  const version = table.chooseVersion(db);
  if (!version) return { open: {}, finished: {} };
  return keptAnswer(
    root,
    "version states",
    () => versionKey(db, root, store, plan, code, version.id),
    () => {
      const finished = table.finishedStates(db);
      const open = Object.create(null) as Record<string, EntryProgressState>;
      if (version.status !== "open") return { open, finished };
      const reads = batchedReads(plan.records, code);
      let entries = new Map<string, PlanVersionEntry>();
      const judge = progressContext(
        reads.records,
        reads.linksOf,
        (id) => entries.get(id) ?? table.versionEntry(db, version.id, id),
      );
      for (const chunk of chunks(table.versionEntries(db, version.id))) {
        reads.read(
          chunk.map((entry) => entry.item),
          chunk
            .filter((entry) => !settledEntry.has(entry.state))
            .map((entry) => entry.item),
        );
        entries = new Map(chunk.map((entry) => [entry.item, entry]));
        for (const { item } of chunk) open[item] = judge.state(item);
      }
      return { open, finished };
    },
  );
}

/** `versionStates` of the plan as it is now. */
export const planVersionStates = (
  input: CodeLinkOptions,
): Promise<VersionStates> =>
  withPlan({ ...input, orEmpty: true }, false, (store, plan, code, root) =>
    versionStates(root, store, plan, code),
  );

function readOrder(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  version: string,
  input: PlanNextInput,
) {
  const scope = buildScope();
  // Entries are judged a chunk at a time, their records, satisfiers,
  // parts and code links read together as a status pass reads them
  // (`batchedReads`); the judge is one for the whole version.
  // Record matches while the judge has these facts in memory. Every
  // entry still participates in the wait graph, even across owners.
  const matches = input.work || input.owner ? new Set<string>() : undefined;
  const reads = batchedReads(plan.records, code);
  let entries = new Map<string, PlanVersionEntry>();
  const judge = progressContext(
    reads.records,
    reads.linksOf,
    (id) => entries.get(id) ?? table.versionEntry(db, version, id),
  );
  for (const chunk of chunks(table.versionEntries(db, version))) {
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
      if (!matches || (state !== "planned" && state !== "unverified")) continue;
      const facts = reads.records.record(entry.item);
      if (
        (!input.owner || facts?.owner === input.owner) &&
        (!input.work || workFor(facts?.kind, state) === input.work)
      )
        matches.add(entry.item);
    }
  }

  const result = orderedWork(plan, scope);
  const { order, position, excluded, sequence } = result;
  // Code edits can swap records across a page boundary without changing
  // the plan revision or how many records are left to build.
  const digest = input.includeOrderDigest ? createHash("sha256") : null;
  if (digest) {
    digest.update(JSON.stringify(["next", version, plan.revision]) + "\n");
    if (matches)
      digest.update(JSON.stringify([input.work, input.owner]) + "\n");
    // A carry can become a drop without changing the revision or work list.
    for (const [item, state] of excluded)
      digest.update(JSON.stringify([item, state]) + "\n");
    for (const item of sequence) {
      const row = order[position.get(item)!]!;
      digest.update(JSON.stringify([item, row.group, row.state]) + "\n");
    }
  }
  return { ...result, matches, orderDigest: digest?.digest("hex") };
}

/** Overview already judged progress in the same pass as its status. */
export function buildOrder(
  plan: PlanReading,
  version: string,
  scope: ReturnType<typeof buildScope>,
  offset: number,
  limit: number,
): PlanNext {
  return workPage(plan, version, orderedWork(plan, scope), offset, limit, {});
}

function emptyPage(
  plan: PlanReading,
  version: string | null,
  offset: number,
): PlanNext {
  return {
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
}

// Read only the visible rows and their prerequisites from this snapshot.
// Arrays returned to a caller never alias the retained order.
function workPage(
  plan: PlanReading,
  version: string,
  work: ReturnType<typeof orderedWork> & {
    matches?: ReadonlySet<string> | undefined;
    orderDigest?: string | undefined;
  },
  offset: number,
  limit: number,
  { readiness, keep }: Pick<PlanNextInput, "readiness" | "keep">,
): PlanNext {
  const {
    order,
    excluded,
    position,
    waits,
    sequence,
    cycles,
    cycleOf,
    matches,
    orderDigest,
  } = work;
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
  const kept = (item: string) => {
    const record = plan.records.record(item);
    return !!record && keep!(record);
  };
  // A ready record can follow a long chain of earlier work. Keep the
  // order, but select across the whole queue before taking a page.
  const visible =
    matches || readiness || keep
      ? sequence.filter(
          (item) =>
            (!matches || matches.has(item)) &&
            (!keep || kept(item)) &&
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
    ...emptyPage(plan, version, offset),
    ...(orderDigest ? { orderDigest } : {}),
    total: visible.length,
    ready: ready(visible),
    ...(matches || readiness || keep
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
