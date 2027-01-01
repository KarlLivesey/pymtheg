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
import { stateInVersion } from "./plan-shown-state.js";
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
import { readingOf, type Reading } from "./questions-read.js";
import type { ArchitectureStore } from "./store.js";
import type { PlanLocation } from "./schema.js";
import { answersAbout, type AnswerAbout } from "./answers-about.js";
import { bare } from "./plan-records-read.js";
import { buildScope, type ExcludedState } from "./plan-waits.js";
import { orderedWork } from "./plan-order.js";
import { waitingFor } from "./plan-waits.js";
import { codeLinkMark } from "./code-link-changes.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import { projectRoot } from "./code-links-store.js";
import type { Elsewhere } from "../shared/elsewhere.js";
import type { OtherCheckout } from "../shared/git-folders.js";
import { hashParts } from "../shared/identity.js";
import {
  askedElsewhere,
  askedAbout,
  looksBuilt,
  othersHave,
  othersWithPlan,
  type OthersHave,
  type OwnPlan,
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
  /** How the record is shown everywhere, where that is another word. */
  status?: string;
  /** No outstanding prerequisites. */
  ready: boolean;
  waitsFor: {
    item: string;
    title: string;
    because: string;
    outOfScope?: ExcludedState;
    /** It is open and was answered: its own row, or its item, says what. */
    answered?: true;
  }[];
  location?: PlanLocation;
  parent?: string;
  /** Its planned connections, each saying whether the other record is
   * still to build in this version. */
  connections: { kind: string; to: string; toBuild: boolean }[];
  /** Of a decision or a risk: what was answered about it. */
  answered?: AnswerAbout[];
  /** Records in a cycle of waiting cannot be ordered: the cycle. */
  cycle?: string[];
  /** Other worktrees where it looks built (`withOthers`): to look at before
   * it is built here, and no more than that. */
  elsewhere?: Elsewhere[];
  /** Questions that were asked about it in other worktrees and wait. */
  askedThere?: string[];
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
  /** With `withOthers`: how many that are ready look built in other worktrees,
   * and which of those cannot be read. */
  elsewhere?: { count: number; worktrees: string[]; unread: string[] };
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
  /** With what was answered about decisions that are open. */
  withAnswers?: boolean;
}

