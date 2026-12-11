// SPDX-License-Identifier: MIT
/** Reading and changing plan versions.
 *
 * Reads take the head revision of `architecture/plan.json` (the planning
 * records); code links are read a record at a time and resolved against one
 * synced graph snapshot (`plan-code.ts`); versions and entries come from
 * their tables a page or a row at a time (`plan-versions-table.ts`). A change
 * that writes records (a new record, a note, a connection) is a plan
 * checkpoint through Studio's revision-checked document edit; the version
 * change itself is one table transaction. Every function returns plain
 * JSON-safe data for CLI, MCP and Studio wrappers. */
import { proposeLink, type LinkProposal } from "./code-links-planned.js";
import { releaseWriteLock, takeWriteLock } from "../storage/write-lock.js";
import {
  ArchitectureConflict,
  DocumentChanged,
  nativePlanDocuments,
  nativePlanPath,
  retryableWhenStale,
  sourceRegistry,
  sourceRegistryPath,
  staleAttempts,
  StaleRevision,
  withNativeDocuments,
} from "./import-merge.js";
import { localPaths } from "./design-local.js";
import {
  lockError,
  planningExists,
  privateConflictsAt,
  projectRoot,
  withStore,
} from "./code-links-store.js";
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import type { StudioService } from "../studio/service.js";
import type { ArchitectureDocument, PlanItem } from "./schema.js";
import { documentHash } from "./stored-document.js";
import { fileNameProblem } from "./design-text.js";
import {
  readStoreDocument,
  readStoreIndexKept,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeHasDocument,
} from "./store.js";
import {
  documentRecordInputs,
  headingRegistryPath,
  type DocumentRecords,
} from "./plan-from-document.js";
import {
  planRecords,
  renamedRecord,
  type PlanRecordInput,
} from "./plan-records.js";
import {
  entriesDigester,
  entryDigest,
  planVersionsSchema,
  PlanVersionError,
  staleConflict,
  type EntryProgressState,
  type ItemLink,
  type PlanVersion,
  type PlanVersionEntry,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import { progressContext } from "./plan-progress.js";
import {
  codeItemStatuses,
  questionAnswers,
  statusFromCode,
  type CodeItemStatus,
} from "./plan-status.js";
import {
  readsCode,
  recordsWithCodeAt,
  withPlanCode,
  type PlanCode,
} from "./plan-code.js";
import { planRecordsReader, type PlanRecords } from "./plan-records-read.js";
import type { DatabaseSync as Database } from "node:sqlite";
import type { ArchitectureStore } from "./store.js";
import type { CheckpointOptions } from "./store-content.js";
import {
  planItemsAt,
  versionShape,
  type PlanReading,
} from "./plan-version-shape.js";
import {
  exactBody,
  factsRule,
  planRowsFresh,
  recordHistory,
} from "./plan-rows.js";
import { readWhileCurrent } from "./native-rows.js";
import { keptAnswer, storeStateKey } from "./plan-status-memo.js";
import { readCodeStatuses, type StatusesRead } from "./plan-status-carry.js";
import { codeLinkMark } from "./code-link-changes.js";
import {
  nativeSql,
  pageText,
  planPagesFor,
  readNativePlan,
  readNativePlanPart,
  storeNativePlan,
  type PlanLayout,
} from "./plan-pages.js";
import * as graphStore from "../graph/store.js";
import { prepareRecordCode } from "./code-links.js";
import { contentHash, planEntity, reviewHash } from "./plan-entity.js";
import { renameInGates } from "./review-gate.js";
import { renameCodeLinksIn, writeCodeLinksIn } from "./store-records.js";
import type { ToBuild } from "./plan-next.js";

export {
  PlanVersionError,
  planVersionsSchema,
  type EntryProgressState,
  type PlanVersion,
  type PlanVersionErrorCode,
} from "./plan-versions.js";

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
function readPlanDocument(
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

/** Runs `use` with the planning store open and the head plan read; refuses
 * when the project has no plan. With `orEmpty`, a project with no records
 * yet reads as an empty plan, and a write creates the planning store, so a
 * version can be started before its first record. */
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
    db.exec("COMMIT");
  }
}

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
      // A write takes the store's write lock after the graph sync, waiting
      // for another writer without a deadline, and writes in that
      // transaction.
      try {
        const answered = await withPlanCode(
          root,
          store.db,
          (record) => !!plan.records.record(record),
          input,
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
export async function requirePlanSnapshot(input: CodeLinkOptions) {
  const root = await projectRoot(input.root);
  const snapshot = await withStore(
    root,
    false,
    input.writer,
    (store) => readPlanDocument(store),
    false,
    input.designLoaded,
  );
  if (!snapshot)
    throw new PlanVersionError("no-plan", noPlan(await planningExists(root)));
  return { root, snapshot };
}

export interface ProgressCounts {
  total: number;
  planned: number;
  built: number;
  /** Settled by the design alone, with no code (an accepted decision). */
  accepted: number;
  unverified: number;
  dropped: number;
  carried: number;
  /** Optional entries switched off: shown, never in `total`. */
  disabled: number;
}
export interface PlanVersionItem {
  /** Record ID as stored in the plan, e.g. `R1`. */
  item: string;
  /** Record ID as code links and the architecture index name it, e.g. `plan:R1`. */
  record: string;
  title: string;
  kind: string;
  /** The imported plan document the record is defined in, when it is not
   * the native plan. */
  document?: string;
  group: string;
  state: EntryProgressState;
  reason?: string;
  /** Only all its live parts build it, not its own code links. */
  requires?: "parts";
  /** The stored entry as shown (`entryDigest`); absent when the record is
   * not in the version. A drop, carry or replan sends it as expectedEntry. */
  entry?: string;
  /** Active code links now (state from the code-link resolver). */
  links: { id: string; state: string; identity: string; path: string }[];
  /** Built with no code link of its own: the built records that satisfy it
   * or are its parts (at most five), each with some of its linked code. */
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
  /** Not built yet, and made of parts (its clauses: each its own record
   * with its own links): the parts it still waits on, neither built,
   * accepted, dropped nor disabled (at most five), and how many there are. */
  missingParts?: { item: string; title: string; state: EntryProgressState }[];
  missingPartsTotal?: number;
  /** No code link yet and a planned location: the link it proposes (only
   * when exactly one symbol is there), or why none is. Never applied. */
  proposal?: LinkProposal;
  /** Still to build although code is linked: it was linked when the item
   * entered the version, and that code has not changed since. Built is new
   * work, so it counts once the code changes (or a new link is added). */
  unchangedSincePlanned?: true;
}
export interface PlanVersionStatus {
  schema: typeof planVersionsSchema;
  /** Plan revision (planning records) the answer was read with. */
  revision: string;
  /** A page of versions, newest first, with their item counts. */
  versions: { id: string; title: string; status: string; items: number }[];
  versionsTotal: number;
  /** The requested version, or the open one, or the latest; null when none exists. */
  version: {
    id: string;
    title: string;
    note: string;
    status: "open" | "finished";
    startedFrom: string;
    /** Every entry as read (`entriesDigest`); a finish sends it back. */
    entriesDigest: string;
    progress: ProgressCounts;
    /** Progress per group, in first-planned order (up to 100 groups). */
    groups: { group: string; progress: ProgressCounts }[];
    groupsTotal: number;
    /** Items still to build (planned or unverified): the first 100, and how many. */
    toBuild: string[];
    toBuildTotal: number;
    /** The open version only: records planned in the current plan whose
     * linked code is gone (a link resolved `missing`), whether or not they
     * are in this version: the first 100, and how many. */
    missingCode: MissingCode[];
    missingCodeTotal: number;
    /** One page of the version's items (or of those to build, with `toBuildOnly`). */
    items: PlanVersionItem[];
    itemsTotal: number;
    offset: number;
    nextOffset: number | null;
  } | null;
  graph: GraphSummary | null;
}

export interface MissingCode {
  item: string;
  record: string;
  title: string;
  kind: string;
  /** The links whose code is gone. */
  links: { id: string; state: string; identity: string; path: string }[];
}

export interface StatusPage {
  /** A version ID; default the open version, else the latest. */
  version?: string;
  /** Item page (default 0 and 100). */
  offset?: number;
  limit?: number;
  /** Page only the items still to build. */
  toBuildOnly?: boolean;
  /** Versions page, newest first (default 0 and 20). */
  versionsOffset?: number;
  versionsLimit?: number;
}

const emptyCounts = (): ProgressCounts => ({
  total: 0,
  planned: 0,
  built: 0,
  accepted: 0,
  unverified: 0,
  dropped: 0,
  carried: 0,
  disabled: 0,
});
const listedGroups = 100;
const listedToBuild = 100;
const listedMissing = 100;
function pageArgument(
  value: number | undefined,
  fallback: number,
  max: number,
) {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < 0 || n > max)
    throw new PlanVersionError(
      "invalid-input",
      `Paging values must be whole numbers from 0 to ${max}.`,
    );
  return n;
}

/** One item as status shows it (its record looked up by itself). A
 * finished version keeps the links that built it; those are shown. */
function itemRow(
  records: PlanRecords,
  entry: {
    item: string;
    group: string;
    reason?: string;
    links?: string[];
    state?: PlanVersionEntry["state"];
    baseline?: Record<string, string>;
  },
  state: EntryProgressState,
  current: readonly ItemLink[],
): PlanVersionItem {
  const baseline = entry.baseline;
  const shown = entry.links
    ? current.filter((l) => entry.links!.includes(l.id))
    : current;
  const record = records.record(entry.item);
  const document = record && records.documentOf(entry.item);
  return {
    item: entry.item,
    record: "plan:" + entry.item,
    title: record?.title ?? "",
    kind: record?.kind ?? "",
    // Provenance: an imported plan document's record names that document.
    ...(document && !records.nativeDocuments.has(document) ? { document } : {}),
    group: entry.group,
    state,
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(record?.requires ? { requires: record.requires } : {}),
    ...(entry.state
      ? { entry: entryDigest({ ...entry, state: entry.state }) }
      : {}),
    // A record that requires its parts is not built by its own code: its
    // row names the parts it waits on instead.
    ...(state === "planned" &&
    !record?.requires &&
    baseline &&
    current.length &&
    current.every((l) => baseline[l.id] === l.fingerprint)
      ? { unchangedSincePlanned: true as const }
      : {}),
    links: shown.map(({ id, state, identity, path }) => ({
      id,
      state,
      identity,
      path,
    })),
  };
}

/** Code planned in the current plan but no longer there: each record with
 * a link resolved `missing`, in record order. A version is a shape of the
 * design, so records built in an earlier version count as well; superseded
 * records and those dropped from the version do not. Without a code graph
 * nothing can be confirmed gone. */
function missingCode(
  records: PlanRecords,
  code: PlanCode,
  entryOf: (item: string) => PlanVersionEntry | undefined,
): { items: MissingCode[]; total: number } {
  const items: MissingCode[] = [];
  let total = 0;
  if (!code.view) return { items, total };
  for (const { record, links } of code.records()) {
    if (!record.startsWith("plan:")) continue;
    const gone = links.filter((l) => l.state === "missing");
    if (!gone.length) continue;
    const item = record.slice(5);
    const found = records.record(item);
    if (
      !found ||
      found.status === "superseded" ||
      entryOf(item)?.state === "dropped"
    )
      continue;
    total++;
    if (items.length < listedMissing)
      items.push({
        item,
        record,
        title: found.title,
        kind: found.kind,
        links: gone.map(({ id, state, identity, path }) => ({
          id,
          state,
          identity,
          path,
        })),
      });
  }
  return { items, total };
}

/** `entries` in runs of `size`, one run at a time. */
function* chunks<T>(entries: Iterable<T>, size: number): Generator<T[]> {
  let run: T[] = [];
  for (const entry of entries) {
    run.push(entry);
    if (run.length === size) {
      yield run;
      run = [];
    }
  }
  if (run.length) yield run;
}

/** One entry of `state` counted in `counts`. */
const count = (counts: ProgressCounts, state: EntryProgressState) => {
  if (state !== "disabled") counts.total++;
  counts[state]++;
};

/** One pass over the chosen version's entries: progress, groups, the items
 * still to build and one page of rows. Memory is one page plus the groups.
 * `toBuild` is given each entry still to build, in version order, as this
 * pass judged it (the build order of the same read). */
export function statusFrom(
  store: ArchitectureStore,
  snapshot: PlanReading,
  code: PlanCode,
  page: StatusPage,
  toBuild?: (entry: ToBuild) => void,
): PlanVersionStatus {
  const db = store.db;
  const offset = pageArgument(page.offset, 0, Number.MAX_SAFE_INTEGER);
  const limit = Math.max(1, pageArgument(page.limit, 100, 1000));
  // A finished version is shown in its own shape (`plan-version-shape.ts`).
  const { version: chosen, plan: shape } = versionShape(
    store,
    snapshot,
    page.version,
  );
  if (page.version && !chosen)
    throw new PlanVersionError(
      "invalid-input",
      `No plan version ${page.version}.`,
    );
  let version: PlanVersionStatus["version"] = null;
  if (chosen) {
    // Entries are read a chunk at a time, with their records, satisfiers,
    // parts and code links read together; the judge (one for the whole
    // version, so its memo and order are as before) asks the chunk first.
    let near = {
      records: shape.records,
      links: new Map<string, ItemLink[]>(),
      entries: new Map<string, PlanVersionEntry>(),
    };
    const linksOf = (id: string) => near.links.get(id) ?? code.linksOf(id);
    const judge = progressContext(
      {
        record: (id) => near.records.progressFacts(id),
        satisfiersOf: (id) => near.records.satisfiersOf(id),
        partsOf: (id) => near.records.partsOf(id),
        firstPartOf: (id) => near.records.firstPartOf(id),
      },
      linksOf,
      (id) => near.entries.get(id) ?? table.versionEntry(db, chosen.id, id),
    );
    const progress = emptyCounts();
    const groups = new Map<string, ProgressCounts>();
    const listedItems: string[] = [];
    const items: PlanVersionItem[] = [];
    let matching = 0;
    // The entries' digest made in the same pass.
    const digest = entriesDigester();
    for (const chunk of chunks(table.versionEntries(db, chosen.id), 256)) {
      const ids = chunk.map((entry) => entry.item);
      near = {
        records: shape.records.near(ids),
        links: code.linksNear(ids),
        entries: new Map(chunk.map((entry) => [entry.item, entry])),
      };
      for (const entry of chunk) {
        digest.add(entry);
        const links = near.links.get(entry.item)!;
        const state = judge.state(entry.item);
        let counts = groups.get(entry.group);
        if (!counts) groups.set(entry.group, (counts = emptyCounts()));
        count(progress, state);
        count(counts, state);
        const left = state === "planned" || state === "unverified";
        if (left) {
          if (listedItems.length < listedToBuild) listedItems.push(entry.item);
          toBuild?.({ item: entry.item, group: entry.group, state });
        }
        if (page.toBuildOnly && !left) continue;
        const index = matching++;
        if (index < offset || index >= offset + limit) continue;
        const row = itemRow(near.records, entry, state, links);
        // Built through other records: name them and their code.
        if (state === "built" && !links.length) {
          const through = [
            ...near.records.satisfiersOf(entry.item),
            ...near.records.partsOf(entry.item),
          ]
            .filter((id) => judge.state(id) === "built")
            .slice(0, 5);
          if (through.length)
            row.builtThrough = through.map((id) => ({
              item: id,
              title: near.records.record(id)?.title ?? "",
              links: linksOf(id)
                .slice(0, 3)
                .map(({ identity, path }) => ({ identity, path })),
            }));
        }
        // Made of parts and not built yet: name the parts it waits on.
        if (state === "planned" || state === "unverified") {
          const waiting = judge
            .countedParts(entry.item)
            .map((id) => ({ id, part: judge.state(id) }))
            .filter(
              ({ part }) =>
                part !== "built" &&
                part !== "accepted" &&
                part !== "dropped" &&
                part !== "disabled",
            );
          if (waiting.length) {
            row.missingParts = waiting.slice(0, 5).map(({ id, part }) => ({
              item: id,
              title: near.records.record(id)?.title ?? "",
              state: part,
            }));
            row.missingPartsTotal = waiting.length;
          }
        }
        const record = links.length
          ? undefined
          : near.records.record(entry.item);
        const proposal =
          record && code.graph && code.view
            ? proposeLink(code.graph, code.view, record)
            : null;
        if (proposal) row.proposal = proposal;
        items.push(row);
      }
    }
    const missing =
      chosen.status === "open"
        ? missingCode(snapshot.records, code, (id) =>
            table.versionEntry(db, chosen.id, id),
          )
        : { items: [], total: 0 };
    version = {
      ...chosen,
      entriesDigest: digest.value(),
      progress,
      groups: [...groups]
        .slice(0, listedGroups)
        .map(([group, progress]) => ({ group, progress })),
      groupsTotal: groups.size,
      toBuild: listedItems,
      toBuildTotal: progress.planned + progress.unverified,
      missingCode: missing.items,
      missingCodeTotal: missing.total,
      items,
      itemsTotal: matching,
      offset,
      nextOffset:
        offset + items.length < matching ? offset + items.length : null,
    };
  }
  return {
    schema: planVersionsSchema,
    revision: snapshot.revision,
    versions: table.versionsPage(
      db,
      pageArgument(page.versionsOffset, 0, Number.MAX_SAFE_INTEGER),
      Math.max(1, pageArgument(page.versionsLimit, 20, 1000)),
    ),
    versionsTotal: table.versionCount(db),
    version,
    graph: code.summary,
  };
}

/** A page of every version, newest first, with each one's item count (the
 * rows `status` lists), and how many there are. Reads no code. */
export async function planVersionsPage(
  input: CodeLinkOptions,
  offset: number,
  limit: number,
): Promise<Pick<PlanVersionStatus, "versions" | "versionsTotal">> {
  const root = await projectRoot(input.root);
  // The page and its count in one read transaction: a version started
  // between them is in both or neither.
  return withStore(root, false, input.writer, (store) =>
    store
      ? readPlanAt(store, () => ({
          versions: table.versionsPage(store.db, offset, limit),
          versionsTotal: table.versionCount(store.db),
        }))
      : { versions: [], versionsTotal: 0 },
  );
}

export type PlanVersionStatusInput = CodeLinkOptions & StatusPage;
/** A version's items with their state now, and progress per version and group. */
export async function planVersionStatus(
  input: PlanVersionStatusInput = {},
): Promise<PlanVersionStatus> {
  return withPlan({ ...input, orEmpty: true }, false, (store, snapshot, code) =>
    statusFrom(store, snapshot, code, input),
  );
}

type PlannedItem = PlanRecordInput & { group?: string | undefined };
export type PlanVersionChange =
  | {
      action: "start";
      id: string;
      title?: string;
      note?: string;
      /** Records to plan into the new version. */
      items?: PlannedItem[];
      /** A design document whose headings are planned as records too
       * (plan-from-document.ts). */
      fromDocument?: string;
      /** The revision the document was read at: one changed since then is
       * refused, as a document edit begun from it would be. */
      fromDocumentRevision?: string;
    }
  | {
      action: "plan";
      /** Records to plan; new ones (with a title) are created, and a note
       * or connections given here are written to the record. */
      items: (PlannedItem & ShownEntry)[];
      /** A design document whose headings are planned as records too
       * (plan-from-document.ts). */
      fromDocument?: string;
      /** The revision the document was read at: one changed since then is
       * refused, as a document edit begun from it would be. */
      fromDocumentRevision?: string;
    }
  | {
      /** `disable` switches an optional entry off for this version (shown,
       * not counted, never blocking finish); `select` plans it again. */
      action: "drop" | "carry" | "replan" | "disable" | "select";
      item: string;
      reason?: string;
      /** The entry as the caller showed it (`PlanVersionItem.entry`): the
       * change is refused, changing nothing, when the entry changed since. */
      expectedEntry?: string;
    }
  | {
      action: "finish";
      next: { id: string; title?: string; note?: string };
      /** Carry into `next`, or drop, every item neither built, dropped nor
       * carried (with `reason`), in the same change. */
      rest?: "carry" | "drop";
      reason?: string;
      /** The version's entries as the caller showed them
       * (`entriesDigest`): refused, changing nothing, when any changed. */
      expectedEntries?: string;
    };
export type ChangePlanVersionInput = CodeLinkOptions &
  PlanVersionChange & {
    /** Studio passes its own service so the write goes through its writer. */
    studio?: StudioService;
    /** Who made the change, shown with the revision (default: Studio). */
    source?: string;
    /** The version the caller showed as open: a change to the open version
     * is refused, changing nothing, when another version is open now. */
    expectedVersion?: string;
  } & Omit<StatusPage, "version">;

const bare = (id: string) => id.replace(/^plan:/, "");
/** A planned item's entry as the caller showed it (`PlanVersionItem.entry`),
 * or null when it was not in the version. */
type ShownEntry = { expectedEntry?: string | null | undefined };
const entryInput = (
  i: { item: string; group?: string | undefined } & ShownEntry,
) => ({
  item: i.item,
  group: i.group,
  ...(i.expectedEntry !== undefined ? { expectedEntry: i.expectedEntry } : {}),
});

/** What a write of the plan's records uses from its caller. */
export type RecordWriteInput = CodeLinkOptions & {
  studio?: StudioService;
  source?: string;
};

/** Writes records changed by `items` as a plan checkpoint (only when they
 * change), returning the plan revision to use afterwards. */
/** The plan a change starts from: the head plan, or an empty one when the
 * project has no records yet (its first change creates the plan). */
/** A record an imported plan document defines alone, where it is. */
export interface ImportedRecord {
  item: PlanItem;
  document: string;
  position: number;
}

/** The native plan's pages a change reads (`documents`, its paths): those
 * holding a record `named` (every definition), or one whose text names a
 * record `renamed` away (a link, parent or baseline), from the rows. */
function touchedPages(
  store: ArchitectureStore,
  documents: readonly string[],
  named: readonly string[],
  renamed: readonly string[],
): { pages: Set<string>; named: Set<string> } {
  const native = nativeSql(documents, "document");
  const holding = store.db.prepare(
    `SELECT DISTINCT document FROM plan_records WHERE id = ? AND ${native}`,
  );
  const naming = store.db.prepare(
    `SELECT DISTINCT document FROM plan_records WHERE ${native} AND instr(${exactBody("plan_records")}, ?) > 0`,
  );
  const pages = new Set<string>(),
    held = new Set<string>();
  for (const id of new Set(named.map(bare)))
    for (const r of holding.all(id)) {
      pages.add(String(r.document));
      held.add(id);
    }
  for (const id of new Set(renamed.map(bare)))
    for (const r of naming.all(JSON.stringify("plan:" + id)))
      pages.add(String(r.document));
  return { pages, named: held };
}

/** Whether the rows hold every native page of `revision` as it is: a
 * page's facts (`factsRule`) at its content's hash, which the rows keep for
 * a page they read as a plan. A page they could not read so (a plan
 * spelt otherwise, or not a valid plan) is read with the whole plan. */
function pagesProjected(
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

/** A plan read in part (`readPlanDocument` with pages), with where its
 * records sit in the whole plan and the parents its records reach outside
 * it, from the rows. */
function partOfPlan(
  store: ArchitectureStore,
  read: PlanSnapshot,
): PlanSnapshot {
  const layout = read.layout ?? [];
  const native = nativeSql(
    layout.map((d) => d.path),
    "document",
  );
  const sizes = new Map(
    store.db
      .prepare(
        `SELECT document, count(*) AS n FROM plan_records WHERE ${native} GROUP BY document`,
      )
      .all()
      .map((r) => [String(r.document), Number(r.n)] as const),
  );
  // Each page read: where its records start in the part and in the whole.
  const spans: { at: number; whole: number; length: number }[] = [];
  const starts = new Map<string, number>();
  let at = 0,
    whole = 0;
  for (const d of layout) {
    const length = d.ids?.length ?? sizes.get(d.path) ?? 0;
    starts.set(d.path, whole);
    if (d.ids) {
      spans.push({ at, whole, length });
      at += length;
    }
    whole += length;
  }
  const positionOf = (index: number) => {
    const span = spans.find((s) => index >= s.at && index < s.at + s.length);
    return span ? span.whole + index - span.at : whole + index - at;
  };
  // Parents outside the part: the last definition with one, as a map of
  // the whole plan's parents keeps it.
  const parentOf = store.db.prepare(
    `SELECT parent, document, position FROM plan_records WHERE id = ? AND ${native} AND parent IS NOT NULL AND parent <> '' ORDER BY document DESC, position DESC LIMIT 1`,
  );
  const held = new Set(read.plan.items.map((i) => "plan:" + i.id));
  const parentsOutside = new Map<
    string,
    { parent: string; position: number }
  >();
  const pending = read.plan.items.flatMap((i) => (i.parent ? [i.parent] : []));
  while (pending.length) {
    const id = pending.pop()!;
    if (held.has(id) || parentsOutside.has(id) || !id.startsWith("plan:"))
      continue;
    const row = parentOf.get(id.slice(5));
    if (typeof row?.parent !== "string") continue;
    parentsOutside.set(id, {
      parent: row.parent,
      position: (starts.get(String(row.document)) ?? 0) + Number(row.position),
    });
    pending.push(row.parent);
  }
  return { ...read, positionOf, parentsOutside };
}

/** The head plan to change, and for the IDs `named` that it does not hold,
 * the imported plan documents that define each (`elsewhere`) and the record
 * where exactly one does (`imported`). */
export async function planToChange(
  input: RecordWriteInput,
  named: readonly string[] = [],
  /** Read only the pages the change touches (`touchedPages`): those
   * holding a record `named`, or one that names a record `renamed` away. */
  part?: { renamed: readonly string[] },
) {
  const root = await projectRoot(input.root);
  const elsewhere = new Map<string, string[]>();
  const imported = new Map<string, ImportedRecord>();
  const snapshot = await withStore(
    root,
    false,
    input.writer,
    (store): PlanSnapshot => {
      // The pages chosen from rows of the revision read, while they are
      // (else the plan is read whole); the records named that the rows hold.
      let held: ReadonlySet<string> = new Set();
      const revision = store && storeActiveRevisionId(store);
      const pages =
        part && store && revision
          ? (documents: readonly string[]) => {
              const chosen = readWhileCurrent(
                store.db,
                () =>
                  planRowsFresh(store.db) &&
                  storeActiveRevisionId(store) === revision,
                () =>
                  pagesProjected(store, revision, documents)
                    ? touchedPages(store, documents, named, part.renamed)
                    : null,
              )?.value;
              if (!chosen) return null;
              held = chosen.named;
              return chosen.pages;
            }
          : undefined;
      let read = readPlanDocument(store, pages);
      // A named record the rows hold that the pages read lack: the plan
      // moved between, so it is read whole.
      if (
        read &&
        [...held].some((id) => !read!.plan.items.some((i) => i.id === id))
      )
        read = readPlanDocument(store);
      const snapshot = (store && read?.layout?.some((d) => !d.ids)
        ? partOfPlan(store, read)
        : read) ?? {
        revision: (store && storeActiveRevisionId(store)) ?? "",
        plan: { schema: "pymtheg.plan/v1", items: [] },
      };
      if (!store || !planRowsFresh(store.db)) return snapshot;
      const native = new Set(snapshot.plan.items.map((i) => i.id));
      const rows = store.db.prepare(
        `SELECT document, position, body FROM plan_records WHERE id = ? AND NOT ${nativeSql(
          (snapshot.layout ?? []).map((d) => d.path),
          "document",
        )} ORDER BY document, position`,
      );
      for (const id of new Set(named.map(bare)))
        if (!native.has(id)) {
          const found = rows.all(id);
          const documents = [...new Set(found.map((r) => String(r.document)))];
          if (documents.length) elsewhere.set(id, documents);
          if (found.length === 1)
            imported.set(id, {
              item: JSON.parse(String(found[0]!.body)) as PlanItem,
              document: String(found[0]!.document),
              position: Number(found[0]!.position),
            });
        }
      return snapshot;
    },
  );
  return { root, snapshot, elsewhere, imported };
}

/** Each item's code links now, for the baselines of items a change plans
 * (none before the project has a plan). */
async function linksNow(input: ChangePlanVersionInput, items: string[]) {
  try {
    // Read as `planToChange` loaded it: the save loads the folder again
    // under the design lock and refuses a plan changed since.
    return await withPlan(
      { ...input, orEmpty: true, designLoaded: true },
      false,
      (_s, _p, code) =>
        new Map(items.map((item) => [item, code.linksOf(item)])),
    );
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return new Map<string, ItemLink[]>();
    throw error;
  }
}

/** The record field each change input writes. */
const writes: Partial<Record<keyof PlanRecordInput, keyof PlanItem>> = {
  title: "title",
  note: "detail",
  kind: "kind",
  acceptance: "acceptance",
  owner: "owner",
  parent: "parent",
  requires: "requires",
  location: "location",
  status: "status",
  connections: "links",
  disconnect: "links",
};
/** The fields a change writes, as they stand in `plan` before it (an absent
 * record is null). Another writer changing one of them is a real conflict;
 * a change to any other field or record is not. */
const touchedRecords = (
  plan: readonly PlanItem[],
  items: readonly PlanRecordInput[],
) =>
  items.map((input) => {
    const record = plan.find((r) => r.id === input.item);
    if (!record) return null;
    return Object.entries(writes)
      .filter(([key]) => input[key as keyof PlanRecordInput] !== undefined)
      .map(([, field]) => record[field] ?? null);
  });

/** Whether a change left the plan's records as they were: the same
 * records in the same order, a record it did not edit being the object the
 * plan was read as (`planRecords` copies only what it edits). */
const sameRecords = (next: readonly PlanItem[], read: readonly PlanItem[]) =>
  next.length === read.length &&
  next.every(
    (item, i) =>
      item === read[i] || JSON.stringify(item) === JSON.stringify(read[i]),
  );

/** Saves the plan with `items` as one checkpoint, with `inTransaction`
 * written in the same transaction: a refusal there saves neither. */
export async function saveRecords(
  input: RecordWriteInput,
  root: string,
  snapshot: PlanSnapshot,
  items: PlanItem[],
  label: string,
  inTransaction: NonNullable<CheckpointOptions["inTransaction"]>,
  /** Records renamed by this save (`renameFrom`): the review gates that
   * name them follow, in the same checkpoint. */
  renames: readonly { from: string; to: string }[] = [],
): Promise<string> {
  const fields = { ...snapshot.plan } as Record<string, unknown>;
  delete fields.items;
  // A plan past one page, or already kept in pages, is written by page
  // (plan-pages.ts): only the pages whose text changes, in one checkpoint.
  const paged = planPagesFor(
    snapshot.layout ?? [],
    items,
    fields,
    new Map(snapshot.plan.items.map((i) => [i.id, i])),
    new Set(snapshot.taken),
  );
  const held = new Map((snapshot.layout ?? []).map((d) => [d.path, d.hash]));
  const changed = paged?.pages
    .filter((p) => p.changed)
    .map((p) => ({ path: p.path, text: pageText(fields, p.items) }));
  // The edit's own document: a changed page, else one the change removes
  // (saved empty, then removed with the rest), so no unchanged page is
  // written again.
  const removedPage = paged?.remove.find((p) => p !== nativePlanPath);
  const primary = paged
    ? (changed![0] ??
      (removedPage
        ? { path: removedPage, text: pageText(fields, []) }
        : {
            path: paged.pages[0]!.path,
            text: pageText(fields, paged.pages[0]!.items),
          }))
    : undefined;
  const pageEdits = (documents: ArchitectureDocument[]) => {
    if (!paged) return documents;
    const nativeNow = new Set(
      nativePlanDocuments(
        documents.map((d) => d.path),
        () => documents.find((d) => d.path === sourceRegistryPath)?.text,
      ),
    );
    // Written from the plan as read (the edited page is checked by the
    // edit itself, and here already holds its new text): any native plan document changed since
    // is a lost race, made again from a fresh read.
    for (const d of documents)
      if (
        d.path !== primary!.path &&
        (held.has(d.path) || nativeNow.has(d.path)) &&
        held.get(d.path) !== documentHash(undefined, d)
      )
        throw new StaleRevision(
          "The plan changed while these records were prepared.",
        );
    // A page removed since is a lost race too (written again, it would
    // bring back what the other writer removed).
    for (const path of held.keys())
      if (!documents.some((d) => d.path === path))
        throw new StaleRevision(
          "The plan changed while these records were prepared.",
        );
    const replaced = new Map(changed!.map((p) => [p.path, p.text]));
    const gone = new Set(paged.remove);
    const kept = documents
      .filter((d) => !gone.has(d.path))
      .map((d) =>
        replaced.has(d.path)
          ? { path: d.path, text: replaced.get(d.path)! }
          : d,
      );
    const added = changed!
      .filter((p) => !documents.some((d) => d.path === p.path))
      .map(({ path, text }) => ({ path, text }));
    return withNativeDocuments([...kept, ...added], paged.paths);
  };
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  try {
    const saved = await studio.editArchitectureDocument(
      service,
      snapshot.revision,
      primary?.path ?? nativePlanPath,
      primary?.text ?? pageText(snapshot.plan, items),
      label,
      input.signal ?? new AbortController().signal,
      false,
      inTransaction,
      input.source,
      paged || renames.length
        ? (documents) => {
            const next = pageEdits(documents);
            return renames.length ? renameInGates(next, renames) : next;
          }
        : undefined,
    );
    return saved.id;
  } catch (error) {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict) {
      // The plan text was made from `snapshot`: a plan document changed
      // since is a lost race for it, made again from a fresh read.
      const cause =
        error instanceof DocumentChanged
          ? new StaleRevision(error.message)
          : error;
      throw retryableWhenStale(
        new PlanVersionError(
          "conflict",
          cause instanceof StaleRevision
            ? "The plan changed while these records were prepared; nothing was saved. Read the version again and retry."
            : error.message,
        ),
        cause,
      );
    }
    throw error;
  } finally {
    if (!input.studio) await studio.close(service);
  }
}

/** The checkpoint name for records planned into a version: the version and
 * how many records, never the records themselves (a checkpoint name has at
 * most 160 characters). */
async function recordsLabel(
  input: ChangePlanVersionInput,
  root: string,
  count: number,
) {
  const version =
    input.action === "start"
      ? input.id
      : await withStore(
          root,
          false,
          input.writer,
          (store) => (store ? table.openVersion(store.db)?.id : undefined),
          false,
          // As `planToChange` loaded it (see linksNow).
          true,
        );
  const name = !version
    ? "(none open)"
    : version.length > 60
      ? version.slice(0, 59) + "…"
      : version;
  return `Plan version ${name}: ${count} record${count === 1 ? "" : "s"}`;
}

/** Refuses a change made for `expected` when it is no longer the open
 * version (another client finished it, say); read inside the change's write. */
function requireExpectedOpen(db: Database, expected: string | undefined) {
  if (expected === undefined) return;
  const open = table.openVersion(db)?.id;
  if (open !== expected)
    throw new PlanVersionError(
      "version-changed",
      `Version ${expected} is no longer the open version${open ? ` (${open} is)` : ""}; nothing was changed. Read the versions again and retry.`,
    );
}

/** Most code selectors one plan change links. */
const codeLimit = 200;

/** The code links planned items ask for (`code`), checked as single adds
 * are, each against its record as this change leaves it. Refused, saving
 * nothing, when any selector cannot be linked. */
async function recordCode(
  input: CodeLinkOptions,
  root: string,
  next: readonly PlanItem[],
  items: readonly { item: string; code?: string[] | undefined }[],
  imported: ReadonlyMap<string, ImportedRecord> = new Map(),
  /** A record's position in the whole plan when `next` is part of it. */
  positionOf: (index: number) => number = (index) => index,
) {
  const pairs = items.flatMap((i) => {
    if (!i.code) return [];
    const position = next.findIndex((r) => r.id === i.item);
    // A record an imported document defines is linked where it is.
    const there = position < 0 ? imported.get(i.item) : undefined;
    const record =
      position >= 0
        ? planEntity(next[position]!, nativePlanPath, positionOf(position))
        : there && planEntity(there.item, there.document, there.position);
    return record ? i.code.map((selector) => ({ record, selector })) : [];
  });
  if (pairs.length > codeLimit)
    throw new PlanVersionError(
      "invalid-input",
      `One change links at most ${codeLimit} code selectors; split it.`,
    );
  const { ready, refused } = await prepareRecordCode(root, pairs, input);
  if (refused.length)
    throw new PlanVersionError(
      "code-refused",
      `Code could not be linked, so nothing was saved: ${refused
        .slice(0, 10)
        .map((r) => `${bare(r.record)} ${r.selector}: ${r.message}`)
        .join(" ")}`,
      [...new Set(refused.map((r) => bare(r.record)))],
    );
  return ready;
}

/** Applies one change (`applyPlanVersionChange`); the reply also names
 * any path the shared design and a private source both hold
 * (design-local.ts), which the change kept shared. */
export async function changePlanVersion(input: ChangePlanVersionInput): Promise<
  PlanVersionStatus & {
    checkpoint: string | null;
    privateConflicts?: string[];
    fromDocument?: DocumentRecords;
  }
> {
  // A document's headings, planned as records with the items given (an
  // item given for the same record adds to what its heading says).
  let fromDocument: DocumentRecords | undefined;
  if (
    (input.action === "start" || input.action === "plan") &&
    input.fromDocument
  ) {
    const found = await documentRecords(
      input,
      input.fromDocument,
      input.fromDocumentRevision,
    );
    fromDocument = found.report;
    const given = new Map(
      (input.items ?? []).map((i) => [bare(i.item), i] as const),
    );
    input = {
      ...input,
      items: [
        ...found.inputs.map((i) => ({ ...i, ...given.get(i.item) })),
        ...(input.items ?? []).filter(
          (i) => !found.inputs.some((f) => f.item === bare(i.item)),
        ),
      ],
    };
  }
  const result = {
    ...(await applyPlanVersionChange(input)),
    ...(fromDocument ? { fromDocument } : {}),
  };
  const conflicts = await privateConflictsAt(
    await projectRoot(input.root),
    input.writer,
  );
  return conflicts.length ? { ...result, privateConflicts: conflicts } : result;
}

/** The record inputs that plan a head document's headings, and what they
 * do (plan-from-document.ts). */
async function documentRecords(
  input: ChangePlanVersionInput,
  path: string,
  /** The revision the document was read at (see `fromDocumentRevision`). */
  shown: string | undefined,
) {
  return withStore(
    await projectRoot(input.root),
    false,
    input.writer,
    (store) => {
      const head = store && storeActiveRevisionId(store);
      if (!store || !head || !storeHasDocument(store, path, head))
        throw new PlanVersionError(
          "invalid-input",
          `No design document ${path}. Give a document path as read_architecture lists it (documents section), after importing it.`,
        );
      // As a document edit begun from that revision: its text then and now.
      if (
        shown !== undefined &&
        shown !== head &&
        storeDocumentHashes(store, shown).get(path) !==
          storeDocumentHashes(store, head).get(path)
      )
        throw new PlanVersionError(
          "conflict",
          `${path} changed since revision ${shown}, where it was read; nothing was planned. Read the document again and plan from what it says now.`,
        );
      const index = readStoreIndexKept(store, head)!;
      const ids = new Set(index.entities.map((e) => e.id));
      const found = documentRecordInputs(
        readStoreDocument(store, head, path),
        storeHasDocument(store, headingRegistryPath, head)
          ? readStoreDocument(store, head, headingRegistryPath)
          : undefined,
        readPlanDocument(store)?.plan.items ?? [],
        (id) => ids.has(id),
      );
      // Planning a private source's document is the user's own act; the
      // reply says the records it makes are shared and carry its text.
      const local = localPaths(
        sourceRegistry(
          storeHasDocument(store, sourceRegistryPath, head)
            ? [readStoreDocument(store, head, sourceRegistryPath)]
            : [],
        ),
        [path],
      );
      const carried = [...found.report.created, ...found.report.updated];
      if (local.has(path) && carried.length)
        found.report.privateText = `${path} is a document of a private source, which stays on this machine, but the records planned from it (${carried.slice(0, 5).join(", ")}${carried.length > 5 ? ", …" : ""}) are shared: they carry its headings and text into the design folder and its exports.`;
      return found;
    },
  );
}

/** Moves a renamed record's version entries and code links to its new ID;
 * a link that had reviewed the record keeps that review under the new ID. */
function renameStored(
  target: table.VersionTarget,
  items: readonly PlanItem[],
  from: string,
  to: string,
) {
  table.renameItemIn(target, from, to);
  const old = items.find((i) => i.id === from);
  const before = old && [reviewHash(old), contentHash(old)];
  renameCodeLinksIn(target.db, target.recorded, from, to, (hash) =>
    old && before!.includes(String(hash))
      ? reviewHash(renamedRecord(old, to))
      : hash,
  );
}

/** Applies one change and returns the status of the version changed (or
 * started). A change that edits records saves them and the version change
 * as one checkpoint transaction, so a refused or interrupted change saves
 * nothing; any other change is one table transaction. */
async function applyPlanVersionChange(
  input: ChangePlanVersionInput,
): Promise<PlanVersionStatus & { checkpoint: string | null }> {
  // A new version names a design folder: refused before any transaction.
  const newId =
    input.action === "start"
      ? input.id
      : input.action === "finish"
        ? input.next.id
        : undefined;
  const nameProblem =
    newId !== undefined && fileNameProblem(newId, "The version name");
  if (nameProblem) throw new PlanVersionError("invalid-input", nameProblem);
  const items =
    input.action === "start" || input.action === "plan"
      ? (input.items ?? []).map((i) => ({ ...i, item: bare(i.item) }))
      : [];
  // The code links of planned items (`code`), checked before the save and
  // written in its transaction.
  let coded: { key: string; value: Record<string, unknown> }[] = [];
  const writeCode = (target: table.VersionTarget) =>
    writeCodeLinksIn(
      target.db,
      target.recorded,
      coded.map((c) => ({ ...c, onlyIfAbsent: true })),
    );
  // Another writer's save between reading the plan and saving it is
  // rebased: the change is made again on the newer plan, unless a field it
  // writes changed meanwhile (a real conflict, refused).
  for (
    let attempt = 1, first: ReturnType<typeof touchedRecords> | undefined;
    items.length && (input.action === "start" || input.action === "plan");
    attempt++
  ) {
    const { root, snapshot, elsewhere, imported } = await planToChange(
      input,
      items.flatMap((i) => [
        i.item,
        ...(i.connections ?? []).map((c) => c.to),
        ...(typeof i.parent === "string" ? [i.parent] : []),
        ...(i.renameFrom ? [i.renameFrom] : []),
      ]),
      { renamed: items.flatMap((i) => (i.renameFrom ? [i.renameFrom] : [])) },
    );
    const touched = touchedRecords(snapshot.plan.items, items);
    if (first && JSON.stringify(touched) !== JSON.stringify(first))
      throw new PlanVersionError(
        "conflict",
        "Another change edited the same fields of these records while they were prepared; nothing was saved. Read the records again and retry.",
      );
    first ??= touched;
    // Refuses an unknown record with no title before anything is written.
    const next = planRecords(
      snapshot.plan.items,
      items,
      snapshot.revision,
      (id) => elsewhere.get(id) ?? [],
      snapshot.parentsOutside && snapshot.positionOf
        ? {
            parentsOutside: snapshot.parentsOutside,
            positionOf: snapshot.positionOf,
          }
        : undefined,
    );
    coded = await recordCode(
      input,
      root,
      next,
      items,
      imported,
      snapshot.positionOf,
    );
    if (!sameRecords(next, snapshot.plan.items)) {
      const links = await linksNow(
        input,
        items.map((i) => i.item),
      );
      const linksOf = (item: string) => links.get(item) ?? [];
      const entries = items.map(entryInput);
      const action = input;
      let changed: PlanVersion | undefined;
      let checkpoint: string;
      try {
        checkpoint = await saveRecords(
          input,
          root,
          snapshot,
          next,
          await recordsLabel(input, root, items.length),
          (db, recorded, saved) => {
            if (action.action === "plan")
              requireExpectedOpen(db, input.expectedVersion);
            const target = { db, recorded };
            // A record renamed (plan-from-document.ts) keeps its version
            // entries and code links, under its new ID.
            for (const item of items)
              if (item.renameFrom)
                renameStored(
                  target,
                  snapshot.plan.items,
                  bare(item.renameFrom),
                  item.item,
                );
            changed =
              action.action === "start"
                ? table.startVersionIn(
                    target,
                    { ...action, startedFrom: saved },
                    entries,
                    linksOf,
                  )
                : table.planItemsIn(target, entries, linksOf);
            writeCode(target);
          },
          items.flatMap((i) =>
            i.renameFrom ? [{ from: bare(i.renameFrom), to: i.item }] : [],
          ),
        );
      } catch (error) {
        if (staleConflict(error) && attempt < staleAttempts) continue;
        throw error;
      }
      // The save has just loaded and written the folder under the lock.
      return {
        ...(await planVersionStatus({
          ...input,
          version: changed!.id,
          designLoaded: true,
        })),
        checkpoint,
      };
    }
    break;
  }
  const checkpoint: string | null = null;
  // A version can start before the project has its first record.
  const orEmpty = input.action === "start";
  return withPlan({ ...input, orEmpty }, true, (store, snapshot, code) => {
    const unknown = items
      .filter((i) => !snapshot.records.record(i.item))
      .map((i) => i.item);
    if (unknown.length)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${unknown.join(", ")}. Give a title to create it.`,
        unknown,
      );
    if (input.action !== "start")
      requireExpectedOpen(store.db, input.expectedVersion);
    const entries = items.map(entryInput);
    let changed: PlanVersion;
    switch (input.action) {
      case "start":
        changed = table.startVersion(
          store,
          { ...input, startedFrom: snapshot.revision },
          entries,
          code.linksOf,
          writeCode,
        );
        break;
      case "plan":
        changed = table.planItems(store, entries, code.linksOf, writeCode);
        break;
      case "drop":
      case "carry":
      case "replan":
      case "disable":
      case "select":
        changed = table.setEntryState(
          store,
          bare(input.item),
          (
            {
              drop: "dropped",
              carry: "carried",
              replan: "planned",
              disable: "disabled",
              select: "planned",
            } as const
          )[input.action],
          input.reason,
          input.expectedEntry,
        );
        break;
      case "finish": {
        // What a finish records as built is kept for good: it is read only
        // from a graph current for every file, and no entry it records as
        // built may have a link the graph could not verify. Failed files
        // elsewhere in the project do not stop it.
        if (code.summary?.staleFiles.length)
          throw new PlanVersionError(
            "graph-not-current",
            "Files changed since the code was last indexed, so finish cannot tell what is built; nothing was changed. Index the code, then finish again.",
            code.summary.staleFiles.slice(0, 20),
          );
        const failed = new Set(
          code.summary?.failedFiles.map((file) => file.path) ?? [],
        );
        changed = table.finishVersion(
          store,
          code.linksOf,
          (version) =>
            progressContext(snapshot.records, code.linksOf, (item) =>
              table.versionEntry(store.db, version, item),
            ),
          {
            ...input.next,
            startedFrom: snapshot.revision,
          },
          (link) => link.state === "unverifiable" || failed.has(link.path),
          input.expectedEntries,
          input.rest
            ? {
                state: input.rest === "carry" ? "carried" : "dropped",
                ...(input.reason ? { reason: input.reason } : {}),
              }
            : undefined,
        );
        break;
      }
    }
    return {
      ...statusFrom(store, snapshot, code, { ...input, version: changed.id }),
      checkpoint,
    };
  });
}

export interface PlanItemDetail {
  schema: typeof planVersionsSchema;
  revision: string;
  item: string;
  record: string;
  title: string;
  kind: string;
  owner: string;
  status: string;
  /** What the item is for (the record's detail text). */
  note: string;
  acceptance: string;
  /** Where the item is meant to live in code, when the plan says. */
  location?: PlanItem["location"];
  /** A question's answer: the settled records (an accepted decision) that
   * satisfy it. Empty while it is open; absent for other kinds. */
  answeredBy?: string[];
  /** Planned connections: this record's links, and records linking to it.
   * part-of is the record's parent (out) and its parts (in). */
  connections: { direction: "out" | "in"; kind: string; target: string }[];
  /**
   * Active code links now; `doc` is the linked declaration's doc comment, to
   * read beside the item's design note (`note`).
   */
  code: {
    id: string;
    state: string;
    identity: string;
    path: string;
    doc?: string;
  }[];
  /** One page of the versions that included the item, oldest first, with its
   * state there, and how many there are. */
  versions: {
    version: string;
    status: string;
    /** The record's ID there, when it had another (before a rename). */
    item?: string;
    group: string;
    state: EntryProgressState;
    reason?: string;
  }[];
  versionsTotal: number;
  /** The record's latest changes (up to 20), newest first, each with the
   * checkpoint that saved it, and how many there are. */
  changes: {
    checkpoint: string;
    label: string;
    created: string;
    change: string;
  }[];
  changesTotal: number;
  graph: GraphSummary | null;
}
export interface PlanItemDetailInput extends CodeLinkOptions {
  /** Record ID: `R1` or `plan:R1`. */
  item: string;
  /** Read the record as this version shaped it (default: the current plan). */
  version?: string;
  /** Version history page (default 0 and 100). */
  offset?: number;
  limit?: number;
}
const partOf = (item: PlanItem) => (item.parent ? [item.parent] : []);
/** The shown status of each code item (module, type, function, …): built,
 * planned or unverified from its code links, or superseded. */
export async function planCodeStatuses(input: CodeLinkOptions): Promise<{
  revision: string;
  statuses: Readonly<Record<string, CodeItemStatus>>;
}> {
  return withPlan(input, false, (store, snapshot, code, root) => {
    // Kept while the store and the graph are as they were read: a status
    // pass walks every record's parts, which a large plan pays per read.
    // After a save, carried with the records it can change judged again.
    const read = keptAnswer<StatusesRead>(
      root,
      "code statuses",
      () => {
        // Without the code links' mark, a link written since would not show.
        const mark = codeLinkMark(store.db);
        if (code.graphKey === null || mark === null) return null;
        const state = storeStateKey(root, store);
        return (
          state &&
          `${state}\u0000${code.graphKey}\u0000${snapshot.revision}\u0000${mark}`
        );
      },
      (earlier) => readCodeStatuses(store, snapshot, code, earlier),
    );
    return { revision: read.revision, statuses: read.statuses };
  });
}

/** Every question's answers in the current plan (`questionAnswers`), by
 * `plan:<ID>`: what open work and Studio read, so they agree with the
 * question's status. With `revision`, none (undefined) unless the plan read
 * is that revision's: a save landed since the caller read it. */
export async function planQuestionAnswers(
  input: CodeLinkOptions & { revision?: string },
): Promise<Map<string, string[]> | undefined> {
  return withPlan(input, false, (_store, plan, code) => {
    if (input.revision !== undefined && plan.revision !== input.revision)
      return undefined;
    const progress = progressContext(
      plan.records,
      code.linksOf,
      () => undefined,
    );
    const answers = new Map<string, string[]>();
    // The questions alone, read by kind in plan order.
    for (const record of plan.records.ofKinds(new Set(["question"])))
      answers.set(
        "plan:" + record.id,
        questionAnswers(plan.records, progress, record.id),
      );
    return answers;
  });
}

/** A record's latest changes, for its detail. */
function recordChangesPage(store: ArchitectureStore, id: string) {
  const page = recordHistory(store.db, id, 0, 20);
  return {
    changes: page.items.map(({ checkpoint, label, created, change }) => ({
      checkpoint,
      label,
      created,
      change,
    })),
    changesTotal: page.total,
  };
}

/** One planned item: its note, planned and code connections, and version history. */
export async function planItemDetail(
  input: PlanItemDetailInput,
): Promise<PlanItemDetail> {
  return withPlan(input, false, (store, current, code) => {
    const id = bare(input.item);
    const shaped = input.version
      ? versionShape(store, current, input.version)
      : { version: null, plan: current };
    if (input.version && !shaped.version)
      throw new PlanVersionError(
        "invalid-input",
        `No plan version ${input.version}.`,
      );
    const snapshot = shaped.plan;
    // Read in a named version, the item's status and answers use that
    // version's entries and baselines, as its status rows do.
    const versionId = shaped.version?.id;
    const entryOf = (item: string) =>
      versionId ? table.versionEntry(store.db, versionId, item) : undefined;
    const record = snapshot.records.record(id);
    if (!record)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${id}${input.version ? ` in version ${input.version}` : ""}.`,
        [id],
      );
    const links = code.linksOf(id);
    const shapes = new Map<string, PlanRecords>();
    const recordsIn = (version: string) => {
      let records = shapes.get(version);
      if (!records)
        shapes.set(
          version,
          (records = versionShape(store, current, version).plan.records),
        );
      return records;
    };
    // The versions it was in under this ID or an earlier one.
    const history = table.itemHistory(
      store.db,
      [id, ...(record.previousIds ?? [])],
      pageArgument(input.offset, 0, Number.MAX_SAFE_INTEGER),
      Math.max(1, pageArgument(input.limit, 100, 1000)),
    );
    return {
      schema: planVersionsSchema,
      revision: snapshot.revision,
      item: id,
      record: "plan:" + id,
      title: record.title,
      kind: record.kind,
      owner: record.owner,
      status: statusFromCode(record.kind)
        ? (new Map(
            codeItemStatuses(snapshot.records, code, [record], entryOf),
          ).get(id) ?? record.status)
        : record.status,
      note: record.detail,
      acceptance: record.acceptance,
      ...(record.location ? { location: record.location } : {}),
      ...(record.kind === "question"
        ? {
            // The rule the question's status reads (codeItemStatuses).
            answeredBy: questionAnswers(
              snapshot.records,
              progressContext(snapshot.records, code.linksOf, entryOf),
              id,
              entryOf,
            ),
          }
        : {}),
      connections: [
        ...partOf(record).map((target) => ({
          direction: "out" as const,
          kind: "part-of",
          target,
        })),
        ...record.links.map((l) => ({
          direction: "out" as const,
          kind: l.kind,
          target: l.target,
        })),
        ...snapshot.records.connectionsInto(id).map((c) => ({
          direction: "in" as const,
          kind: c.kind,
          target: c.from,
        })),
      ],
      code: links.map(({ id, state, identity, path, graphId }) => {
        const doc =
          code.graph && graphId
            ? (
                graphStore.getSymbol(code.graph, graphId)?.data as
                  | { doc?: unknown }
                  | undefined
              )?.doc
            : undefined;
        return {
          id,
          state,
          identity,
          path,
          ...(typeof doc === "string" ? { doc } : {}),
        };
      }),
      versions: history.rows.map(({ version, status, entry }) => ({
        version,
        status,
        // A version finished before a rename has the record's earlier ID.
        ...(entry.item !== id ? { item: entry.item } : {}),
        group: entry.group,
        // Read with the records as they were in that version (a decision
        // there may be a requirement now), as its status rows are.
        state: progressContext(recordsIn(version), code.linksOf, (item) =>
          table.versionEntry(store.db, version, item),
        ).state(entry.item),
        ...(entry.reason ? { reason: entry.reason } : {}),
      })),
      versionsTotal: history.total,
      ...recordChangesPage(store, id),
      graph: code.summary,
    };
  });
}

