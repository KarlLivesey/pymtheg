// SPDX-License-Identifier: MIT
/** Reading and changing plan versions in the native plan document.
 *
 * Reads take the head revision of `architecture/plan.json` and the code links
 * of its records, resolved against the synced graph (the same resolver as
 * `link check`). Writes go through Studio's revision-checked document edit,
 * so a version change is an ordinary plan checkpoint and a concurrent plan
 * edit is a conflict, never a lost update. Every function returns plain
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
  finishVersion,
  fingerprintHash,
  openVersion,
  planItems,
  planVersionsSchema,
  PlanVersionError,
  readPlanVersions,
  setEntryState,
  startVersion,
  type EntryProgressState,
  type ItemLink,
  type PlanVersion,
} from "./plan-versions.js";

export {
  PlanVersionError,
  planVersionsSchema,
  type EntryProgressState,
  type PlanVersion,
  type PlanVersionErrorCode,
} from "./plan-versions.js";

export interface PlanSnapshot {
  revision: string;
  plan: { items: PlanItem[]; versions?: unknown } & Record<string, unknown>;
  versions: PlanVersion[];
  links: Map<string, ItemLink[]>;
  graph: GraphSummary | null;
}

/** Head plan, its versions and each record's resolved code links. Links are
 * resolved only when some record has one, so a plan without code needs no graph. */
