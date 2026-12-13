// SPDX-License-Identifier: MIT
/** The planning records a gate reviews, from one revision. */
import { hash } from "../shared/identity.js";
import { lifecycleFields, reviewBookkeeping } from "./plan-entity.js";
import { jsonReadable, planRowsById, readFresh } from "./plan-rows.js";
import { jsonDocument, planItemForms } from "./plan-text.js";
import type { ReviewTarget } from "./review-gate.js";
import type { PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";
import { chunks } from "./view.js";

/** The gate already tracks the target's ID through renames. Review its
 * meaning, including evidence and links, independently of lifecycle status
 * and of when reviews or link baselines were recorded. */
function targetHash(item: PlanItem) {
  return hash(
    JSON.stringify(
      Object.fromEntries(
        Object.entries(item).filter(
          ([key]) =>
            key !== "id" &&
            !lifecycleFields.has(key) &&
            !reviewBookkeeping.has(key),
        ),
      ),
    ),
  );
}

/** Only a single definition can be a review target. Never choose between
 * conflicting records, even across native and imported documents. */
export function reviewTargets(
  store: ArchitectureStore,
  revision: string,
  targets: readonly string[],
) {
  const records = new Map<string, ReviewTarget>();
  if (!revision || !targets.length) return records;
  const wanted = new Set(targets);
  const seen = new Set<string>();
  function add(item: PlanItem, document: string) {
    if (!wanted.has(item.id)) return;
    if (seen.has(item.id)) {
      records.delete(item.id);
      return;
    }
    seen.add(item.id);
    records.set(item.id, {
      owner: item.owner,
      hash: targetHash(item),
      document,
    });
  }
  return readFresh(store.db, (fresh) => {
    if (
      fresh &&
      storeActiveRevisionId(store) === revision &&
      targets.every(jsonReadable)
    ) {
      const byIds = planRowsById(store.db);
      for (const batch of chunks(wanted))
        for (const row of byIds.iterate(JSON.stringify(batch)))
          add(JSON.parse(String(row.body)) as PlanItem, String(row.document));
    } else {
      // Rows from a different revision or rule cannot answer this read.
      // Keep only the requested records as each document is read.
      for (const path of storeDocumentPaths(store, revision)) {
        if (!jsonDocument(path)) continue;
        const { exact, items } = planItemForms(
          readStoreDocument(store, revision, path).text,
        );
        for (const item of exact ?? items) add(item, path);
      }
    }
    return records;
  });
}