export interface PlanPageInput extends CodeLinkOptions {
  /** Page (default 0 and 100, at most 1000). */
  offset?: number;
  limit?: number;
}
const pageOf = (input: PlanPageInput) => ({
  offset: pageArgument(input.offset, 0, Number.MAX_SAFE_INTEGER),
  limit: Math.max(1, pageArgument(input.limit, 100, 1000)),
});

/** One page of the planned connections between items of a version (the
 * open one, else the latest), a record's parent as `part-of`; IDs as `R1`. */
export async function planVersionConnections(
  input: PlanPageInput & { version?: string },
): Promise<{
  total: number;
  items: { from: string; to: string; kind: string }[];
}> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current) => {
    const { version, plan } = versionShape(store, current, input.version);
    if (!version) return { total: 0, items: [] };
    const inVersion = (id: string) =>
      !!table.versionEntry(store.db, version.id, bare(id));
    let total = 0;
    const items: { from: string; to: string; kind: string }[] = [];
    for (const c of plan.records.planned()) {
      if (!inVersion(c.from) || !inVersion(c.to)) continue;
      if (total >= offset && items.length < limit)
        items.push({ from: bare(c.from), to: bare(c.to), kind: c.kind });
      total++;
    }
    return { total, items };
  });
}

/** One path's answer: a page of the records planned there (or under it
 * unless `exact`), as rows with their version state, and counts by state
 * over every match that is in the version. */
