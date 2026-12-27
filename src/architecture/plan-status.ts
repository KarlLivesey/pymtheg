// SPDX-License-Identifier: MIT
/** One source of truth for whether planned code exists: its code links.
 *
 * A record of a code kind (module, type, function, …) does not claim
 * progress in its own status. It keeps a design status (proposed, accepted
 * or superseded); whether it is built is read from its code links with the
 * same rules as plan versions (`plan-progress.ts`), outside any version.
 * Older plans that stored `in-progress`, `implemented` or `reviewed` on a
 * code item still read: that value is shown as the derived state instead.
 *
 * A component is built through its parts (records whose parent it is). Its
 * own status keeps what was recorded until the parts are built, and then
 * shows built, so it never contradicts plan versions.
 *
 * A question is answered by a settled record that satisfies it (a decision,
 * once accepted), by the same rule: it shows answered, or open until then. */
import { progressContext, settledByStatus } from "./plan-progress.js";
import type { ItemLink, PlanVersionEntry } from "./plan-versions.js";
import type { PlanRecords } from "./plan-records-read.js";
import type { PlanItem, PlanKind } from "./schema.js";
import { chunks } from "./view.js";

export const codeKinds: ReadonlySet<string> = new Set<PlanKind>([
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
]);
/** Kinds whose shown status can come from code: code items always, and
 * components once their parts are built. */
export const statusFromCode = (kind: string) =>
  codeKinds.has(kind) || kind === "component" || kind === "question";
/** Records whose own status a finished version keeps (`endedAs`): all but
 * code and questions, whose baseline a release up to 0.9.14 still reads, and
 * which their code and their answers judge. */
export const endingKind = (kind: string) =>
  !codeKinds.has(kind) && kind !== "question";
/** The kinds `codeItemStatuses` gives a status for. */
export const statusKinds: ReadonlySet<string> = new Set([
  ...codeKinds,
  "question",
  "component",
]);
/** Statuses a code item keeps itself; the rest are progress claims. */
export const keptCodeStatuses: ReadonlySet<string> = new Set([
  "proposed",
  "accepted",
  "superseded",
]);
/** A code item's status as shown: a superseded item stays superseded;
 * otherwise built, planned or unverified from its code links. */
export type CodeItemStatus =
  | "built"
  | "planned"
  | "unverified"
  | "superseded"
  | "answered"
  | "open";

/** A question's answers: the records that satisfy it and that the plan's
 * progress judges done (an accepted decision; a function with its code
 * linked built), as `plan:<ID>`. The one rule a question's status, its
 * `answeredBy`, open work and Studio read: answered when there is one. A
 * question answered in words alone answers itself. */
export function questionAnswers(
  records: Pick<PlanRecords, "record" | "satisfiersOf" | "partsOf">,
  progress: { state: (item: string) => string },
  question: string,
  /** A version's entries, when the answer is read in that version: a
   * question that entered it with code (a baseline) counts only satisfiers
   * planned in it, as its progress does. */
  entryOf: (item: string) => PlanVersionEntry | undefined = () => undefined,
): string[] {
  const inVersion = !!entryOf(question)?.baseline;
  const record = records.record(question);
  return [
    ...(record && settledByStatus(record) ? [question] : []),
    ...records.satisfiersOf(question),
  ]
    .filter(
      (s) =>
        (!inVersion || s === question || entryOf(s) !== undefined) &&
        ["built", "accepted"].includes(progress.state(s)),
    )
    .map((s) => "plan:" + s);
}

/** What a status pass reads about the records it reaches, a batch at a
 * time: each list of IDs it is given (a chunk of items, or the satisfiers
 * or parts of one) is read together, the records' progress facts,
 * satisfiers, first parts and code links in a few queries (`near`,
 * `linksNear`) rather than a few per record, when one of them is first
 * asked about. A record's first part is a batch by itself: a part judged
 * planned leaves the rest unjudged (plan-progress.ts), so they are never
 * read. The
 * batches of the IDs the pass judges now (its last `read`) are kept until
 * its next; of the others, only the latest are kept, so memory stays
 * bounded by them. A record whose batch was let go is read by itself, with
 * the same answer. */