export async function planBuildOrder(input: PlanNextInput): Promise<PlanNext> {
  const others = input.withOthers
    ? await othersWithPlan(await projectRoot(input.root))
    : [];
  if (!others.length) return orderHere(input);
  // The first read syncs and checks this plan; the one after it need not.
  const have = await othersHave(
    others,
    await planHere(input, others),
    input.signal,
  );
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
/** Which records are to build in the open version, and what is asked in other
 * worktrees. */
const planHere = (input: PlanNextInput, others: readonly OtherCheckout[]) =>
  withPlan(
    { ...input, orEmpty: true },
    false,
    (store, plan, code, root): OwnPlan => {
      const open = table.openVersion(store.db)?.id;
      return {
        outstanding:
          open === undefined
            ? new Set<string>()
            : keptOrder(store, plan, code, root, open, input).position,
        asked: askedElsewhere(readingOf(root, plan, { store, code }, others)),
      };
    },
  );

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
      return workPage(
        plan,
        open.id,
        work,
        offset,
        limit,
        input,
        input.withAnswers
          ? () => readingOf(root, plan, { store, code })
          : undefined,
        others && { have: others, code },
      );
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
  // Read together, as one by one they cost a fifth of a first reading.
  const kinds = new Map<string, string | undefined>();
  for (const chunk of chunks(sequence)) {
    reading.pause();
    const near = plan.records.near(chunk, []);
    for (const item of chunk) kinds.set(item, near.progressFacts(item)?.kind);
  }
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

/** The build order with the `marked` that can be started, and all that waits
 * for them, behind the rest: each part in its order, so that nothing comes
 * before what it waits for. */
function markedLast(
  sequence: readonly string[],
  waits: ReadonlyMap<string, ReadonlyMap<string, string>>,
  isMarked: (item: string) => boolean,
): readonly string[] {
  const behind = new Set(sequence.filter(isMarked));
  // Once is not enough where some wait for each other: one of them can stand
  // before the one that waits for a marked one.
  for (let before = 0; before < behind.size; ) {
    before = behind.size;
    for (const item of sequence)
      if ([...waits.get(item)!.keys()].some((on) => behind.has(on)))
        behind.add(item);
  }
  return behind.size
    ? [
        ...sequence.filter((item) => !behind.has(item)),
        ...sequence.filter((item) => behind.has(item)),
      ]
    : sequence;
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
  /** To tell what was answered about what is open. */
  asRead?: () => Reading,
  there?: { have: OthersHave; code: PlanCode },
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
  // Several rows can wait for the same decision.
  const answers = new Map<string, AnswerAbout[]>(),
    questionsRead = asRead?.();
  const answersTo = (item: string) => {
    if (!questionsRead) return [];
    const found = answers.get(item) ?? answersAbout(questionsRead, item);
    answers.set(item, found);
    return found;
  };
  const canStart = (item: string) =>
    !waits.get(item)!.size &&
    !(startFirst && order[position.get(item)!]!.state === "unverified");
  // What looks built elsewhere, of all that is left to build here.
  const elsewhere = new Map<string, Elsewhere[]>();
  for (const item of there?.have.built.keys() ?? []) {
    const record = position.has(item) && plan.records.record(item),
      some = record ? looksBuilt(there!.have, record, there!.code) : [];
    if (some.length) elsewhere.set(item, some);
  }
  // It is the last of what can be started.
  const startable = sequence.filter(canStart),
    ready = [
      ...startable.filter((item) => !elsewhere.has(item)),
      ...startable.filter((item) => elsewhere.has(item)),
    ];
  const inOrder =
    readiness === "ready"
      ? ready
      : startFirst
        ? [...ready, ...sequence.filter((item) => !canStart(item))]
        : markedLast(
            sequence,
            waits,
            (item) => canStart(item) && elsewhere.has(item),
          );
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
  const alsoThere = [...elsewhere].filter(([item]) => canStart(item));
  const items = visible.slice(offset, offset + limit).map((item) => {
    const record = plan.records.record(item);
    titles.set(item, record?.title ?? "");
    const waitsFor = [...waits.get(item)!].map(([on, because]) => {
      const outOfScope = excluded.get(on);
      return {
        item: on,
        title: title(on),
        because,
        ...(outOfScope
          ? { outOfScope }
          : answersTo(on).length
            ? { answered: true as const }
            : {}),
      };
    });
    const cycle = cycleOf.get(item);
    const askedThere = there && record ? askedAbout(there.have, record) : [];
    const state = order[position.get(item)!]!.state,
      answered = answersTo(item),
      status = record ? stateInVersion(record, state) : state;
    const row: NextItem = {
      item,
      title: record?.title ?? "",
      kind: record?.kind ?? "",
      group: order[position.get(item)!]!.group,
      state,
      ...(status === state ? {} : { status }),
      owner: record?.owner ?? "",
      work: workFor(record?.kind, state),
      ready: canStart(item),
      waitsFor,
      ...(answered.length ? { answered } : {}),
      ...(elsewhere.has(item) ? { elsewhere: elsewhere.get(item)! } : {}),
      ...(askedThere.length ? { askedThere } : {}),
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
          orderDigest: elsewhere.size
            ? hashParts(orderDigest, JSON.stringify([...elsewhere.keys()]))
            : orderDigest,
        }
      : {}),
    ...(there
      ? {
          elsewhere: {
            count: alsoThere.length,
            worktrees: [
              ...new Set(
                alsoThere.flatMap(([, some]) =>
                  some.map(({ worktree }) => worktree),
                ),
              ),
            ].sort(),
            unread: there.have.unread,
          },
        }
      : {}),
    total: visible.length,
    ready: visible.filter(canStart).length,
    ...(matches || readiness
      ? { all: { total: sequence.length, ready: startable.length } }
      : {}),
    items,
    nextOffset: offset + limit < visible.length ? offset + limit : null,
    cycles: cycles
      .slice(0, shownCycles)
      .map((c) => c.slice(0, shownCycleMembers)),
    cyclesTotal: cycles.length,
  };
}