function atPathAnswer(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  versionId: string | undefined,
  path: string,
  exact: boolean,
  offset: number,
  limit: number,
  withCounts = true,
) {
  const page = plan.records.atPath(path, offset, limit, exact);
  const rows = inVersionRows(store, plan, code, versionId, page.items);
  const counts = emptyCounts();
  if (rows.version && withCounts) {
    const versionName = rows.version;
    const judge = progressContext(plan.records, code.linksOf, (id) =>
      table.versionEntry(store.db, versionName, id),
    );
    for (const record of plan.records.eachAtPath(path, exact)) {
      if (!table.versionEntry(store.db, versionName, record.id)) continue;
      const state = judge.state(record.id);
      if (state !== "disabled") counts.total++;
      counts[state]++;
    }
  }
  return { ...rows, total: page.total, counts };
}

export type AtPathAnswer = {
  total: number;
  /** By version state, over every match in the version (not only the page). */
  counts: ProgressCounts;
  items: PlannedRow[];
};
/** A record as a status row, with whether the version holds it, how many
 * parts it has, where it is planned to live and what it is part of. */
export type PlannedRow = PlanVersionItem & {
  inVersion: boolean;
  parts: number;
  path?: string;
  /** The record it is part of (`R1`). */
  parent?: string;
};
/** One page of the records planned at a project path, or under a folder
 * (only at the path with `exact`), with counts by version state (zero with
 * `counts: false`, which reads only the page and its total). */
