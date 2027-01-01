// SPDX-License-Identifier: MIT
// What needs attention, each cause once, and the records that one is said of:
// what became of it, and since when nobody looked at that.
import { lastReworded } from "../architecture/plan-changes.js";
import {
  openVersion,
  versionEntry,
} from "../architecture/plan-versions-table.js";
import { linkComparisonBase } from "../architecture/schema.js";
import { seenInVersions } from "../architecture/record-then.js";
import { storeRevisionsById } from "../architecture/store.js";
import type { CauseRecords, PlanCauses } from "../shared/plan-list.js";
import type { DesignsRead } from "./service-source-attention.js";
import { answeredWords } from "../shared/answered-line.js";
import { answeredAbout } from "./answered-about.js";
import { causeSections, recordsOfCause } from "./plan-causes.js";
import { standingOf } from "./plan-standing.js";
import { StudioError } from "./errors.js";
import {
  wrongNow,
  type PlanListAsk,
  type PlanListSource,
} from "./service-plan-list.js";

/** With the designs that were read for it, as the list has them. */
type WithDesigns<T> = T & { designs?: DesignsRead | undefined };
export interface CausesAsk {
  /** So many of each sort, or of the records of one cause. */
  limit: number;
  designs: PlanListAsk["designs"];
}

export async function planCauses(
  source: PlanListSource,
  { designs, limit }: CausesAsk,
  signal: AbortSignal,
): Promise<WithDesigns<PlanCauses> | null> {
  const wrong = await wrongNow(source, designs, signal);
  if (!wrong) return null;
  const { db } = wrong.store,
    changedBy = lastReworded(db);
  const sections = causeSections(db, limit),
    answered = await answeredAbout(
      source.standing,
      sections.flatMap(({ sort, lines }) =>
        sort === "undecided" ? lines.map(({ cause }) => cause.slice(5)) : [],
      ),
      signal,
    );
  const howMany = db
    .prepare(
      "SELECT COALESCE(SUM(NOT of_question), 0) AS records, COALESCE(SUM(of_question AND state = 'open'), 0) AS open, COALESCE(SUM(of_question AND state <> 'open'), 0) AS others FROM (SELECT IFNULL(s.kind, '') = 'question' AS of_question, IFNULL(s.state, '') AS state FROM temp.wrong AS w LEFT JOIN temp.standing AS s ON s.id = substr(w.id, 6))",
    )
    .get()!;
  return {
    revision: wrong.view.id,
    sections: sections.map((section) =>
      section.sort === "undecided"
        ? {
            ...section,
            lines: section.lines.map((line) => {
              const found = answered.get(line.cause.slice(5));
              return found ? { ...line, answered: answeredWords(found) } : line;
            }),
          }
        : section.sort === "changed"
          ? {
              ...section,
              lines: section.lines.map((line) => {
                const changed = changedBy(line.cause.slice(5));
                return changed ? { ...line, changed } : line;
              }),
            }
          : section,
    ),
    withoutCheck: wrong.withoutCheck,
    records: Number(howMany.records),
    questions: {
      open: Number(howMany.open),
      others: Number(howMany.others),
    },
    designs: wrong.designs,
    ...(wrong.unread ? { unread: wrong.unread } : {}),
    ...(source.standing.codeRead ? {} : { noCode: true }),
  };
}

export async function causeRecords(
  source: PlanListSource,
  { cause, limit, designs }: { cause: string } & CausesAsk,
  signal: AbortSignal,
): Promise<WithDesigns<CauseRecords>> {
  const wrong = await wrongNow(source, designs, signal);
  if (!wrong) throw new StudioError(404, "There is no plan yet.");
  const { view, store } = wrong,
    { db } = store;
  const found = recordsOfCause(db, cause, limit),
    record = view.entity(cause),
    version = openVersion(db)?.id,
    entry =
      version === undefined || !cause.startsWith("plan:")
        ? undefined
        : versionEntry(db, version, cause.slice(5));
  const stateOf = standingOf(source.standing),
    seenAs = seenInVersions(store, cause);
  const changed = found.canFit ? lastReworded(db)(cause.slice(5)) : undefined;
  return {
    ...{ cause, revision: view.id, brief: found.brief },
    ...{ canFit: found.canFit, total: found.total, designs: wrong.designs },
    ...(changed ? { changed } : {}),
    name: record?.name ?? cause.replace(/^(?:plan|source):/, ""),
    ...(!found.canFit && entry?.state === "dropped" && entry.reason
      ? { reason: entry.reason }
      : {}),
    items: found.items.map(({ isUndecided, ...row }) => {
      const resting = view.entity(row.id),
        { revision } = linkComparisonBase(resting?.planning ?? {}, cause),
        at = revision && storeRevisionsById(store, [revision])[0]?.created,
        seen = revision && seenAs(revision);
      return {
        ...row,
        name: resting?.name ?? row.id.replace(/^plan:/, ""),
        state: stateOf(row.id.slice(5)) ?? resting?.status ?? "",
        ...(resting?.conflictOf ? { isTwice: true as const } : {}),
        ...(isUndecided ? { isUndecided: true as const } : {}),
        ...(revision && at && seen ? { since: { revision, at, seen } } : {}),
      };
    }),
  };
}
