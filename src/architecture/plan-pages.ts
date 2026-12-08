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
import { hash } from "../shared/identity.js";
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
  /** Each document's content hash and record IDs, in plan order. */
  layout: PlanLayout;
  plan: { items: PlanItem[] } & Record<string, unknown>;
} | null {
  const documents = storeNativePlan(store, revision);
  if (!documents.length) return null;
  let plan: ({ items: PlanItem[] } & Record<string, unknown>) | undefined;
  const layout: PlanLayout = [];
  for (const path of documents) {
    const text = readStoreDocument(store, revision, path).text;
    const parsed = planSchema.safeParse(
      JSON.parse(text.replace(/^\uFEFF/, "")),
    );
    if (!parsed.success)
      throw Error(`${path} is not a supported plan document.`);
    layout.push({
      path,
      hash: hash(text),
      ids: parsed.data.items.map((i) => i.id),
    });
    if (!plan) plan = { ...parsed.data, items: [...parsed.data.items] };
    else plan.items.push(...parsed.data.items);
  }
  return { documents, layout, plan: plan! };
}

/** The native plan's documents as read: path, content hash, record IDs. */
export type PlanLayout = { path: string; hash: string; ids: string[] }[];

/**
 * The native plan documents that hold `items` (the whole plan after a
 * change, in plan order) given the documents they were read from, or null
 * when the plan stays one document: it has no pages and at most
 * `pageRecords` records. Otherwise a record keeps its page; records not on
 * a page (new, or in `plan.json`) fill the last page and then new ones; a
 * page left empty, and `plan.json`, are removed. `fields` are the plan's
 * own fields beside `items`. Every page is given; a caller writes those
 * marked `changed`.
 */
export function planPagesFor(
  layout: PlanLayout,
  items: readonly PlanItem[],
  fields: Record<string, unknown>,
  /** The plan's records as read, by ID: a page whose records and their
   * order are as they were is unchanged, however its text is spelt. */
  before: ReadonlyMap<string, PlanItem>,
): {
  pages: { path: string; text: string; changed: boolean }[];
  remove: string[];
} | null {
  const pageLayout = layout.filter((d) => d.path !== nativePlanPath);
  if (!pageLayout.length && items.length <= pageRecords) return null;
  const pageOf = new Map<string, string>();
  const pages = new Map<string, PlanItem[]>();
  for (const page of pageLayout) {
    pages.set(page.path, []);
    for (const id of page.ids) pageOf.set(id, page.path);
  }
  // Records on a page stay there, then the rest fill the last page and on.
  const rest: PlanItem[] = [];
  for (const item of items) {
    const kept = pageOf.get(item.id);
    if (kept) pages.get(kept)!.push(item);
    else rest.push(item);
  }
  let last = pageLayout.length
    ? Number(pageLayout[pageLayout.length - 1]!.path.slice(-10, -5))
    : 0;
  let open = last ? pages.get(planPagePath(last))! : undefined;
  for (const item of rest) {
    if (!open || open.length >= pageRecords) {
      open = [];
      pages.set(planPagePath(++last), open);
    }
    open.push(item);
  }
  const written = [...pages].filter(([, list]) => list.length);
  const held = new Map(pageLayout.map((d) => [d.path, d.ids]));
  const same = (path: string, list: readonly PlanItem[]) => {
    const ids = held.get(path);
    return (
      !!ids &&
      ids.length === list.length &&
      list.every(
        (item, i) =>
          ids[i] === item.id &&
          JSON.stringify(before.get(item.id)) === JSON.stringify(item),
      )
    );
  };
  return {
    pages: written.map(([path, list]) => ({
      path,
      text: JSON.stringify({ ...fields, items: list }, null, 2),
      changed: !same(path, list),
    })),
    remove: [
      ...layout.filter((d) => d.path === nativePlanPath).map((d) => d.path),
      ...[...pages].filter(([, list]) => !list.length).map(([path]) => path),
    ],
  };
}