export async function plannedAtPath(
  input: PlanPageInput & {
    path: string;
    version?: string;
    exact?: boolean;
    counts?: boolean;
  },
): Promise<{ version: string | null } & AtPathAnswer> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) =>
    atPathAnswer(
      store,
      versionShape(store, current, input.version).plan,
      code,
      input.version,
      input.path,
      !!input.exact,
      offset,
      limit,
      input.counts ?? true,
    ),
  );
}
/** `plannedAtPath` for several paths in one read: each path's first
 * `limit` rows, total and counts. */
export async function plannedAtPaths(
  input: PlanPageInput & {
    paths: string[];
    version?: string;
    exact?: boolean;
  },
): Promise<{ version: string | null; byPath: Record<string, AtPathAnswer> }> {
  const { limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { plan } = versionShape(store, current, input.version);
    const byPath: Record<string, AtPathAnswer> = {};
    let version: string | null = null;
    for (const path of new Set(input.paths)) {
      const { version: v, ...answer } = atPathAnswer(
        store,
        plan,
        code,
        input.version,
        path,
        !!input.exact,
        0,
        limit,
      );
      version = v;
      byPath[path] = answer;
    }
    return {
      version:
        version ?? table.chooseVersion(store.db, input.version)?.id ?? null,
      byPath,
    };
  });
}

