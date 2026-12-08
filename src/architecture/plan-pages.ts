// SPDX-License-Identifier: MIT
/**
 * The native plan's documents. Earlier versions keep the whole plan in one
 * document (`architecture/plan.json`); a large plan is kept in bounded page
 * documents (`architecture/plan/00001.json`, …), each a `pymtheg.plan/v1`
 * document of at most `pageRecords` records, so no document grows with the
 * design and a change rewrites only the pages it touches. The native plan is
 * every such document in path order (the single document sorts first), its
 * records in that order.
 */
import { nativePlanPath } from "./import-merge.js";
import { planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

/** The most records a page holds. */
export const pageRecords = 1000;
const pagePattern = /^architecture\/plan\/\d{5}\.json$/;

/** Whether `path` is one of the native plan's documents. */
export const isNativePlan = (path: string) =>
  path === nativePlanPath || pagePattern.test(path);

/** The path of page `n` (from 1). */
export const planPagePath = (n: number) =>
  `architecture/plan/${String(n).padStart(5, "0")}.json`;

/** SQL: whether the column `column` names a native plan document. */
export const nativePlanSql = (column: string) =>
  `(${column} = '${nativePlanPath}' OR ${column} GLOB 'architecture/plan/[0-9][0-9][0-9][0-9][0-9].json')`;

/** The native plan's documents among `paths`, in plan order. */
export const nativePlanPaths = (paths: Iterable<string>) =>
  [...paths].filter(isNativePlan).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The native plan at `revision`: its documents in plan order, the fields
 * of the first beside `items` (a plan's own settings), and every record in
 * plan order; null when the revision has none. */
export function readNativePlan(
  store: ArchitectureStore,
  revision: string,
): {
  documents: string[];
  plan: { items: PlanItem[] } & Record<string, unknown>;
} | null {
  const documents = nativePlanPaths(storeDocumentPaths(store, revision));
  if (!documents.length) return null;
  let plan: ({ items: PlanItem[] } & Record<string, unknown>) | undefined;
  for (const path of documents) {
    const parsed = planSchema.safeParse(
      JSON.parse(
        readStoreDocument(store, revision, path).text.replace(/^\uFEFF/, ""),
      ),
    );
    if (!parsed.success)
      throw Error(`${path} is not a supported plan document.`);
    if (!plan) plan = { ...parsed.data, items: [...parsed.data.items] };
    else plan.items.push(...parsed.data.items);
  }
  return { documents, plan: plan! };
}
