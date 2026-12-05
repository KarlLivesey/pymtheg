// SPDX-License-Identifier: MIT
/** Reading and changing plan versions.
 *
 * Reads take the head revision of `architecture/plan.json` (the planning
 * records) and the code links of its records, resolved against the synced
 * graph (the same resolver as `link check`); versions and entries come from
 * their tables a page or a row at a time (`plan-versions-table.ts`). A change
 * that writes records (a new record, a note, a connection) is a plan
 * checkpoint through Studio's revision-checked document edit; the version
 * change itself is one table transaction. Every function returns plain
 * JSON-safe data for CLI, MCP and Studio wrappers. */
import { ArchitectureConflict, nativePlanPath } from "./import-merge.js";
import { resolveAll } from "./code-links-resolve.js";
import { graphView, openGraph } from "./code-links-graph.js";
import { ownedMembers } from "./plan-ownership.js";
import * as graphStore from "../graph/store.js";
import {
  lockError,
  planningRecords,
  projectRoot,
  readLinks,
  withStore,
} from "./code-links-store.js";
import type {
  CodeFingerprint,
  CodeLinkOptions,
  GraphSummary,
} from "./code-links-types.js";
import type { StudioService } from "../studio/service.js";
import { planSchema, type PlanItem } from "./schema.js";
import { readStoreDocument, readStoreIndex } from "./store.js";
import { planRecords, type PlanRecordInput } from "./plan-records.js";
import { newPlanItem } from "./planning.js";
import {
  entryProgress,
  fingerprintHash,
  planVersionsSchema,
  PlanVersionError,
  type EntryProgressState,
  type ItemLink,
  type PlanVersion,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import type { ArchitectureStore } from "./store.js";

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
  links: Map<string, ItemLink[]>;
  graph: GraphSummary | null;
}

/** Head plan and each record's resolved code links, from an open store.
 * Links are resolved only when some record has one, so a plan without code
 * needs no graph. */
async function readSnapshot(
  root: string,
  store: ArchitectureStore | null,
  options: CodeLinkOptions,
): Promise<PlanSnapshot | null> {
  {
    const index = store ? readStoreIndex(store) : null;
    if (!store || !index?.documents.some((d) => d.path === nativePlanPath))
      return null;
    const parsed = planSchema.safeParse(
      JSON.parse(readStoreDocument(store, index.id, nativePlanPath).text),
    );
    if (!parsed.success)
      throw new PlanVersionError(
        "invalid-input",
        "architecture/plan.json is not a supported plan document.",
      );
    // A `versions` key written by development builds before versions had
    // their own tables is not read and is dropped on the next record write.
    const plan = { ...parsed.data } as PlanSnapshot["plan"] & {
      versions?: unknown;
    };
    delete plan.versions;
    const stored = readLinks(store);
    const links = new Map<string, ItemLink[]>();
    let graph: GraphSummary | null = null;
    if (stored.length) {
      const resolved = await resolveAll(
        root,
        stored,
        planningRecords(store),
        options,
      );
      graph = resolved.graph;
      const current = currentFingerprints(
        root,
        resolved.resolved.flatMap((r) => r.current?.graphId ?? []),
        graph.failedFiles,
      );
      for (const r of resolved.resolved) {
        const item = r.link.record.replace(/^plan:/, "");
        const list = links.get(item) ?? [];
        const code = r.current ? current.get(r.current.graphId) : undefined;
        list.push({
          id: r.link.id,
          state: r.state,
          // The code as it is now (with the members a type holds, such as
          // its methods), so a change is seen against the item's baseline
          // whatever the link recorded.
          fingerprint: !code
            ? fingerprintHash(r.link.fingerprint)
            : code.members.length
              ? fingerprintHash([code.own, code.members])
              : fingerprintHash(code.own),
          identity: r.current?.identity ?? r.link.symbol.identity,
          path: r.current?.path ?? r.link.symbol.path,
          graphId: r.current?.graphId ?? null,
        });
        links.set(item, list);
      }
    }
    return { revision: index.id, plan, links, graph };
  }
}

/** For each linked symbol, its current text fingerprint and its ownership
 * members' text hashes (see plan-ownership.ts), so a changed or new method of
 * a linked type is seen. */
