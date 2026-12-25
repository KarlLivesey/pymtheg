// SPDX-License-Identifier: MIT
/** Read the head plan and keep its revision, records and code links consistent. */
import { syncedFirst } from "./code-links-graph.js";
import { releaseWriteLock, takeWriteLock } from "../storage/write-lock.js";
import { planningExists, projectRoot, withStore } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { nativeRecordsOfRows } from "./native-rows.js";
import { readsCode, withPlanCode, type PlanCode } from "./plan-code.js";
import {
  nativeSql,
  pagesProjected,
  readNativePlan,
  readNativePlanPart,
  storeNativePlan,
  type PlanLayout,
} from "./plan-pages.js";
import { planRecordsReader } from "./plan-records-read.js";
import { planRowsFresh, readFresh } from "./plan-rows.js";
import { planItemsAt, type PlanReading } from "./plan-version-shape.js";
import { PlanVersionError } from "./plan-versions.js";
import type { PlanItem } from "./schema.js";
import { storeActiveRevisionId, type ArchitectureStore } from "./store.js";

export interface PlanSnapshot {
  revision: string;
  plan: { items: PlanItem[] } & Record<string, unknown>;
  /** The native plan's documents as read (plan-pages.ts), from which a
   * write keeps each record on its page. */
  layout?: PlanLayout;
  /** Other documents at page paths, which new pages skip. */
  taken?: string[];
  /** Read in part (`planToChange` with `pagesFor`): `plan.items` are the
   * records of the pages read, in plan order. A record's position in the
   * whole plan, by its position there (one past them for records added
   * after them). */
  positionOf?: (index: number) => number;
  /** Read in part: the records outside the pages read that a record read
   * reaches through its parents (`plan:ID`), with their parent and their
   * position in the whole plan, so a change's parent loops are found and
   * named as in the whole plan. */
  parentsOutside?: ReadonlyMap<string, { parent: string; position: number }>;
}
export type { PlanReading };

/** The native plan's documents at the head (none without a revision). */
const readNativePlanPaths = (store: ArchitectureStore) => {
  const revision = storeActiveRevisionId(store);
  return revision ? storeNativePlan(store, revision) : [];
};

/** The head plan from an open store; null when there is none. Only the
 * native plan's documents are read (plan-pages.ts: `plan.json` or its pages);
 * the head's other documents are not indexed. Code links are read
 * separately, a record at a time (`plan-code.ts`). */
export function readPlanDocument(
  store: ArchitectureStore | null,
  /** Only these of the native plan's pages (`readNativePlanPart`; null
   * reads it whole). */
  pages?: (documents: readonly string[]) => ReadonlySet<string> | null,
): PlanSnapshot | null {
  const revision = store ? storeActiveRevisionId(store) : null;
  if (!store || !revision) return null;
  let native: ReturnType<typeof readNativePlan>;
  try {
    native = pages
      ? readNativePlanPart(store, revision, pages)
      : readNativePlan(store, revision);
  } catch (error) {
    throw new PlanVersionError("invalid-input", (error as Error).message);
  }
  if (!native) return null;
  // A `versions` key written by development builds before versions had
  // their own tables is not read and is dropped on the next record write.
  const plan = { ...native.plan } as PlanSnapshot["plan"] & {
    versions?: unknown;
  };
  delete plan.versions;
  return { revision, plan, layout: native.layout, taken: native.taken };
}

/** Test hooks, none in use: by project root (its real path), a save that
 * lands after that project's plan is opened and its code read, and before
 * the caller reads it. Only the project that set one runs it, as tests run concurrently. */
export const planReadHooks = new Map<string, () => Promise<void>>();

/** The head plan: its revision, and a reader of its records. */
function headPlan(store: ArchitectureStore): PlanReading {
  const revision = storeActiveRevisionId(store) ?? "";
  return {
    revision,
    records: planRecordsReader(
      store.db,
      () => {
        // Checked as the head plan is read elsewhere (refused when invalid).
        readPlanDocument(store);
        return planItemsAt(store, revision);
      },
      readNativePlanPaths(store),
    ),
  };
}

