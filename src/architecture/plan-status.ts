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
import { progressContext } from "./plan-progress.js";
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
 * `answeredBy`, open work and Studio read: answered when there is one. */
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
  return records
    .satisfiersOf(question)
    .filter(
      (s) =>
        (!inVersion || entryOf(s) !== undefined) &&
        ["built", "accepted"].includes(progress.state(s)),
    )
    .map((s) => "plan:" + s);
}

/** Each code item's shown status among `items`, from its links and the
 * plan's satisfies and parent connections (read through `records`), and
 * each built component's. Other records are skipped. Items are judged a
 * chunk at a time, each chunk's records, satisfiers, parts and code links
 * read together (`near`, `linksNear`), as a version's status reads its
 * entries; one judge serves the whole pass, so every answer is the same. */
export function* codeItemStatuses(
  records: PlanRecords,
  code: {
    linksOf: (item: string) => readonly ItemLink[];
    /** `linksOf` of several items read together. */
    linksNear?: (items: readonly string[]) => ReadonlyMap<string, ItemLink[]>;
  },
  items: Iterable<PlanItem>,
  /** A version's entries, to read the statuses in that version (its
   * baselines); by default, outside any version. */
  entryOf: (item: string) => PlanVersionEntry | undefined = () => undefined,
): Generator<[string, CodeItemStatus]> {
  let near: {
    records: PlanRecords;
    links: ReadonlyMap<string, readonly ItemLink[]>;
  } = { records, links: new Map() };
  const progress = progressContext(
    {
      record: (id) => near.records.progressFacts(id),
      satisfiersOf: (id) => near.records.satisfiersOf(id),
      partsOf: (id) => near.records.partsOf(id),
    },
    (id) => near.links.get(id) ?? code.linksOf(id),
    entryOf,
  );
  for (const chunk of chunks(items)) {
    const ids = chunk.map((r) => r.id);
    near = {
      records: records.near(ids),
      links: code.linksNear?.(ids) ?? new Map(),
    };
    for (const r of chunk)
      if (codeKinds.has(r.kind)) {
        const state = progress.state(r.id);
        yield [
          r.id,
          r.status === "superseded"
            ? "superseded"
            : state === "built" || state === "unverified"
              ? state
              : "planned",
        ];
      } else if (r.kind === "question")
        yield [
          r.id,
          r.status === "superseded"
            ? "superseded"
            : questionAnswers(near.records, progress, r.id, entryOf).length
              ? "answered"
              : "open",
        ];
      else if (
        r.kind === "component" &&
        r.status !== "superseded" &&
        progress.state(r.id) === "built"
      )
        yield [r.id, "built"];
  }
}

/** Why a status cannot be written on a record, or null. */
export function refusedStatus(kind: string, status: string): string | null {
  return codeKinds.has(kind) && !keptCodeStatuses.has(status)
    ? `A ${kind} is built when its code is linked (requirement_links add), not by its status. Set proposed, accepted or superseded.`
    : null;
}