function currentFingerprints(
  root: string,
  ids: string[],
  failedFiles: GraphSummary["failedFiles"],
) {
  const result = new Map<
    string,
    { own: CodeFingerprint; members: [string, string][] }
  >();
  const graph = ids.length ? openGraph(root) : null;
  if (!graph) return result;
  try {
    graphStore.readCommandSnapshot(graph, () => {
      const view = graphView(graph, failedFiles);
      for (const id of ids) {
        const symbol = graphStore.getSymbol(graph, id);
        if (!symbol) continue;
        result.set(id, {
          own: view.fingerprint(symbol),
          members: ownedMembers(graph, symbol)
            .map((m): [string, string] => [
              `${m.file}|${m.kind}|${m.identity}|${m.ordinal}`,
              fingerprintHash(view.fingerprint(m)),
            ])
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
        });
      }
    });
  } finally {
    graphStore.close(graph);
  }
  return result;
}

/** Runs `use` with the planning store open and the head plan read; refuses
 * when the project has no plan. */
export async function withPlan<T>(
  input: CodeLinkOptions,
  write: boolean,
  use: (
    store: ArchitectureStore,
    snapshot: PlanSnapshot,
    root: string,
  ) => T | Promise<T>,
): Promise<T> {
  const root = await projectRoot(input.root);
  return withStore(root, write, input.writer, async (store) => {
    const snapshot = await readSnapshot(root, store, input);
    if (!store || !snapshot)
      throw new PlanVersionError(
        "no-plan",
        "This project has no planning records yet. Start a version with items that have titles (they are created), or create a record first.",
      );
    return use(store, snapshot, root);
  });
}

/** The head plan snapshot; refuses when the project has no plan. */
export async function requirePlanSnapshot(input: CodeLinkOptions) {
  return withPlan(input, false, (_store, snapshot, root) => ({
    root,
    snapshot,
  }));
}

/** Creates the plan with the change's first new record when the project has
 * none: that record is saved the way `link requirement` saves one (which also
 * creates the planning store), and the change then applies to it like any
 * other record. */
async function firstRecordIfNoPlan(input: ChangePlanVersionInput) {
  const root = await projectRoot(input.root);
  const hasPlan = await withStore(root, false, input.writer, (store) => {
    const index = store ? readStoreIndex(store) : null;
    return !!index?.documents.some((d) => d.path === nativePlanPath);
  });
  if (hasPlan) return;
  const first =
    input.action === "start" || input.action === "plan"
      ? input.items?.find((i) => i.title?.trim())
      : undefined;
  if (!first) return;
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  try {
    const head = (await studio.architectureOverview(service))?.index?.id ?? "";
    const id = first.item.replace(/^plan:/, "");
    await studio.savePlanItem(
      service,
      head,
      {
        ...newPlanItem(id),
        kind: first.kind ?? "requirement",
        title: first.title!.trim(),
        detail: first.note ?? "",
      },
      `Add ${first.kind ?? "requirement"} ${id}`,
      input.signal ?? new AbortController().signal,
    );
  } finally {
    if (!input.studio) await studio.close(service);
  }
}

export interface ProgressCounts {
  total: number;
  planned: number;
  built: number;
  unverified: number;
  dropped: number;
  carried: number;
}
export interface PlanVersionItem {
  /** Record ID as stored in the plan, e.g. `R1`. */
  item: string;
  /** Record ID as code links and the architecture index name it, e.g. `plan:R1`. */
  record: string;
  title: string;
  kind: string;
  group: string;
  state: EntryProgressState;
  reason?: string;
  /** Active code links now (state from the code-link resolver). */
  links: { id: string; state: string; identity: string; path: string }[];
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
    progress: ProgressCounts;
    /** Progress per group, in first-planned order (up to 100 groups). */
    groups: { group: string; progress: ProgressCounts }[];
    groupsTotal: number;
    /** Items still to build (planned or unverified): the first 100, and how many. */
    toBuild: string[];
    toBuildTotal: number;
    /** One page of the version's items (or of those to build, with `toBuildOnly`). */
    items: PlanVersionItem[];
    itemsTotal: number;
    offset: number;
    nextOffset: number | null;
  } | null;
  graph: GraphSummary | null;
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
  unverified: 0,
  dropped: 0,
  carried: 0,
});
const listedGroups = 100;
const listedToBuild = 100;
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

/** One pass over the chosen version's entries: progress, groups, the items
 * still to build and one page of rows. Memory is one page plus the groups. */