/**
 * `use` in one read transaction of the store (inside one already open,
 * that one), with the head plan read at its start: the revision labels
 * what `use` reads, and the records are read in the same state. A plan
 * opened before (`withPlan`'s) may be older by then.
 */
export function readPlanAt<T>(
  store: ArchitectureStore,
  use: (plan: PlanReading) => T,
): T {
  const db = store.db;
  if (db.isTransaction) return use(headPlan(store));
  db.exec("BEGIN");
  try {
    return use(headPlan(store));
  } finally {
    // SQLite ends it itself when a read fails for want of space.
    if (db.isTransaction) db.exec("COMMIT");
  }
}

/** Runs `use` with the planning store open and the head plan read; refuses
 * when the project has no plan. With `orEmpty`, a project with no records
 * yet reads as an empty plan, and a write creates the planning store, so a
 * version can be started before its first record. */
export async function withPlan<T>(
  input: CodeLinkOptions & { orEmpty?: boolean },
  write: boolean,
  use: (
    store: ArchitectureStore,
    plan: PlanReading,
    code: PlanCode,
    root: string,
  ) => T,
): Promise<T> {
  const root = await projectRoot(input.root);
  const orEmpty = input.orEmpty ?? false;
  // A write's graph is brought up to date before it takes the design lock.
  const read = write
    ? (await planReadsCode(input))
      ? await syncedFirst(root, input)
      : { ...input, noSync: true }
    : input;
  return withStore(
    root,
    write,
    input.writer,
    withHeadPlan,
    orEmpty,
    input.designLoaded,
    input.signal,
  );
  async function withHeadPlan(store: ArchitectureStore | null) {
    // An imported plan document's records are a plan too (plan-records-read.ts).
    if (
      !store ||
      (!orEmpty &&
        !readNativePlanPaths(store).length &&
        !(
          planRowsFresh(store.db) &&
          store.db.prepare("SELECT 1 FROM plan_records LIMIT 1").get()
        ))
    )
      throw new PlanVersionError("no-plan", noPlan(!!store));
    const plan = headPlan(store);
    let opened = planReadHooks.get(root);
    // The code was read without links when the store had none: a link
    // committed since, seen inside the transaction, reads it again with
    // them, so no answer pairs that code with what the transaction reads.
    const redo = Symbol("redo");
    const answer = (code: PlanCode, now: PlanReading) =>
      !code.readsCode && readsCode(store.db)
        ? redo
        : { value: use(store, now, code, root) };
    for (;;) {
      // A write takes the store's write lock after the graph is read, waiting
      // for another writer without a deadline, and writes in that
      // transaction.
      try {
        const answered = await withPlanCode(
          root,
          store.db,
          (record) => plan.records.documentOf(record) !== undefined,
          read,
          // A read runs in one read transaction, the head plan read at its
          // start (`readPlanAt`): a save cannot land between its queries,
          // and the revision labels what it read. A write reads in its own.
          (code) =>
            write
              ? answer(code, plan)
              : readPlanAt(store, (now) => answer(code, now)),
          async () => {
            // A test's save: after the code is read, before the answer.
            const hook = opened;
            opened = undefined;
            if (hook) await hook();
            if (write) await takeWriteLock(store.db, input.signal);
          },
        );
        if (answered !== redo) return answered.value;
      } finally {
        if (write) releaseWriteLock(store.db);
      }
    }
  }
}

/** Whether the plan's answers read the code graph (see readsCode): false
 * with no planning store, or no code links and no planned locations. */
export async function planReadsCode(input: CodeLinkOptions): Promise<boolean> {
  const root = await projectRoot(input.root);
  return withStore(
    root,
    false,
    input.writer,
    (store) => !!store && readsCode(store.db),
    false,
    input.designLoaded,
  );
}

