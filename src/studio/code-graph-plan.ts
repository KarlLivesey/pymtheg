// SPDX-License-Identifier: MIT
// The plan over one level of Studio's code graph, worked out on the server
// so the browser holds only what the level shows: per node, how many planned
// items it holds and how many are built (with a short list), the planned
// items drawn at this level, the parts folded into each node, and the
// version's progress as totals. The version is read a page at a time and
// only the items this level shows are kept.
import {
  planVersionStatus,
  requirePlanSnapshot,
  type PlanVersionItem,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";

/** The level being shown, with the ids of its nodes (as the graph names them). */
export type PlanLevelRequest =
  | { type: "folder"; dir: string; nodes: string[] }
  | { type: "file"; path: string }
  | { type: "plan"; item: string }
  /** A focus or path: its declarations, as `file\u0000identity`. */
  | { type: "declarations"; nodes: string[] };

export interface NodePlan {
  items: number;
  built: number;
  /** The first items it holds, for the panel. */
  list: PlanVersionItem[];
}
export interface PlanLevel {
  version: Omit<NonNullable<PlanVersionStatus["version"]>, "items"> | null;
  versions: PlanVersionStatus["versions"];
  revision: string;
  /** Planned items each node holds, by node key: a child's first path
   * segment, `@file` or a declaration's identity, or `file\u0000identity`. */
  nodes: Record<string, NodePlan>;
  /** Items drawn at this level as their own nodes. */
  planned: PlanVersionItem[];
  plannedTotal: number;
  /** Parts folded into a node here (a node key, or `plan:<id>`). */
  parts: Record<string, number>;
  /** Planned connections between the nodes that show their two items
   * (node keys, or `plan:<id>` for a planned node), counted by kind. */
  connections: { from: string; to: string; kinds: Record<string, number> }[];
  /** Titles of the first items still to build, for the summary. */
  toBuild: { item: string; title: string; drawn: boolean }[];
}

const PAGE = 1000,
  NODE_LIST = 12,
  PLANNED_LIMIT = 100,
  TO_BUILD_LISTED = 12;
/** Kinds that are code: a planned item of one is drawn as a node. */
const CODE_KINDS = new Set([
  "component",
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
]);

const empty = (): PlanLevel => ({
  version: null,
  versions: [],
  revision: "",
  nodes: {},
  planned: [],
  plannedTotal: 0,
  parts: {},
  connections: [],
  toBuild: [],
});

export async function planLevel(
  root: string,
  version: string | undefined,
  level: PlanLevelRequest,
): Promise<PlanLevel> {
  let first: PlanVersionStatus;
  try {
    first = await planVersionStatus({
      root,
      noSync: true,
      limit: PAGE,
      ...(version ? { version } : {}),
    });
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return empty();
    throw error;
  }
  if (!first.version) return { ...empty(), versions: first.versions };
  const { snapshot } = await requirePlanSnapshot({ root, noSync: true });
  const records = new Map(
    snapshot.plan.items.map((r) => [
      r.id,
      {
        title: r.title,
        parent: r.parent?.replace(/^plan:/, ""),
        path: r.location?.path,
        links: r.links,
      },
    ]),
  );
  // An item's planned place: its own, or the nearest ancestor's.
  const placeOf = (id: string) => {
    let current: string | undefined = id;
    for (let step = 0; current && step < 64; step++) {
      const path = records.get(current)?.path;
      if (path) return path;
      current = records.get(current)?.parent;
    }
    return undefined;
  };
  const known = new Set(
    level.type === "folder" || level.type === "declarations" ? level.nodes : [],
  );
  const within = level.type === "plan" ? level.item : null;
  /** The node key a path is shown in at this level, if any. */
  const nodeOfPath = (path: string, identity?: string): string | undefined => {
    if (level.type === "folder") {
      const prefix = level.dir ? level.dir + "/" : "";
      if (!path.startsWith(prefix)) return undefined;
      return path.slice(prefix.length).split("/")[0];
    }
    if (level.type === "file")
      return path === level.path ? (identity ?? "@file") : undefined;
    if (level.type === "declarations" && identity !== undefined) {
      const key = path + "\u0000" + identity;
      return known.has(key) ? key : undefined;
    }
    return undefined;
  };
  // Where each relevant item goes here: its own node, or a node's tag.
  const placed = new Map<string, "here" | { node: string }>();
  const items = new Map<string, PlanVersionItem>();
  const keep = (item: PlanVersionItem) => {
    if (within !== null) {
      if (records.get(item.item)?.parent === within) {
        placed.set(item.item, "here");
        items.set(item.item, item);
      }
      return;
    }
    if (item.links.length) {
      for (const link of item.links) {
        const node = nodeOfPath(link.path, link.identity);
        if (node !== undefined) {
          placed.set(item.item, { node });
          items.set(item.item, item);
          return;
        }
      }
      return;
    }
    // A record with no code of its own (a component or module built through
    // its parts) stays drawn once built, so its parts can be opened from it.
    if (
      (item.state !== "planned" && item.state !== "built") ||
      !CODE_KINDS.has(item.kind)
    )
      return;
    const path = placeOf(item.item);
    let place: "here" | { node: string } | undefined;
    if (level.type === "folder") {
      if (!path) place = level.dir === "" ? "here" : undefined;
      else if (path === level.dir) place = "here";
      else {
        const node = nodeOfPath(path);
        if (node !== undefined) place = known.has(node) ? { node } : "here";
      }
    } else if (level.type === "file" && path === level.path) place = "here";
    if (place) {
      placed.set(item.item, place);
      items.set(item.item, item);
    }
  };
  for (const item of first.version.items) keep(item);
  for (let next = first.version.nextOffset; next !== null; ) {
    const page = await planVersionStatus({
      root,
      noSync: true,
      version: first.version.id,
      offset: next,
      limit: PAGE,
    });
    for (const item of page.version?.items ?? []) keep(item);
    next = page.version?.nextOffset ?? null;
  }
  // A part folds into the nearest ancestor shown at this level.
  const hostOf = (id: string): string | undefined => {
    let ancestor = records.get(id)?.parent;
    for (let step = 0; ancestor && ancestor !== within && step < 64; step++) {
      const place = placed.get(ancestor);
      if (place === "here") return "plan:" + ancestor;
      if (place) return place.node;
      ancestor = records.get(ancestor)?.parent;
    }
    return undefined;
  };
  const result = empty();
  const holder = new Map<string, string>();
  const tag = (node: string, item: PlanVersionItem) => {
    const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
    entry.items++;
    if (item.state === "built") entry.built++;
    if (entry.list.length < NODE_LIST) entry.list.push(item);
  };
  for (const [id, place] of placed) {
    const item = items.get(id)!;
    const host =
      place === "here" && !item.links.length ? hostOf(id) : undefined;
    if (host) {
      result.parts[host] = (result.parts[host] ?? 0) + 1;
      if (!host.startsWith("plan:")) tag(host, item);
      holder.set(id, host);
    } else if (place === "here") {
      result.plannedTotal++;
      if (result.planned.length < PLANNED_LIMIT) result.planned.push(item);
      holder.set(id, "plan:" + id);
    } else {
      tag(place.node, item);
      holder.set(id, place.node);
    }
  }
  // Planned connections between the nodes showing their two items.
  const joined = new Map<string, PlanLevel["connections"][number]>();
  for (const [id] of placed)
    for (const link of records.get(id)?.links ?? []) {
      const from = holder.get(id),
        to = holder.get(link.target.replace(/^plan:/, ""));
      if (!from || !to || from === to) continue;
      const key = from + "\u0000" + to;
      const edge = joined.get(key) ?? { from, to, kinds: {} };
      edge.kinds[link.kind] = (edge.kinds[link.kind] ?? 0) + 1;
      joined.set(key, edge);
    }
  result.connections = [...joined.values()];
  const drawn = new Set(result.planned.map((i) => i.item));
  // Totals and lists for the whole version, without this page's items.
  const totals: Partial<typeof first.version> = { ...first.version };
  delete totals.items;
  return {
    ...result,
    version: totals as PlanLevel["version"],
    versions: first.versions,
    revision: first.revision,
    toBuild: first.version.toBuild.slice(0, TO_BUILD_LISTED).map((item) => ({
      item,
      title: records.get(item)?.title || item,
      drawn: drawn.has(item),
    })),
  };
}
