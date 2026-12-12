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
  nativeSql,
  pageRecords,
  planPagePath,
  sourceRegistryPath,
} from "./import-merge.js";
import { factsRule } from "./plan-rows.js";
import { canonicalPlanItem, planSchema, type PlanItem } from "./schema.js";
import {
  readStoreDocument,
  storeDocumentHashes,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

export { nativePlanDocuments, nativeSql, pageRecords, planPagePath };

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

/** Whether the rows hold every native page of `revision` as it is: a
 * page's facts (`factsRule`) at its content's hash, which the rows keep for
 * a page they read as a plan. A page they could not read so (a plan
 * spelt otherwise, or not a valid plan) is read with the whole plan. */
export function pagesProjected(
  store: ArchitectureStore,
  revision: string,
  documents: readonly string[],
): boolean {
  // A store an earlier version wrote, opened only to read, keeps none.
  if (
    !store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_documents'")
      .get()
  )
    return false;
  const hashes = storeDocumentHashes(store, revision);
  const facts = new Map(
    store.db
      .prepare(
        `SELECT document, hash FROM plan_documents WHERE rule = ? AND ${nativeSql(documents, "document")}`,
      )
      .all(factsRule)
      .map((r) => [String(r.document), String(r.hash)] as const),
  );
  return documents.every((path) => facts.get(path) === hashes.get(path));
}

/** The native plan at `revision`: its documents in plan order, the fields
 * of the first beside `items` (a plan's own settings), and every record in
 * plan order; null when the revision has none. */
export function readNativePlan(
  store: ArchitectureStore,
  revision: string,
  /** Only these of its documents (`readNativePlanPart`). */
  only?: ReadonlySet<string>,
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
    if (only && !only.has(path)) continue;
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

/** `readNativePlan` reading only the pages `wanted` picks from the native
 * plan's (its documents in plan order), the first (whose fields beside
 * `items` are the plan's) and the last (where new records go): its records
 * are those pages', and every page is in its layout, with its record IDs
 * only when it was read. A plan kept as one document is read whole. */
export function readNativePlanPart(
  store: ArchitectureStore,
  revision: string,
  /** The pages to read, or null to read the plan whole. */
  wanted: (documents: readonly string[]) => ReadonlySet<string> | null,
): ReturnType<typeof readNativePlan> {
  const { native: documents } = nativeAndPaths(store, revision);
  if (!documents.length || documents.includes(nativePlanPath))
    return readNativePlan(store, revision);
  const chosen = wanted(documents);
  if (!chosen) return readNativePlan(store, revision);
  const picked = new Set([...chosen, documents[0]!, documents.at(-1)!]);
  const whole = readNativePlan(store, revision, picked);
  if (!whole) return null;
  const hashes = storeDocumentHashes(store, revision);
  return {
    ...whole,
    layout: documents.map(
      (path) =>
        whole.layout.find((d) => d.path === path) ?? {
          path,
          hash: hashes.get(path)!,
        },
    ),
  };
}

/** The native plan's documents as read: path, content hash, and record
 * IDs, absent for a page whose records were not read (`readNativePlanPart`):
 * a write leaves that page as it is. */
export type PlanLayout = { path: string; hash: string; ids?: string[] }[];

/** A plan document's text: the plan's own fields and its records, each in
 * the plan-item schema's key order (`canonicalPlanItem`), as the design
 * folder's record files hold them. Made only for a document that is
 * written. */
export const pageText = (
  fields: Record<string, unknown>,
  items: readonly PlanItem[],
) =>
  JSON.stringify({ ...fields, items: items.map(canonicalPlanItem) }, null, 2);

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
  /** Every native page after the change, in plan order. */
  paths: string[];
  remove: string[];
} | null {
  const pageLayout = layout.filter((d) => d.path !== nativePlanPath);
  if (!pageLayout.length && items.length <= pageRecords) return null;
  const pageOf = new Map<string, string>();
  const pages = new Map<string, PlanItem[]>();
  // A page whose records were not read is left as it is.
  for (const page of pageLayout) {
    if (!page.ids) continue;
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
  const held = new Map(
    pageLayout.flatMap((d) => (d.ids ? [[d.path, d.ids] as const] : [])),
  );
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
  const kept = new Set(written.map(([path]) => path));
  return {
    pages: written.map(([path, list]) => ({
      path,
      items: list,
      changed: !same(path, list),
    })),
    // Every page after the change, in plan order: those not read stay.
    paths: [
      ...pageLayout
        .map((d) => d.path)
        .filter((path) => kept.has(path) || !pages.has(path)),
      ...written.map(([path]) => path).filter((path) => !held.has(path)),
    ],
    remove: [
      ...layout.filter((d) => d.path === nativePlanPath).map((d) => d.path),
      ...[...pages].filter(([, list]) => !list.length).map(([path]) => path),
    ],
  };
}