async function readSnapshot(
  root: string,
  options: CodeLinkOptions,
): Promise<PlanSnapshot | null> {
  return withStore(root, false, options.writer, async (store) => {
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
    const plan = parsed.data as PlanSnapshot["plan"];
    const versions = readPlanVersions(plan);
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
    return { revision: index.id, plan, versions, links, graph };
  });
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

/** The head plan snapshot; refuses when the project has no plan. */
export async function requirePlanSnapshot(input: CodeLinkOptions) {
  const root = await projectRoot(input.root);
  const snapshot = await readSnapshot(root, input);
  if (!snapshot)
    throw new PlanVersionError(
      "no-plan",
      "This project has no planning records yet. Start a version with items that have titles (they are created), or create a record first.",
    );
  return { root, snapshot };
}

/** The head plan, creating the plan with the change's first new record when
 * the project has none: that record is saved the way `link requirement`
 * saves one (which also creates the planning store), and the change then
 * applies to it like any other record. */
async function snapshotOrFirstRecord(input: ChangePlanVersionInput) {
  const root = await projectRoot(input.root);
  const existing = await readSnapshot(root, input);
  if (existing) return { root, snapshot: existing };
  const first =
    input.action === "start" || input.action === "plan"
      ? input.items?.find((i) => i.title?.trim())
      : undefined;
  if (!first) return requirePlanSnapshot(input);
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
  return requirePlanSnapshot(input);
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
  /** Architecture revision the answer was read from. */
  revision: string;
  versions: { id: string; title: string; status: string; items: number }[];
  /** The requested version, or the open one, or the latest; null when none exists. */
  version: {
    id: string;
    title: string;
    note: string;
    status: "open" | "finished";
    startedFrom: string;
    progress: ProgressCounts;
    groups: { group: string; progress: ProgressCounts }[];
    items: PlanVersionItem[];
  } | null;
  graph: GraphSummary | null;
}

const emptyCounts = (): ProgressCounts => ({
  total: 0,
  planned: 0,
  built: 0,
  unverified: 0,
  dropped: 0,
  carried: 0,
});

function status(snapshot: PlanSnapshot, id?: string): PlanVersionStatus {
  const { versions, plan, links } = snapshot;
  const chosen = id
    ? versions.find((v) => v.id === id)
    : (openVersion(versions) ?? versions.at(-1));
  if (id && !chosen)
    throw new PlanVersionError(
      "invalid-input",
      `No plan version ${id}. Versions: ${versions.map((v) => v.id).join(", ") || "none"}.`,
    );
  const records = new Map(plan.items.map((i) => [i.id, i]));
  let version: PlanVersionStatus["version"] = null;
  if (chosen) {
    const progress = emptyCounts();
    const groups = new Map<string, ProgressCounts>();
    const items = chosen.entries.map((entry): PlanVersionItem => {
      const current = links.get(entry.item) ?? [];
      // A finished version keeps the links that built it; show those.
      const shown = entry.links
        ? current.filter((l) => entry.links!.includes(l.id))
        : current;
      const state = entryProgress(entry, current);
      const counts = groups.get(entry.group) ?? emptyCounts();
      for (const c of [progress, counts]) {
        c.total++;
        c[state]++;
      }
      groups.set(entry.group, counts);
      const record = records.get(entry.item);
      return {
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
      };
    });
    version = {
      id: chosen.id,
      title: chosen.title,
      note: chosen.note,
      status: chosen.status,
      startedFrom: chosen.startedFrom,
      progress,
      groups: [...groups].map(([group, progress]) => ({ group, progress })),
      items,
    };
  }
  return {
    schema: planVersionsSchema,
    revision: snapshot.revision,
    versions: versions.map((v) => ({
      id: v.id,
      title: v.title,
      status: v.status,
      items: v.entries.length,
    })),
    version,
    graph: snapshot.graph,
  };
}

export interface PlanVersionStatusInput extends CodeLinkOptions {
  /** A version ID; default the open version, else the latest. */
  version?: string;
}
/** A version's items with their state now, and progress per version and group. */
export async function planVersionStatus(
  input: PlanVersionStatusInput = {},
): Promise<PlanVersionStatus> {
  const { snapshot } = await requirePlanSnapshot(input);
  return status(snapshot, input.version);
}

export type PlanVersionChange =
  | {
      action: "start";
      id: string;
      title?: string;
      note?: string;
      /** Records to plan into the new version in the same checkpoint. */
      items?: (PlanRecordInput & { group?: string | undefined })[];
    }
  | {
      action: "plan";
      /** Records to plan; new ones (with a title) are created, and a note
       * or connections given here are written to the record. */
      items: (PlanRecordInput & { group?: string | undefined })[];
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
  };

/** Applies one change to the open version (or starts/finishes one) as a new
 * plan checkpoint, then returns the resulting status. */
export async function changePlanVersion(
  input: ChangePlanVersionInput,
): Promise<PlanVersionStatus & { checkpoint: string }> {
  const { root, snapshot } = await snapshotOrFirstRecord(input);
  const { versions, revision, links } = snapshot;
  let plan = snapshot.plan;
  /** Writes the given records and plans them into the open version of `from`. */
  const planInto = (
    from: PlanVersion[],
    items: (PlanRecordInput & { group?: string | undefined })[],
  ) => {
    plan = { ...plan, items: planRecords(plan.items, items, revision) };
    return planItems(
      from,
      items.map((i) => ({ item: bare(i.item), group: i.group })),
      new Set(plan.items.map((i) => i.id)),
      links,
    );
  };
  const bare = (id: string) => id.replace(/^plan:/, "");
  let next: PlanVersion[];
  let label: string;
  switch (input.action) {
    case "start":
      next = startVersion(versions, { ...input, startedFrom: revision });
      if (input.items?.length) next = planInto(next, input.items);
      label = `Start plan version ${input.id}`;
      break;
    case "plan":
      next = planInto(versions, input.items);
      label = `Plan ${input.items.map((i) => bare(i.item)).join(", ")}`;
      break;
    case "drop":
    case "carry":
    case "replan": {
      const state = (
        { drop: "dropped", carry: "carried", replan: "planned" } as const
      )[input.action];
      next = setEntryState(versions, bare(input.item), state, input.reason);
      label = `Mark ${bare(input.item)} ${state}`;
      break;
    }
    case "finish":
      next = finishVersion(versions, links, {
        ...input.next,
        startedFrom: revision,
      });
      label = `Finish plan version ${openVersion(versions)!.id}; start ${input.next.id}`;
      break;
  }
  // Only a shape every later read accepts is written (names, reasons, notes).
  readPlanVersions({ versions: next });
  const text = JSON.stringify({ ...plan, versions: next }, null, 2);
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  let checkpoint: string;
  try {
    checkpoint = (
      await studio.editArchitectureDocument(
        service,
        revision,
        nativePlanPath,
        text,
        label,
        input.signal ?? new AbortController().signal,
      )
    ).id;
  } catch (error) {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict)
      throw new PlanVersionError(
        "conflict",
        "The plan changed while this version change was prepared; nothing was saved. Read the version again and retry.",
      );
    throw error;
  } finally {
    if (!input.studio) await studio.close(service);
  }
  const after = { ...snapshot, plan, revision: checkpoint, versions: next };
  const id =
    input.action === "finish" || input.action === "start"
      ? undefined
      : openVersion(next)!.id;
  return { ...status(after, id), checkpoint };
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
  /** Every version that included the item, oldest first, with its state there. */
  versions: {
    version: string;
    status: string;
    group: string;
    state: EntryProgressState;
    reason?: string;
  }[];
  graph: GraphSummary | null;
}
export interface PlanItemDetailInput extends CodeLinkOptions {
  /** Record ID: `R1` or `plan:R1`. */
  item: string;
}
/** One planned item: its note, planned and code connections, and version history. */
export async function planItemDetail(
  input: PlanItemDetailInput,
): Promise<PlanItemDetail> {
  const { snapshot } = await requirePlanSnapshot(input);
  const id = input.item.replace(/^plan:/, "");
  const record = snapshot.plan.items.find((i) => i.id === id);
  if (!record)
    throw new PlanVersionError("item-not-found", `No planning record ${id}.`, [
      id,
    ]);
  const links = snapshot.links.get(id) ?? [];
  const connections: PlanItemDetail["connections"] = [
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
  ];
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
    connections,
    code: links.map(({ id, state, identity, path }) => ({
      id,
      state,
      identity,
      path,
    })),
    versions: snapshot.versions.flatMap((v) =>
      v.entries
        .filter((e) => e.item === id)
        .map((e) => ({
          version: v.id,
          status: v.status,
          group: e.group,
          state: entryProgress(e, links),
          ...(e.reason ? { reason: e.reason } : {}),
        })),
    ),
    graph: snapshot.graph,
  };
}
