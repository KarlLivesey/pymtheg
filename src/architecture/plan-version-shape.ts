// SPDX-License-Identifier: MIT
/** A version is a shape of the design: its records' notes, connections and
 * locations as they were in that version. The open version's shape is the
 * current plan; a finished version's is the plan at the revision it ended
 * on (the one the next version started from), read from that checkpoint.
 * A clone loads only the design folder's current documents, so it may not
 * hold that checkpoint; the version is then read in the current plan.
 * Code links are always read now. */
import { nativePlanPath } from "./import-merge.js";
import { planRecordsOf, type PlanRecords } from "./plan-records-read.js";
import { planItemsOf } from "./plan-rows.js";
import * as table from "./plan-versions-table.js";
import type { PlanVersion } from "./plan-versions.js";
import { planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeDocumentPaths,
  storeHasDocument,
  storeRevisionsById,
  type ArchitectureStore,
} from "./store.js";

/** What a plan-version read needs: the revision and the records. */
export interface PlanReading {
  revision: string;
  records: PlanRecords;
}

/** The native plan's records at `revision` (none when it had no plan). */
function nativeItemsAt(store: ArchitectureStore, revision: string): PlanItem[] {
  if (!revision || !storeHasDocument(store, nativePlanPath, revision))
    return [];
  const text = readStoreDocument(store, revision, nativePlanPath).text;
  const parsed = planSchema.safeParse(JSON.parse(text.replace(/^\uFEFF/, "")));
  return parsed.success ? parsed.data.items : [];
}

/** The plan's records at `revision` as plan versions read them
 * (plan-records-read.ts): the native plan's, then each record an imported
 * plan document alone defined then, with the document it was in. */
export function planItemsAt(store: ArchitectureStore, revision: string) {
  const items = nativeItemsAt(store, revision);
  const native = new Set(items.map((i) => i.id));
  const elsewhere = new Map<string, { document: string; item: PlanItem }[]>();
  if (revision)
    for (const path of storeDocumentPaths(store, revision))
      if (path !== nativePlanPath && path.endsWith(".json"))
        for (const item of planItemsOf(
          readStoreDocument(store, revision, path).text,
        ))
          if (!native.has(item.id))
            elsewhere.set(item.id, [
              ...(elsewhere.get(item.id) ?? []),
              { document: path, item },
            ]);
  const documents = new Map<string, string>();
  for (const [id, found] of elsewhere)
    if (found.length === 1) {
      items.push(found[0]!.item);
      documents.set(id, found[0]!.document);
    }
  return { items, documents };
}

/** The chosen version (the open one, else the latest, or `versionId`) and
 * the plan as that version shaped it. */
export function versionShape(
  store: ArchitectureStore,
  plan: PlanReading,
  versionId?: string,
): { version: PlanVersion | null; plan: PlanReading } {
  const version = table.chooseVersion(store.db, versionId);
  const revision = version ? table.shapeRevision(store.db, version.id) : null;
  if (
    revision === null ||
    revision === plan.revision ||
    !storeRevisionsById(store, [revision]).length
  )
    return { version, plan };
  return {
    version,
    plan: (() => {
      const { items, documents } = planItemsAt(store, revision);
      return { revision, records: planRecordsOf(items, documents) };
    })(),
  };
}
