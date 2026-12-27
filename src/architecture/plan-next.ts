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
import { readingOf } from "./questions-read.js";
import type { ArchitectureStore } from "./store.js";
import type { PlanLocation } from "./schema.js";
import { bare } from "./plan-records-read.js";
import { buildScope, type ExcludedState } from "./plan-waits.js";
import { orderedWork } from "./plan-order.js";
import { waitingFor } from "./plan-waits.js";
import { codeLinkMark } from "./code-link-changes.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import { projectRoot } from "./code-links-store.js";
import { hashParts } from "../shared/identity.js";
import {
  askedElsewhere,
  isBuiltThere,
  othersHave,
  othersWithPlan,
  wordsOf,
  type Elsewhere,
  type OthersHave,
  type PlannedHere,
} from "./other-worktrees.js";
export { readyOrder } from "./plan-order.js";
export { buildScope };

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
  /** What other worktrees have of it (`withOthers`): one that is built there
   * is not to be started here. */
  elsewhere?: Elsewhere[];
  /** Open questions of other worktrees that it cannot be built before. */
  waitsForThere?: string[];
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
  /** What could be started, were it not for other worktrees (`withOthers`). */
  heldThere?: {
    built: { count: number; worktrees: string[] };
    waits: { count: number; questions: string[] };
    /** Those whose plan cannot be read. */
    unread: string[];
  };
}
export interface PlanNextInput extends CodeLinkOptions {
  offset?: number;
  limit?: number;
  includeOrderDigest?: boolean;
  /** Studio pages a subset of the same order and checks its full digest. */
  readiness?: "ready" | "waiting";
  work?: WorkKind;
  owner?: string;
  /** Studio's order, wherever it shows it: what can start first, then the
   * rest as before. One whose code cannot be found is no start. */
  startFirst?: boolean;
  /** With what other worktrees of this machine have of it. */
  withOthers?: boolean;
  now?: Date;
}

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const others = input.withOthers
    ? othersWithPlan(await projectRoot(input.root))
    : [];
  if (!others.length) return orderHere(input);
  // The first read syncs and checks this plan; the one after it need not.
  const have = await othersHave(others, (ids) => planHere(input, ids), {
    now: input.now ?? new Date(),
    signal: input.signal,
  });
  return orderHere(
    {
      ...input,
      noSync: true,
      designLoaded: true,
      ...(input.noSync ? {} : { storedGraph: true }),
    },
    have,
  );
}
/** Which of these records are to build in the open version and what is planned
 * of them, and what is asked in other worktrees. */
const planHere = (input: PlanNextInput, ids: readonly string[]) =>
  withPlan({ ...input, orEmpty: true }, false, (store, plan, code, root) => {
    const open = table.openVersion(store.db),
      outstanding = new Map<string, PlannedHere>();
    if (open && ids.length) {
      const { position } = keptOrder(store, plan, code, root, open.id, input);
      for (const chunk of chunks(ids.filter((id) => position.has(id))))
        for (const [id, { baseline }] of table.entriesOf(
          store.db,
          open.id,
          chunk,
        )) {
          const record = plan.records.record(id);
          if (record)
            outstanding.set(id, {
              words: wordsOf(record),
              ...(baseline ? { baseline } : {}),
            });
        }
    }
    return {
      outstanding,
      asked: askedElsewhere(readingOf(root, plan, { store, code })),
    };
  });

async function orderHere(
  input: PlanNextInput,
  others?: OthersHave,
): Promise<PlanNext> {
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 50;
  return withPlan(
    { ...input, orEmpty: true },
    false,
    (store, plan, code, root) => {
      const db = store.db;
      const open = table.openVersion(db);
      if (!open) return emptyPage(plan, null, offset);
      const work = keptOrder(store, plan, code, root, open.id, input);
      return workPage(plan, open.id, work, offset, limit, input, others);
    },
  );
}