export function batchedReads(
  records: PlanRecords,
  code: {
    linksOf: (item: string) => readonly ItemLink[];
    linksNear?: (items: readonly string[]) => ReadonlyMap<string, ItemLink[]>;
  },
) {
  type Batch = {
    ids: readonly string[];
    related: readonly string[] | undefined;
    /** Read when one of `ids` is first asked about. */
    read?: {
      records: PlanRecords;
      links: ReadonlyMap<string, readonly ItemLink[]>;
    };
  };
  const kept: Batch[] = [];
  const holder = new Map<string, Batch>();
  /** The batches of the IDs the pass judges now. */
  let judged = new Map<string, Batch>();
  const batchOf = (id: string) => holder.get(id) ?? judged.get(id);
  const batch = (ids: readonly string[], related?: readonly string[]) => ({
    ids,
    related,
  });
  const filled = (made: Batch) =>
    (made.read ??= {
      records: records.near(made.ids, made.related),
      links: code.linksNear?.(made.ids) ?? new Map(),
    });
  /** The IDs the pass judges next read together, the satisfiers and parts
   * of `related` (by default all of them) with them (`near`): kept until
   * the next `read`, however many other batches the pass reads meanwhile
   * (a component's parts, each its own batch). */
  const read = (ids: readonly string[], related?: readonly string[]) => {
    const next = new Map<string, Batch>();
    for (const id of ids) {
      const held = batchOf(id);
      if (held) next.set(id, held);
    }
    for (const chunk of chunks(new Set(ids), (id) => !next.has(id))) {
      const made = batch(chunk, related);
      for (const id of chunk) next.set(id, made);
    }
    judged = next;
  };
  const of = (id: string) => {
    const held = batchOf(id);
    return held ? filled(held).records : records;
  };
  /** A list of IDs the pass may judge next, read together. */
  const listed = (ids: string[]) => {
    const unread = [...new Set(ids)].filter((id) => !batchOf(id));
    for (const chunk of chunks(unread)) {
      const made = batch(chunk);
      kept.push(made);
      for (const id of chunk) holder.set(id, made);
      if (kept.length > 16)
        for (const id of kept.shift()!.ids) holder.delete(id);
    }
    return ids;
  };
  return {
    read,
    records: {
      record: (id: string) => of(id).progressFacts(id),
      satisfiersOf: (id: string) => listed(of(id).satisfiersOf(id)),
      partsOf: (id: string) => listed(of(id).partsOf(id)),
      // A record's first part, a batch by itself: the walk reads the rest
      // only when it is not planned.
      firstPartOf: (id: string) => {
        const first = of(id).firstPartOf(id);
        if (first !== undefined) listed([first]);
        return first;
      },
    },
    linksOf: (id: string) => {
      const held = batchOf(id);
      return (held && filled(held).links.get(id)) ?? code.linksOf(id);
    },
  };
}

/** What status is judged from, wherever the records are read. */
export interface StatusCode {
  linksOf: (item: string) => readonly ItemLink[];
  /** `linksOf` of several items read together. */
  linksNear?: (items: readonly string[]) => ReadonlyMap<string, ItemLink[]>;
}

/** Judges records one by one, those of a chunk read together (`read`). */
export function statusJudge(
  records: PlanRecords,
  code: StatusCode,
  /** A version's entries, to read the statuses in that version (its
   * baselines); by default, outside any version. */
  entryOf: (item: string) => PlanVersionEntry | undefined = () => undefined,
) {
  const reads = batchedReads(records, code);
  const progress = progressContext(reads.records, reads.linksOf, entryOf);
  const answers = {
    ...reads.records,
    record: (id: string) => records.record(id),
  };
  return {
    read: reads.read,
    progress: progress.state,
    because: progress.because,
    /** A code item's status, a question's, a built component's; undefined
     * for any other record. */
    status: (
      r: Pick<PlanItem, "id" | "kind" | "status">,
    ): CodeItemStatus | undefined => {
      if (codeKinds.has(r.kind)) {
        const state = progress.state(r.id);
        return r.status === "superseded"
          ? "superseded"
          : state === "built" || state === "unverified"
            ? state
            : "planned";
      }
      if (r.kind === "question")
        return r.status === "superseded"
          ? "superseded"
          : questionAnswers(answers, progress, r.id, entryOf).length
            ? "answered"
            : "open";
      return r.kind === "component" &&
        r.status !== "superseded" &&
        progress.state(r.id) === "built"
        ? "built"
        : undefined;
    },
  };
}

/** Each code item's shown status among `items`, from its links and the
 * plan's satisfies and parent connections (read through `records`, a batch
 * at a time: `batchedReads`), and each built component's. Other records
 * are skipped. */
export function* codeItemStatuses(
  records: PlanRecords,
  code: StatusCode,
  items: Iterable<PlanItem>,
  entryOf?: (item: string) => PlanVersionEntry | undefined,
): Generator<[string, CodeItemStatus]> {
  const judge = statusJudge(records, code, entryOf);
  for (const chunk of chunks(items)) {
    judge.read(chunk.map((r) => r.id));
    for (const r of chunk) {
      const status = judge.status(r);
      if (status) yield [r.id, status];
    }
  }
}

/** Why a status cannot be written on a record, or null. */
export function refusedStatus(kind: string, status: string): string | null {
  return codeKinds.has(kind) && !keptCodeStatuses.has(status)
    ? `A ${kind} is built when its code is linked (requirement_links add), not by its status. Set proposed, accepted or superseded.`
    : null;
}
