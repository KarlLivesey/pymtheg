// SPDX-License-Identifier: MIT
/** Item detail and the status and answer maps shown alongside planning records. */
import { answersAbout, type AnswerAbout } from "./answers-about.js";
import { readingOf } from "./questions-read.js";
import * as graphStore from "../graph/store.js";
import { functionDesignOf, type FunctionDesign } from "./function-design.js";
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import { progressContext } from "./plan-progress.js";
import { bare, earlierIds, type PlanRecords } from "./plan-records-read.js";
import { contentHash } from "./plan-entity.js";
import { recordHistory } from "./plan-rows.js";
import { withPlan } from "./plan-snapshot.js";
import {
  codeItemStatuses,
  questionAnswers,
  type CodeItemStatus,
} from "./plan-status.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import { readCodeStatuses, type StatusesRead } from "./plan-status-carry.js";
import { codeLinkMark } from "./code-link-changes.js";
import { shownStates } from "./plan-shown-state.js";
import { versionShape } from "./plan-version-shape.js";
import { pageArgument } from "./plan-version-status.js";
import {
  planVersionsSchema,
  PlanVersionError,
  type EntryProgressState,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import type { PlanItem } from "./schema.js";
import { ticketsOf } from "../shared/ticket-names.js";
import { recordOfTicket } from "./tickets.js";
import type { ArchitectureStore } from "./store.js";

export interface PlanItemDetail {
  schema: typeof planVersionsSchema;
  revision: string;
  item: string;
  record: string;
  contentHash: string;
  title: string;
  kind: string;
  owner: string;
  status: string;
  /** Of a decision or a risk that is open: what was answered about it. */
  answered?: AnswerAbout[];
  /** What the item is for (the record's detail text). */
  note: string;
  acceptance: string;
  /** The tickets it names; absent without any. */
  tickets?: string[];
  previousDecision?: PlanItem["previousDecision"];
  functionDesign?: FunctionDesign;
  /** Where the item is meant to live in code, when the plan says. */
  location?: PlanItem["location"];
  /** A question's answer: the settled records (an accepted decision) that
   * satisfy it. Empty while it is open; absent for other kinds. */
  answeredBy?: string[];
  /** Planned connections: this record's links, and records linking to it.
   * part-of is the record's parent (out) and its parts (in). */
  connections: { direction: "out" | "in"; kind: string; target: string }[];
  /**
   * Active code links now; `doc` is the linked declaration's doc comment, to
   * read beside the item's design note (`note`).
   */
  code: {
    id: string;
    state: string;
    identity: string;
    path: string;
    doc?: string;
  }[];
  /** How it stands in the version asked for, as that version lists it; absent
   * where it is not in it, or none was named. */
  inVersion?: { state: EntryProgressState };
  /** One page of the versions that included the item, oldest first, with its
   * state there, and how many there are. */
  versions: {
    version: string;
    /** Absent where it has none. */
    title?: string;
    status: string;
    /** The record's ID there, when it had another (before a rename). */
    item?: string;
    group: string;
    state: EntryProgressState;
    reason?: string;
  }[];
  versionsTotal: number;
  /** The record's latest changes (up to 20), newest first, each with the
   * checkpoint that saved it, and how many there are. */
  changes: {
    checkpoint: string;
    label: string;
    created: string;
    change: string;
  }[];
  changesTotal: number;
  graph: GraphSummary | null;
}
export interface PlanItemDetailInput extends CodeLinkOptions {
  /** Record ID: `R1` or `plan:R1`; else a ticket that one record names. */
  item: string;
  /** Read the record as this version shaped it (default: the current plan). */
  version?: string;
  /** Version history page (default 0 and 100), or its last one. */
  offset?: number | "newest";
  limit?: number;
}
const partOf = (item: PlanItem) => (item.parent ? [item.parent] : []);
/** The shown status of each code item (module, type, function, …): built,
 * planned or unverified from its code links, or superseded. */
export async function planCodeStatuses(input: CodeLinkOptions): Promise<{
  revision: string;
  statuses: Readonly<Record<string, CodeItemStatus>>;
}> {
  return withPlan(input, false, (store, snapshot, code, root) => {
    // Kept while the store and the graph are as they were read: a status
    // pass walks every record's parts, which a large plan pays per read.
    // After a save, carried with the records it can change judged again.
    const read = keptAnswer<StatusesRead>(
      root,
      "code statuses",
      () => {
        // Without the code links' mark, a link written since would not show.
        const mark = codeLinkMark(store.db);
        if (code.graphKey === null || mark === null) return null;
        const state = storeStateKey(root, store);
        return (
          state &&
          `${state}\u0000${code.graphKey}\u0000${snapshot.revision}\u0000${mark}`
        );
      },
      (earlier) => readCodeStatuses(store, snapshot, code, earlier),
    );
    return { revision: read.revision, statuses: read.statuses };
  });
}

/** Every question's answers in the current plan (`questionAnswers`), by
 * `plan:<ID>`: what open work and Studio read, so they agree with the
 * question's status. With `revision`, none (undefined) unless the plan read
 * is that revision's: a save landed since the caller read it. */
export async function planQuestionAnswers(
  input: CodeLinkOptions & { revision?: string },
): Promise<Map<string, string[]> | undefined> {
  return withPlan(input, false, (_store, plan, code) => {
    if (input.revision !== undefined && plan.revision !== input.revision)
      return undefined;
    const progress = progressContext(
      plan.records,
      code.linksOf,
      () => undefined,
    );
    const answers = new Map<string, string[]>();
    // The questions alone, read by kind in plan order.
    for (const record of plan.records.ofKinds(new Set(["question"])))
      answers.set(
        "plan:" + record.id,
        questionAnswers(plan.records, progress, record.id),
      );
    return answers;
  });
}

/** A record's latest changes, for its detail. */
function recordChangesPage(store: ArchitectureStore, id: string) {
  const page = recordHistory(store.db, id, 0, 20);
  return {
    changes: page.items.map(({ checkpoint, label, created, change }) => ({
      checkpoint,
      label,
      created,
      change,
    })),
    changesTotal: page.total,
  };
}

/** One planned item: its note, planned and code connections, and version history. */
export async function planItemDetail(
  input: PlanItemDetailInput,
): Promise<PlanItemDetail> {
  return withPlan(input, false, (store, current, code, root) => {
    const asked = bare(input.item);
    const shaped = input.version
      ? versionShape(store, current, input.version)
      : { version: null, plan: current };
    if (input.version && !shaped.version)
      throw new PlanVersionError(
        "invalid-input",
        `No plan version ${input.version}.`,
      );
    const snapshot = shaped.plan;
    const record =
      snapshot.records.record(asked) ?? recordOfTicket(snapshot.records, asked);
    const id = record?.id ?? asked;
    // Read in a named version, the item's status and answers use that
    // version's entries and baselines, as its status rows do.
    const versionId = shaped.version?.id;
    // Without a name, the open version's where the item is in it.
    const open = versionId ? undefined : table.openVersion(store.db)?.id;
    const readIn =
      versionId ??
      (open && table.versionEntry(store.db, open, id) ? open : undefined);
    const entryOf = (item: string) =>
      readIn ? table.versionEntry(store.db, readIn, item) : undefined;
    if (!record)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${id}${input.version ? ` in version ${input.version}` : ""}.`,
        [id],
      );
    const links = code.linksOf(id);
    const shapes = new Map<string, PlanRecords>();
    const recordsIn = (version: string) => {
      let records = shapes.get(version);
      if (!records)
        shapes.set(
          version,
          (records = versionShape(store, current, version).plan.records),
        );
      return records;
    };
    // The versions it was in under this ID or an earlier one that no other
    // record has now.
    const earlier = earlierIds(snapshot.records, record);
    const history = table.itemHistory(
      store.db,
      [id, ...earlier],
      input.offset === "newest"
        ? "newest"
        : pageArgument(input.offset, 0, Number.MAX_SAFE_INTEGER),
      Math.max(1, pageArgument(input.limit, 100, 1000)),
    );
    const entry = versionId ? entryOf(id) : undefined;
    const answered = versionId
      ? []
      : answersAbout(readingOf(root, snapshot, { store, code }), id);
    const functionDesign = functionDesignOf(record),
      tickets = ticketsOf(record);
    return {
      schema: planVersionsSchema,
      revision: snapshot.revision,
      item: id,
      record: "plan:" + id,
      contentHash: contentHash(record),
      title: record.title,
      kind: record.kind,
      owner: record.owner,
      // In a named version as that has it; else as it is shown everywhere.
      status: versionId
        ? (new Map(
            codeItemStatuses(snapshot.records, code, [record], entryOf),
          ).get(id) ??
          // As it was then, which a clone has no other record of.
          entryOf(id)?.endedAs ??
          record.status)
        : [...shownStates(store.db, snapshot, code, [record])][0]![1].state,
      ...(entry
        ? {
            inVersion: {
              state: progressContext(
                snapshot.records,
                code.linksOf,
                entryOf,
              ).state(entry.item),
            },
          }
        : {}),
      ...(!versionId && answered.length ? { answered } : {}),
      note: record.detail,
      acceptance: record.acceptance,
      ...(tickets.length ? { tickets } : {}),
      ...(record.previousDecision
        ? { previousDecision: record.previousDecision }
        : {}),
      ...(functionDesign ? { functionDesign } : {}),
      ...(record.location ? { location: record.location } : {}),
      ...(record.kind === "question"
        ? {
            // The rule the question's status reads (codeItemStatuses).
            answeredBy: questionAnswers(
              snapshot.records,
              progressContext(snapshot.records, code.linksOf, entryOf),
              id,
              entryOf,
            ),
          }
        : {}),
      connections: [
        ...partOf(record).map((target) => ({
          direction: "out" as const,
          kind: "part-of",
          target,
        })),
        ...record.links.map((l) => ({
          direction: "out" as const,
          kind: l.kind,
          target: l.target,
        })),
        ...snapshot.records.connectionsInto(id).map((c) => ({
          direction: "in" as const,
          kind: c.kind,
          target: c.from,
        })),
      ],
      code: links.map(({ id, state, identity, path, graphId }) => {
        const doc =
          code.graph && graphId
            ? (
                graphStore.getSymbol(code.graph, graphId)?.data as
                  | { doc?: unknown }
                  | undefined
              )?.doc
            : undefined;
        return {
          id,
          state,
          identity,
          path,
          ...(typeof doc === "string" ? { doc } : {}),
        };
      }),
      versions: history.rows.map(({ version, title, status, entry }) => ({
        version,
        ...(title ? { title } : {}),
        status,
        // A version finished before a rename has the record's earlier ID.
        ...(entry.item !== id ? { item: entry.item } : {}),
        group: entry.group,
        // Read with the records as they were in that version (a decision
        // there may be a requirement now), as its status rows are.
        state: progressContext(recordsIn(version), code.linksOf, (item) =>
          table.versionEntry(store.db, version, item),
        ).state(entry.item),
        ...(entry.reason ? { reason: entry.reason } : {}),
      })),
      versionsTotal: history.total,
      ...recordChangesPage(store, id),
      graph: code.summary,
    };
  });
}