function keptOrder(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  root: string,
  version: string,
  input: PlanNextInput,
) {
  const { db } = store;
  // withPlan holds one read transaction. Entries can change without a
  // revision (disable, carry, replan), so check them in that snapshot
  // once. Check the store files on both sides of the calculation.
  let entriesKey: string | null | undefined;
  const key = () => {
    if (code.graphKey === null) return null;
    const state = storeStateKey(root, store);
    const mark = codeLinkMark(db);
    if (!state || !mark) return null;
    entriesKey ??= table.versionOrderKey(db, version);
    return (
      entriesKey &&
      JSON.stringify([
        state,
        plan.revision,
        version,
        entriesKey,
        mark,
        code.graphKey,
        input.work,
        input.owner,
        !!input.includeOrderDigest,
      ])
    );
  };
  // Keep only the last order per project, never record bodies or pages.
  return keptAnswer(
    root,
    "build order",
    key,
    () => readOrder(db, plan, code, version, input),
    ({ waits }) => {
      let edges = 0;
      for (const row of waits.values()) {
        edges += row.size;
        if (edges > 40_000) return false;
      }
      return true;
    },
  );
}

/** How a long reading gives way to others. */
export interface Pieces {
  /** The entries of a version, in its order. */
  entries: (version: string) => Iterable<PlanVersionEntry>;
  /** Called between two chunks of it. */
  pause: () => void;
  /** Told how each entry stands. */
  judged: (state: EntryProgressState, item: string) => void;
}