function statusFrom(
  store: ArchitectureStore,
  snapshot: PlanSnapshot,
  page: StatusPage,
): PlanVersionStatus {
  const db = store.db;
  const offset = pageArgument(page.offset, 0, Number.MAX_SAFE_INTEGER);
  const limit = Math.max(1, pageArgument(page.limit, 100, 1000));
  const chosen = table.chooseVersion(db, page.version);
  if (page.version && !chosen)
    throw new PlanVersionError(
      "invalid-input",
      `No plan version ${page.version}.`,
    );
  const records = new Map(snapshot.plan.items.map((i) => [i.id, i]));
  let version: PlanVersionStatus["version"] = null;
  if (chosen) {
    const progress = emptyCounts();
    const groups = new Map<string, ProgressCounts>();
    const toBuild: string[] = [];
    const items: PlanVersionItem[] = [];
    let matching = 0;
    for (const entry of table.versionEntries(db, chosen.id)) {
      const current = snapshot.links.get(entry.item) ?? [];
      const state = entryProgress(entry, current);
      const counts = groups.get(entry.group) ?? emptyCounts();
      for (const c of [progress, counts]) {
        c.total++;
        c[state]++;
      }
      groups.set(entry.group, counts);
      const left = state === "planned" || state === "unverified";
      if (left && toBuild.length < listedToBuild) toBuild.push(entry.item);
      if (page.toBuildOnly && !left) continue;
      const index = matching++;
      if (index < offset || index >= offset + limit) continue;
      // A finished version keeps the links that built it; show those.
      const shown = entry.links
        ? current.filter((l) => entry.links!.includes(l.id))
        : current;
      const record = records.get(entry.item);
      items.push({
        item: entry.item,
        record: "plan:" + entry.item,
        title: record?.title ?? "",
        kind: record?.kind ?? "",
        group: entry.group,
        state,
        ...(entry.reason ? { reason: entry.reason } : {}),
        links: shown.map(({ id, state, identity, path }) => ({
          id,
          state,
          identity,
          path,
        })),
      });
    }
    version = {
      ...chosen,
      progress,
      groups: [...groups]
        .slice(0, listedGroups)
        .map(([group, progress]) => ({ group, progress })),
      groupsTotal: groups.size,
      toBuild,
      toBuildTotal: progress.planned + progress.unverified,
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
    graph: snapshot.graph,
  };
}

export type PlanVersionStatusInput = CodeLinkOptions & StatusPage;
/** A version's items with their state now, and progress per version and group. */
export async function planVersionStatus(
  input: PlanVersionStatusInput = {},
): Promise<PlanVersionStatus> {
  return withPlan(input, false, (store, snapshot) =>
    statusFrom(store, snapshot, input),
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
    }
  | {
      action: "plan";
      /** Records to plan; new ones (with a title) are created, and a note
       * or connections given here are written to the record. */
      items: PlannedItem[];
    }
  | {
      action: "drop" | "carry" | "replan";
      item: string;
      reason?: string;
    }
  | { action: "finish"; next: { id: string; title?: string; note?: string } };
export type ChangePlanVersionInput = CodeLinkOptions &
  PlanVersionChange & {
    /** Studio passes its own service so the write goes through its writer. */
    studio?: StudioService;
  } & Omit<StatusPage, "version">;

const bare = (id: string) => id.replace(/^plan:/, "");

/** Writes records changed by `items` as a plan checkpoint (only when they
 * change), returning the plan revision to use afterwards. */
async function writeRecords(
  input: ChangePlanVersionInput,
  root: string,
  snapshot: PlanSnapshot,
  items: readonly PlannedItem[],
) {
  const next = planRecords(snapshot.plan.items, items, snapshot.revision);
  if (JSON.stringify(next) === JSON.stringify(snapshot.plan.items))
    return { plan: snapshot.plan, revision: snapshot.revision };
  const plan = { ...snapshot.plan, items: next };
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  try {
    const saved = await studio.editArchitectureDocument(
      service,
      snapshot.revision,
      nativePlanPath,
      JSON.stringify(plan, null, 2),
      `Plan ${items.map((i) => bare(i.item)).join(", ")}`,
      input.signal ?? new AbortController().signal,
    );
    return { plan, revision: saved.id };
  } catch (error) {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict)
      throw new PlanVersionError(
        "conflict",
        "The plan changed while these records were prepared; nothing was saved. Read the version again and retry.",
      );
    throw error;
  } finally {
    if (!input.studio) await studio.close(service);
  }
}

/** Applies one change: records first (a plan checkpoint, when any change),
 * then the version change in one table transaction; returns the status of
 * the version changed (or started). */
export async function changePlanVersion(
  input: ChangePlanVersionInput,
): Promise<PlanVersionStatus & { checkpoint: string | null }> {
  await firstRecordIfNoPlan(input);
  const items =
    input.action === "start" || input.action === "plan"
      ? (input.items ?? []).map((i) => ({ ...i, item: bare(i.item) }))
      : [];
  let checkpoint: string | null = null;
  if (items.length) {
    const before = await requirePlanSnapshot({ ...input, noSync: true });
    const written = await writeRecords(
      input,
      before.root,
      before.snapshot,
      items,
    );
    if (written.revision !== before.snapshot.revision)
      checkpoint = written.revision;
  }
  return withPlan(input, true, (store, snapshot) => {
    const known = new Set(snapshot.plan.items.map((i) => i.id));
    const unknown = items.filter((i) => !known.has(i.item)).map((i) => i.item);
    if (unknown.length)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${unknown.join(", ")}. Give a title to create it.`,
        unknown,
      );
    const entries = items.map((i) => ({ item: i.item, group: i.group }));
    let changed: PlanVersion;
    switch (input.action) {
      case "start":
        changed = table.startVersion(
          store,
          { ...input, startedFrom: snapshot.revision },
          entries,
          snapshot.links,
        );
        break;
      case "plan":
        changed = table.planItems(store, entries, snapshot.links);
        break;
      case "drop":
      case "carry":
      case "replan":
        changed = table.setEntryState(
          store,
          bare(input.item),
          ({ drop: "dropped", carry: "carried", replan: "planned" } as const)[
            input.action
          ],
          input.reason,
        );
        break;
      case "finish":
        changed = table.finishVersion(store, snapshot.links, {
          ...input.next,
          startedFrom: snapshot.revision,
        });
        break;
    }
    return {
      ...statusFrom(store, snapshot, { ...input, version: changed.id }),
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
  /** Planned connections: this record's links, and records linking to it. */
  connections: { direction: "out" | "in"; kind: string; target: string }[];
  /** Active code links now. */
  code: { id: string; state: string; identity: string; path: string }[];
  /** One page of the versions that included the item, oldest first, with its
   * state there, and how many there are. */
  versions: {
    version: string;
    status: string;
    group: string;
    state: EntryProgressState;
    reason?: string;
  }[];
  versionsTotal: number;
  graph: GraphSummary | null;
}
export interface PlanItemDetailInput extends CodeLinkOptions {
  /** Record ID: `R1` or `plan:R1`. */
  item: string;
  /** Version history page (default 0 and 100). */
  offset?: number;
  limit?: number;
}
/** One planned item: its note, planned and code connections, and version history. */
export async function planItemDetail(
  input: PlanItemDetailInput,
): Promise<PlanItemDetail> {
  return withPlan(input, false, (store, snapshot) => {
    const id = bare(input.item);
    const record = snapshot.plan.items.find((i) => i.id === id);
    if (!record)
      throw new PlanVersionError(
        "item-not-found",
        `No planning record ${id}.`,
        [id],
      );
    const links = snapshot.links.get(id) ?? [];
    const history = table.itemHistory(
      store.db,
      id,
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
      status: record.status,
      note: record.detail,
      acceptance: record.acceptance,
      connections: [
        ...record.links.map((l) => ({
          direction: "out" as const,
          kind: l.kind,
          target: l.target,
        })),
        ...snapshot.plan.items.flatMap((other) =>
          other.links
            .filter((l) => l.target === "plan:" + id)
            .map((l) => ({
              direction: "in" as const,
              kind: l.kind,
              target: "plan:" + other.id,
            })),
        ),
      ],
      code: links.map(({ id, state, identity, path }) => ({
        id,
        state,
        identity,
        path,
      })),
      versions: history.rows.map(({ version, status, entry }) => ({
        version,
        status,
        group: entry.group,
        state: entryProgress(entry, links),
        ...(entry.reason ? { reason: entry.reason } : {}),
      })),
      versionsTotal: history.total,
      graph: snapshot.graph,
    };
  });
}