/** Records as status rows with their state in a version (the open one,
 * else the latest): the entry's state when in it, else judged by the same
 * rules with no baseline (`inVersion` false). */
function inVersionRows(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  versionId: string | undefined,
  records: readonly PlanItem[],
) {
  const version = table.chooseVersion(store.db, versionId);
  const entryOf = (id: string) =>
    version ? table.versionEntry(store.db, version.id, id) : undefined;
  const judge = progressContext(plan.records, code.linksOf, entryOf);
  return {
    version: version?.id ?? null,
    items: records.map((record) => {
      const entry = entryOf(record.id);
      return {
        ...itemRow(
          plan.records,
          entry ?? { item: record.id, group: "" },
          judge.state(record.id),
          code.linksOf(record.id),
        ),
        inVersion: !!entry,
        parts: plan.records.partsCount(record.id),
        ...(record.location?.path ? { path: record.location.path } : {}),
        ...(record.parent ? { parent: bare(record.parent) } : {}),
      };
    }),
  };
}

/** One page of a record's parts (records whose parent is it). */
export async function plannedParts(
  input: PlanPageInput & { item: string },
): Promise<{ total: number; items: PlanItem[] }> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (_store, plan) =>
    plan.records.parts(input.item, offset, limit),
  );
}

export type CodeAtAnswer = {
  total: number;
  /** Counts by state over every match, not only the page. */
  counts: ProgressCounts;
  items: PlanVersionItem[];
};
/** One path's answer for `planItemsWithCodeAt`. */
function codeAtAnswer(
  store: ArchitectureStore,
  plan: PlanReading,
  code: PlanCode,
  version: PlanVersion | null,
  path: string,
  offset: number,
  limit: number,
): CodeAtAnswer {
  const counts = emptyCounts();
  if (!version) return { total: 0, counts, items: [] };
  const judge = progressContext(plan.records, code.linksOf, (id) =>
    table.versionEntry(store.db, version.id, id),
  );
  let total = 0;
  const items: PlanVersionItem[] = [];
  for (const record of recordsWithCodeAt(store.db, path)) {
    const entry = table.versionEntry(store.db, version.id, bare(record));
    if (!entry) continue;
    const state = judge.state(entry.item);
    if (state !== "disabled") counts.total++;
    counts[state]++;
    if (total >= offset && items.length < limit)
      items.push(itemRow(plan.records, entry, state, code.linksOf(entry.item)));
    total++;
  }
  return { total, counts, items };
}

