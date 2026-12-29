// SPDX-License-Identifier: MIT
import { readArchitectureJson } from "./json.js";
import { entitiesInIndexOrder, type PlanningRecords } from "./plan-entities.js";
import { jsonReadable } from "./plan-rows.js";
import { planSchema } from "./schema.js";
import { readStoreDocument, type ArchitectureStore } from "./store.js";
import type { ArchitectureView } from "./view.js";

/** The planning records of `index` that link to a source contract, in
 * index order, each with its plan item. A plan document is read only when
 * one of its records has such a link. */
export function* sourceLinkedPlans(
  store: ArchitectureStore,
  index: ArchitectureView,
  records: PlanningRecords,
  only?: string,
) {
  // Only the edges to a source and the records they come from are made.
  const linked = new Set<string>();
  for (const e of index.edgesWithTargetPrefix("source:"))
    if (e.from.startsWith("plan:") && (only ?? e.from) === e.from)
      linked.add(e.from);
  if (!linked.size) return;
  const documents = new Map<string, ReturnType<typeof planSchema.parse>>();
  // The linked records by their IDs; every planning record when one of
  // those IDs is one SQLite would store otherwise (a lone surrogate).
  const candidates = [...linked].every(jsonReadable)
    ? index.entitiesWithIds(linked)
    : entitiesInIndexOrder(index, records);
  for (const entity of candidates) {
    if (!entity.planning || !linked.has(entity.id)) continue;
    let document = documents.get(entity.document);
    if (!document) {
      document = planSchema.parse(
        readArchitectureJson(
          readStoreDocument(store, index.id, entity.document).text,
        ).value,
      );
      documents.set(entity.document, document);
    }
    const record =
      typeof entity.pointer[1] === "number"
        ? document.items[entity.pointer[1]]
        : undefined;
    if (record?.links.some((l) => l.target.startsWith("source:")))
      yield { entity, record };
  }
}