/** Why there is no plan. With no planning database (and so no committed
 * `.pymtheg/design/`, which would have been loaded), says where one comes from. */
function noPlan(hasDatabase: boolean) {
  return (
    "This project has no planning records yet. " +
    (hasDatabase
      ? ""
      : "This checkout has no committed design data (.pymtheg/design/) and no local planning database; if the design was made in another checkout, commit its .pymtheg/design/ there and pull. ") +
    "Start a version with items that have titles (they are created), or create a record first."
  );
}

/** The head plan (records and revision), without reading code; refuses
 * when there is none. */
export function requirePlanSnapshot(input: CodeLinkOptions) {
  return requirePlanRead(input, readPlanDocument);
}

/** Read the native plan at one revision. Use its ID index only when
 * every page was parsed under the current rule. */
async function readNativeSelection<T>(
  input: CodeLinkOptions,
  indexed: (store: ArchitectureStore, paths: string[]) => T,
  fromPlan: (snapshot: PlanSnapshot) => T,
) {
  const { snapshot } = await requirePlanRead(input, (store) =>
    readFresh(store.db, (fresh) => {
      const revision = storeActiveRevisionId(store);
      if (!revision) return null;
      if (fresh) {
        const paths = storeNativePlan(store, revision);
        if (!paths.length) return null;
        if (pagesProjected(store, revision, paths))
          return { revision, value: indexed(store, paths) };
      }
      const plan = readPlanDocument(store);
      return plan && { revision, value: fromPlan(plan) };
    }),
  );
  return snapshot;
}

/** A graph edit needs the document, the record and the revision together.
 * Read the ordinary JSON body used by the save service. The index's exact
 * body can represent numbers in extra fields as objects. */
export async function nativePlanEditBase(input: CodeLinkOptions, id: string) {
  const { revision, value } = await readNativeSelection(
    input,
    (store, paths) => {
      const pages: string[] = [];
      let record: PlanItem | undefined;
      const rows = store.db.prepare(
        `SELECT document, body FROM plan_records WHERE id = ? AND ${nativeSql(paths, "+document")} ORDER BY document, position`,
      );
      for (const row of rows.iterate(id)) {
        const item = JSON.parse(String(row.body)) as PlanItem;
        if (item.id !== id) continue;
        record ??= item;
        if (pages.at(-1) !== row.document) pages.push(String(row.document));
        if (pages.length > 1) break;
      }
      return { record, pages };
    },
    (plan) => ({
      record: plan.plan.items.find((item) => item.id === id),
      pages: (plan.layout ?? [])
        .filter((page) => page.ids?.includes(id))
        .map((page) => page.path),
    }),
  );
  return { revision, ...value };
}

/** Titles in native plan order, including repeated definitions. */
export async function nativePlanTitles(
  input: CodeLinkOptions,
  ids: ReadonlySet<string>,
) {
  const { value } = await readNativeSelection(
    input,
    (store, paths) => {
      const rows = nativeRecordsOfRows(store.db, paths).withIds([...ids]);
      return [...rows.values()]
        .flat()
        .sort((a, b) =>
          a.path === b.path
            ? a.position - b.position
            : a.path < b.path
              ? -1
              : 1,
        )
        .map((r) => r.item);
    },
    (plan) => plan.plan.items,
  );
  const titles: Record<string, string> = {};
  for (const { id, title } of value)
    if (ids.has(id) && title) titles["plan:" + id] = title;
  return titles;
}

async function requirePlanRead<T>(
  input: CodeLinkOptions,
  read: (store: ArchitectureStore) => T | null,
) {
  const root = await projectRoot(input.root);
  const snapshot = await withStore(
    root,
    false,
    input.writer,
    (store) => (store ? read(store) : null),
    false,
    input.designLoaded,
  );
  if (!snapshot)
    throw new PlanVersionError("no-plan", noPlan(await planningExists(root)));
  return { root, snapshot };
}