/** One page of a version's items (the open one, else the latest) that have
 * code in a file or under a folder, as status shows them; a moved link
 * counts at the path it recorded until refreshed. */
export async function planItemsWithCodeAt(
  input: PlanPageInput & { path: string; version?: string },
): Promise<{ version: string | null } & CodeAtAnswer> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    return {
      version: version?.id ?? null,
      ...codeAtAnswer(store, plan, code, version, input.path, offset, limit),
    };
  });
}
/** `planItemsWithCodeAt` for several paths in one read: each path's first
 * `limit` rows, total and counts. */
export async function planItemsWithCodeAtPaths(
  input: PlanPageInput & { paths: string[]; version?: string },
): Promise<{ version: string | null; byPath: Record<string, CodeAtAnswer> }> {
  const { limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    const byPath: Record<string, CodeAtAnswer> = {};
    for (const path of new Set(input.paths))
      byPath[path] = codeAtAnswer(store, plan, code, version, path, 0, limit);
    return { version: version?.id ?? null, byPath };
  });
}

/** One page of the records, in any version or none, with an active code
 * link recorded in a file and, given `symbol` (a graph declaration id),
 * resolving to that declaration now: code built in a finished version keeps
 * its planned item and notes beside it. */
export async function recordsLinkedAt(
  input: PlanPageInput & { path: string; symbol?: string },
): Promise<{ total: number; items: string[] }> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, plan, code) => {
    let total = 0;
    const items: string[] = [];
    for (const record of recordsWithCodeAt(store.db, input.path)) {
      const id = bare(record);
      if (
        id === record ||
        !plan.records.record(id) ||
        (input.symbol !== undefined &&
          !code.linksOf(id).some((link) => link.graphId === input.symbol))
      )
        continue;
      if (total >= offset && items.length < limit) items.push(id);
      total++;
    }
    return { total, items };
  });
}

