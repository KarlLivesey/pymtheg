// SPDX-License-Identifier: MIT
// Somebody looked at what changed, and says of several records that they still
// fit: one save for all of them, or none. Whoever says it says it of everything
// that a record is connected with, so one with another change is refused here,
// whatever the page shows.
import * as architectureAccess from "../architecture/access.js";
import { rebaseWhenStale } from "../architecture/import-merge.js";
import { planItemsAt, replacePlanItems } from "../architecture/plan-replace.js";
import { entitySeen } from "../architecture/record-then.js";
import type { ArchitectureStore } from "../architecture/store.js";
import {
  storeActiveRevisionId,
  storeRecordSide,
  storeRevisionsById,
} from "../architecture/store.js";
import { everyIssue, type WorkIssue } from "../architecture/work.js";
import { mostFitting, type StillFits } from "../shared/plan-list.js";
import { StudioError } from "./errors.js";
import { settledByFitting } from "./plan-causes.js";
import { architectureWorkIssues } from "./service-architecture-queries.js";
import type { StudioService } from "./service.js";

type Source = Pick<StudioService, "architecture" | "sources">;

export interface FitsAsk {
  /** The plan as it was seen. */
  revision: string;
  /** What changed. */
  cause: string;
  /** Who still fits: records by their IDs. */
  records: readonly string[];
  source: string;
}

/** What somebody settles of this record by saying that it fits. */
async function toSettle(
  { architecture, sources }: Source,
  store: ArchitectureStore,
  head: string,
  record: string,
  signal: AbortSignal,
): Promise<WorkIssue[]> {
  const { issues } = await architectureWorkIssues(
    architecture,
    sources,
    head,
    signal,
    true,
    undefined,
    undefined,
    { record, code: [] },
    // How its designs are is no part of it: that is looked at by itself.
    () => Promise.resolve({ issues: [], read: {} }),
  );
  return [...everyIssue(issues)].filter(
    ({ id, kind }) => id === record && settledByFitting.has(kind),
  );
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function sayStillFits(
  service: Source,
  { revision, cause, records, source }: FitsAsk,
  signal: AbortSignal,
): Promise<StillFits> {
  const named = [...new Set(records)];
  if (!named.length || named.length > mostFitting)
    throw new StudioError(400, `Choose 1 to ${mostFitting} records.`);
  const { architecture } = service;
  return architectureAccess.write(architecture, signal, (owned) =>
    rebaseWhenStale(async () => {
      const store = (await architectureAccess.open(architecture, true))!,
        head = storeActiveRevisionId(store),
        seen = storeRecordSide(store, revision)?.side.view;
      if (!head || !seen)
        throw new StudioError(
          409,
          "The plan as it was shown is not kept any more. Look at it again.",
        );
      const view = storeRecordSide(store, head)!.side.view,
        [was, is] = [seen.entity(cause), view.entity(cause)],
        name = is?.name ?? was?.name ?? cause;
      const ids = named.map((id) => id.replace(/^plan:/, "")),
        before = planItemsAt(store, revision, ids),
        now = planItemsAt(store, head, ids);
      const isMoved = !is || !was || entitySeen(was) !== entitySeen(is);
      const refused: { id: string; why: string }[] = [];
      const items = [];
      for (const [at, id] of ids.entries()) {
        const record = named[at]!,
          item = now.get(id)?.item;
        const why = async () => {
          const twice = view.entity(record)?.conflictOf;
          if (twice)
            return `Several records have the ID ${twice.replace(/^plan:/, "")}. Give each its own, then say it of this one.`;
          if (!item) return "It is not in the plan any more.";
          if (isMoved) return `“${name}” changed again meanwhile.`;
          if (!same(before.get(id)?.item, item))
            return "It was changed itself meanwhile.";
          const open = await toSettle(service, store, head, record, owned);
          if (!open.some(({ target }) => target === cause))
            return "Nothing is to be said of it any more: somebody did.";
          const also = open.find(({ target }) => target !== cause);
          return (
            also &&
            `Something else that it is connected with changed too: ${(also.brief ?? also.message).replace(/\.?$/, ".")} Look at both in the record.`
          );
        };
        const no = await why();
        if (no) refused.push({ id: record, why: no });
        else items.push({ ...item!, linkReviewRevision: revision });
        owned.throwIfAborted();
      }
      // All of them or none: who pressed once meant what stood there.
      if (refused.length) return { refused };
      // What was compared with when it was written is looked at now.
      for (const item of items) delete item.linkBaselines;
      const saved = await replacePlanItems(
        store,
        head,
        items,
        {
          label:
            items.length === 1
              ? `Still fits “${name}”: ${items[0]!.title}`
              : `${items.length} records still fit “${name}”`,
          source,
        },
        owned,
      );
      return { saved: saved.id };
    }),
  );
}

/** Takes it back, for all of them or none: where one was changed since, that
 * would be lost. */
export function takeBackFits(
  { architecture }: Source,
  {
    saved,
    records,
    source,
  }: { saved: string; records: readonly string[]; source: string },
  signal: AbortSignal,
): Promise<{ saved: string }> {
  if (!records.length || records.length > mostFitting)
    throw new StudioError(400, `Choose 1 to ${mostFitting} records.`);
  return architectureAccess.write(architecture, signal, (owned) =>
    rebaseWhenStale(async () => {
      const store = (await architectureAccess.open(architecture, true))!,
        head = storeActiveRevisionId(store),
        before = storeRevisionsById(store, [saved])[0]?.parentId;
      if (!head || !before)
        throw new StudioError(
          409,
          "What it was before is not kept any more. Nothing was changed.",
        );
      const ids = records.map((id) => id.replace(/^plan:/, "")),
        [former, then, now] = [before, saved, head].map((at) =>
          planItemsAt(store, at, ids),
        );
      const items = ids.map((id) => {
        const was = former!.get(id)?.item,
          left = now!.get(id)?.item;
        if (!was || !left || !same(then!.get(id)?.item, left))
          throw new StudioError(
            409,
            `${id} was changed since. Going back would take that away too, so nothing was changed.`,
          );
        return was;
      });
      const { id } = await replacePlanItems(
        store,
        head,
        items,
        {
          label:
            items.length === 1
              ? `Taken back: ${items[0]!.title} still fits`
              : `Taken back: ${items.length} records still fit`,
          source,
        },
        owned,
      );
      return { saved: id };
    }),
  );
}
