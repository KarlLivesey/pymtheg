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
  pageRecords,
  planPagePath,
  sourceRegistryPath,
} from "./import-merge.js";
import { planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

export { nativePlanDocuments, pageRecords, planPagePath };

/** The first page after page `last` whose path no other document takes
 * (an imported document may sit at a page path). */
export function nextPagePath(last: number, taken: ReadonlySet<string>) {
  let n = last + 1;
  while (taken.has(planPagePath(n))) n++;
  return planPagePath(n);
}

/** Where a record added outside the plan store goes at `revision` (a Studio
 * new record): `plan.json` while the plan is one document, else its last
 * page while that has room, else the next free page. */
export function newRecordDocument(
  store: ArchitectureStore,
  revision: string,
): string {
  const { paths, native } = nativeAndPaths(store, revision);
  const last = native.at(-1);
  if (!last || last === nativePlanPath) return nativePlanPath;
  const held = planSchema.safeParse(
    JSON.parse(
      readStoreDocument(store, revision, last).text.replace(/^\uFEFF/, ""),
    ),
  );
  if (held.success && held.data.items.length < pageRecords) return last;
  return nextPagePath(
    Number(last.slice(-10, -5)),
    new Set(paths.filter((p) => !native.includes(p))),
  );
}

/** The native plan's documents at `revision` of a store. */
export function storeNativePlan(
  store: ArchitectureStore,
  revision: string,
): string[] {
  return nativeAndPaths(store, revision).native;
}
function nativeAndPaths(store: ArchitectureStore, revision: string) {
  const paths = storeDocumentPaths(store, revision);
  const native = nativePlanDocuments(paths, () =>
    paths.includes(sourceRegistryPath)
      ? readStoreDocument(store, revision, sourceRegistryPath).text
      : undefined,
  );
  return { paths, native };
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
  /** Other documents at page paths (imported ones): new pages skip them. */
  taken: string[];
} | null {
  const { paths, native: documents } = nativeAndPaths(store, revision);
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
  const taken = paths.filter(
    (p) => p.startsWith("architecture/plan/") && !documents.includes(p),
  );
  return { documents, layout, plan: plan!, taken };
}

/** The native plan's documents as read: path, content hash, record IDs. */
export type PlanLayout = { path: string; hash: string; ids: string[] }[];

/** A page's text: the plan's own fields and its records. Made only for a
 * page that is written. */
export const pageText = (
  fields: Record<string, unknown>,
  items: readonly PlanItem[],
) => JSON.stringify({ ...fields, items }, null, 2);

/**
 * The native plan documents that hold `items` (the whole plan after a
 * change, in plan order) given the documents they were read from, or null
 * when the plan stays one document: it has no pages and at most
 * `pageRecords` records. Otherwise a record keeps its page; records not on
 * a page (new, or in `plan.json`) fill the last page and then new ones; a
 * page left empty, and `plan.json`, are removed. `fields` are the plan's
 * own fields beside `items`. Every page is given with its records; a
 * caller writes those marked `changed` (`pageText`).
 */
export function planPagesFor(
  layout: PlanLayout,
  items: readonly PlanItem[],
  fields: Record<string, unknown>,
  /** The plan's records as read, by ID: a page whose records and their
   * order are as they were is unchanged, however its text is spelt. */
  before: ReadonlyMap<string, PlanItem>,
  /** Paths of other documents at page paths: a new page skips them. */
  taken: ReadonlySet<string> = new Set(),
): {
  pages: { path: string; items: PlanItem[]; changed: boolean }[];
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
      const path = nextPagePath(last, taken);
      last = Number(path.slice(-10, -5));
      pages.set(path, open);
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
          (before.get(item.id) === item ||
            JSON.stringify(before.get(item.id)) === JSON.stringify(item)),
      )
    );
  };
  return {
    pages: written.map(([path, list]) => ({
      path,
      items: list,
      changed: !same(path, list),
    })),
    remove: [
      ...layout.filter((d) => d.path === nativePlanPath).map((d) => d.path),
      ...[...pages].filter(([, list]) => !list.length).map(([path]) => path),
    ],
  };
}