/** One page of a record's parts, each with its state in a version (the
 * open one, else the latest): its entry's state when it is in the version,
 * else judged by the same rules with no baseline (`inVersion` false). */
export async function plannedPartsInVersion(
  input: PlanPageInput & { item: string; version?: string },
): Promise<{
  version: string | null;
  total: number;
  items: (PlanVersionItem & { inVersion: boolean; parts: number })[];
}> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { plan } = versionShape(store, current, input.version);
    const parts = plan.records.parts(input.item, offset, limit);
    return {
      ...inVersionRows(store, plan, code, input.version, parts.items),
      total: parts.total,
    };
  });
}

/** One page of a version's items (the open one, else the latest) that have
 * no place yet: no active code link, no `location.path` and no parent (a
 * part goes with its parent). Rows as `plannedAtPath` gives them. */
export async function plannedUnplaced(
  input: PlanPageInput & { version?: string },
): Promise<{
  version: string | null;
  total: number;
  items: (PlanVersionItem & { inVersion: boolean; parts: number })[];
}> {
  const { offset, limit } = pageOf(input);
  return withPlan(input, false, (store, current, code) => {
    const { version, plan } = versionShape(store, current, input.version);
    if (!version) return { version: null, total: 0, items: [] };
    let total = 0;
    const page: PlanItem[] = [];
    for (const entry of table.versionEntries(store.db, version.id)) {
      const record = plan.records.record(entry.item);
      if (
        !record ||
        record.parent ||
        record.location?.path ||
        code.linksOf(entry.item).length
      )
        continue;
      if (total >= offset && page.length < limit) page.push(record);
      total++;
    }
    return {
      ...inVersionRows(store, plan, code, version.id, page),
      total,
    };
  });
}