function readOrder(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  version: string,
  input: PlanNextInput,
  { entries: entriesOf, pause, judged }: Partial<Pieces> = {},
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
  for (const chunk of chunks(
    entriesOf?.(version) ?? table.versionEntries(db, version),
  )) {
    pause?.();
    // An entry its own state settles is judged without its
    // satisfiers or parts: they are not read ahead for it.
    reads.read(
      chunk.map((entry) => entry.item),
      chunk
        .filter((entry) => !table.settledEntry.has(entry.state))
        .map((entry) => entry.item),
    );
    entries = new Map(chunk.map((entry) => [entry.item, entry]));
    for (const entry of chunk) {
      const state = judge.state(entry.item);
      scope.collect(entry, state);
      judged?.(state, entry.item);
      if (!matches || (state !== "planned" && state !== "unverified")) continue;
      const facts = reads.records.record(entry.item);
      if (
        (!input.owner || facts?.owner === input.owner) &&
        (!input.work || workFor(facts?.kind, state) === input.work)
      )
        matches.add(entry.item);
    }
  }

  const result = orderedWork(plan, scope, pause);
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

/** How many of the records another waits for are told by name. */
const waitsTold = 5;
/** And of the questions one waits for. */
const asksTold = 50;
/** The open version's outstanding work in the order `planBuildOrder` gives
 * it, each with what it waits for: none of it is kept here. */
export function* openWork(
  db: Database,
  plan: PlanReading,
  code: PlanCode,
  reading: Pieces,
): Generator<{
  item: string;
  /** The first of them. */
  waitsFor: string[];
  waits: number;
  /** How many wait for it. */
  awaited: number;
  /** The questions it cannot be built before, also through others it waits
   * for; an open question is its own. */
  asks: string[];
  work: WorkKind;
}> {
  const open = table.openVersion(db);
  if (!open) return;
  const { sequence, waits, order, position } = readOrder(
    db,
    plan,
    code,
    open.id,
    {},
    reading,
  );
  const awaited = new Map<string, number>();
  for (const on of waits.values())
    for (const item of on.keys())
      awaited.set(item, (awaited.get(item) ?? 0) + 1);
  const kinds = new Map(
    sequence.map((item) => [item, plan.records.progressFacts(item)?.kind]),
  );
  // Who a question holds up, as the question itself counts them.
  const heldUp = waitingFor(waits),
    asked = new Map<string, string[]>();
  const isQuestion = (item: string) => kinds.get(item) === "question";
  for (const question of sequence.filter(isQuestion)) {
    asked.set(question, [question]);
    for (const item of heldUp([question])) {
      if (isQuestion(item)) continue;
      const asks = asked.get(item);
      if (!asks) asked.set(item, [question]);
      else if (asks.length < asksTold) asks.push(question);
    }
  }
  for (const item of sequence) {
    const on = waits.get(item)!;
    yield {
      asks: asked.get(item) ?? [],
      awaited: awaited.get(item) ?? 0,
      item,
      waitsFor: [...on.keys()].slice(0, waitsTold),
      waits: on.size,
      work: workFor(kinds.get(item), order[position.get(item)!]!.state),
    };
  }
}

/** What each outstanding record of the open version waits for. */
export function openWaits(db: Database, plan: PlanReading, code: PlanCode) {
  const open = table.openVersion(db);
  return open
    ? readOrder(db, plan, code, open.id, {}).waits
    : new Map<string, Map<string, string>>();
}

/** Overview already judged progress in the same pass as its status. */
export function buildOrder(
  plan: PlanReading,
  version: string,
  scope: ReturnType<typeof buildScope>,
  offset: number,
  limit: number,
): PlanNext {
  return workPage(plan, version, orderedWork(plan, scope), offset, limit, {
    startFirst: true,
  });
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
  { readiness, startFirst }: Pick<PlanNextInput, "readiness" | "startFirst">,
  others?: OthersHave,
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
  /** The questions asked elsewhere that it waits for, if the record that waits
   * there is this one. */
  const asksThere = new Map<string, string[]>();
  for (const [item, asked] of others?.asked ?? []) {
    if (!position.has(item)) continue;
    const record = plan.records.record(item),
      words = record && wordsOf(record),
      same = asked.filter((one) => one.words === words);
    if (same.length)
      asksThere.set(
        item,
        same.map(({ called }) => called),
      );
  }
  const askedThere = (item: string) => asksThere.get(item) ?? [];
  const isFree = (item: string) =>
    !waits.get(item)!.size &&
    !(startFirst && order[position.get(item)!]!.state === "unverified");
  const builtIn = (item: string) =>
    others?.linked.get(item)?.filter(isBuiltThere) ?? [];
  const canStart = (item: string) =>
    isFree(item) && !askedThere(item).length && !builtIn(item).length;
  const inOrder = startFirst
    ? [
        ...sequence.filter(canStart),
        ...sequence.filter((item) => !canStart(item)),
      ]
    : sequence;
  // A ready record can follow a long chain of earlier work. Keep the
  // order, but select across the whole queue before taking a page.
  const visible =
    matches || readiness
      ? inOrder.filter(
          (item) =>
            (!matches || matches.has(item)) &&
            (!readiness || canStart(item) === (readiness === "ready")),
        )
      : inOrder;
  const heldThere = ({
    unread,
  }: OthersHave): NonNullable<PlanNext["heldThere"]> => {
    const free = sequence.filter(isFree),
      built = free.flatMap((item) => {
        const [first] = builtIn(item);
        return first ? [first.worktree] : [];
      }),
      waiting = free.filter(
        (item) => !builtIn(item).length && askedThere(item).length > 0,
      );
    return {
      built: { count: built.length, worktrees: [...new Set(built)].sort() },
      waits: {
        count: waiting.length,
        questions: [...new Set(waiting.flatMap(askedThere))].sort(),
      },
      unread,
    };
  };
  const ready = (ids: string[]) => ids.filter(canStart).length;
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
      ready: canStart(item),
      waitsFor,
      ...(others?.linked.has(item)
        ? { elsewhere: others.linked.get(item)! }
        : {}),
      ...(askedThere(item).length ? { waitsForThere: askedThere(item) } : {}),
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
    ...(orderDigest
      ? {
          // A later page is of the same list only with the same of these.
          orderDigest: others
            ? hashParts(
                orderDigest,
                JSON.stringify([[...others.linked], [...others.asked]]),
              )
            : orderDigest,
        }
      : {}),
    ...(others ? { heldThere: heldThere(others) } : {}),
    total: visible.length,
    ready: ready(visible),
    ...(matches || readiness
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
