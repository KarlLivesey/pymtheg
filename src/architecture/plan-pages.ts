// SPDX-License-Identifier: MIT
/**
 * The native plan's documents. Earlier versions keep the whole plan in one
 * document (`architecture/plan.json`); a large plan is kept in bounded page
 * documents (`architecture/plan/00001.json`, …), each a `pymtheg.plan/v1`
 * document of at most `pageRecords` records, so no document grows with the
 * design and a change rewrites only the pages it touches. A revision's native
 * plan is `plan.json` when it has one, else its pages in path order
 * (`nativePlanDocuments`), its records in that order.
 */
import {
  nativePlanDocuments,
  nativePlanPath,
  sourceRegistryPath,
} from "./import-merge.js";
import { planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

/** The most records a page holds. */
export const pageRecords = 1000;

/** The path of page `n` (from 1). */
export const planPagePath = (n: number) =>
  `architecture/plan/${String(n).padStart(5, "0")}.json`;

export { nativePlanDocuments };

/** The native plan's documents at `revision` of a store. */
export function storeNativePlan(
  store: ArchitectureStore,
  revision: string,
): string[] {
  const paths = storeDocumentPaths(store, revision);
  return nativePlanDocuments(paths, () =>
    paths.includes(sourceRegistryPath)
      ? readStoreDocument(store, revision, sourceRegistryPath).text
      : undefined,
  );
}

/** SQL: whether the column `column` names one of `native` (a revision's
 * native plan documents). */
export const nativeSql = (native: readonly string[], column: string) =>
  native.length
    ? `${column} IN (${native.map((p) => `'${p.replaceAll("'", "''")}'`).join(", ")})`
    : "0";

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
  const documents = storeNativePlan(store, revision);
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
