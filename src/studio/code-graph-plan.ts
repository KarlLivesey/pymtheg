// SPDX-License-Identifier: MIT
// The plan over one level of Studio's code graph, worked out on the server
// so the browser holds only what the level shows: per node, how many planned
// items it holds and how many are built (with a short list), the planned
// items drawn at this level, the parts folded into each node, and the
// version's progress as totals. Each read is a bounded lookup by what is on
// screen (the plan model's lookups by code path, planned place, parts and
// unplaced items), not a pass over the whole version.
import {
  planItemsWithCodeAt,
  planItemsWithCodeAtPaths,
  plannedAtPath,
  plannedAtPaths,
  plannedPartsInVersion,
  plannedUnplaced,
  planVersionConnections,
  planVersionStatus,
  type PlannedRow,
  type PlanVersionItem,
  type PlanVersionStatus,
} from "../architecture/plan-versions-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { loadDesignText } from "../architecture/design-sync.js";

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
  // The committed design folder is checked once for the whole answer: the
  // reads below take the store as loaded here (a large design's folder
  // check costs a walk of every file, and an answer makes a dozen reads).
  await loadDesignText(root);
  // The version's totals, with the first items still to build.
  let first: PlanVersionStatus;
  try {
    const status = (chosen?: string) =>
      planVersionStatus({
        root,
        storedGraph: true,
        designLoaded: true,
        toBuildOnly: true,
        limit: TO_BUILD_LISTED,
        ...(chosen ? { version: chosen } : {}),
      });
    first = await status(version);
    // Unasked, an open version with nothing in it yet shows the latest one
    // that has items, so finishing a version does not blank the graph.
    const latest = first.versions.find((v) => v.items > 0);
    if (!version && first.version && !first.version.progress.total && latest)
      first = await status(latest.id);
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return empty();
    throw error;
  }
  if (!first.version) return { ...empty(), versions: first.versions };
  const asked = {
    root,
    storedGraph: true,
    designLoaded: true,
    version: first.version.id,
  } as const;
  const result = empty();
  /** Where each item shown here is: its node key, or `plan:<id>`. */
  const holder = new Map<string, string>();
  const tag = (node: string, item: PlanVersionItem) => {
    const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
    if (entry.list.length < NODE_LIST) entry.list.push(item);
    holder.set(item.item, node);
  };
  const drawHere = (item: PlanVersionItem) => {
    if (holder.has(item.item)) return;
    holder.set(item.item, "plan:" + item.item);
    result.plannedTotal++;
    if (result.planned.length < PLANNED_LIMIT) result.planned.push(item);
  };
  // Drawn as planned: a code item in the version with no code of its own,
  // still planned, or built through its parts (a component or module stays
  // drawn so its parts can be opened from it).
  const plannedCode = (item: PlannedRow) =>
    item.inVersion &&
    (item.state === "planned" || item.state === "built") &&
    !item.links.length &&
    CODE_KINDS.has(item.kind);
  /** Every planned item placed exactly at a path (paged). */
  const placedExactly = async (path: string) => {
    const found: PlannedRow[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedAtPath({
        ...asked,
        path,
        exact: true,
        offset,
        limit: PAGE,
      });
      found.push(...page.items.filter(plannedCode));
      if (offset + PAGE >= page.total) return found;
    }
  };
  if (level.type === "folder") {
    // Every child on screen in one read of each kind: code under it, and
    // items planned under it (with counts over all of them).
    const prefix = level.dir ? level.dir + "/" : "";
    const paths = level.nodes.map((node) => prefix + node);
    const code = await planItemsWithCodeAtPaths({
      ...asked,
      paths,
      limit: NODE_LIST,
    });
    const placed = await plannedAtPaths({ ...asked, paths, limit: NODE_LIST });
    level.nodes.forEach((node, index) => {
      const withCode = code.byPath[paths[index]!],
        planned = placed.byPath[paths[index]!];
      const listed = (planned?.items ?? []).filter(plannedCode);
      const items =
        (withCode?.counts.total ?? 0) +
        (planned?.counts.planned ?? 0) +
        // Parts with no place of their own go where their parent goes.
        listed.reduce((sum, item) => sum + item.parts, 0);
      if (!items) return;
      result.nodes[node] = {
        items,
        built: withCode?.counts.built ?? 0,
        list: [],
      };
      for (const item of [...(withCode?.items ?? []), ...listed])
        tag(node, item);
    });
    // Planned below this folder where no node here holds it (its code is
    // not there yet): drawn here. Counted first, so a level whose nodes hold
    // every placed item reads no more.
    const shownUnder = paths.reduce(
      (total, path) => total + (placed.byPath[path]?.total ?? 0),
      0,
    );
    const under = await plannedAtPath({
      ...asked,
      path: level.dir,
      limit: 1,
      counts: false,
    });
    if (under.total > shownUnder) {
      const shown = new Set(level.nodes);
      const unshown = new Map<string, PlannedRow>();
      // What each record below is part of, to fold parts across records
      // that are not drawn themselves.
      const parentOf = new Map<string, string>();
      for (let offset = 0; ; offset += PAGE) {
        const page = await plannedAtPath({
          ...asked,
          path: level.dir,
          offset,
          limit: PAGE,
          counts: false,
        });
        for (const item of page.items) {
          if (item.parent) parentOf.set(item.item, item.parent);
          const below = item.path?.slice(prefix.length) ?? "";
          if (below && !shown.has(below.split("/")[0]!) && plannedCode(item))
            unshown.set(item.item, item);
        }
        if (offset + PAGE >= page.total) break;
      }
      // A part folds into the topmost of its ancestors drawn here (a cycle
      // stops after a few steps).
      const hostOf = (item: PlannedRow) => {
        let host: string | undefined;
        let ancestor = item.parent;
        for (let step = 0; ancestor && step < 64; step++) {
          if (unshown.has(ancestor)) host = ancestor;
          ancestor = parentOf.get(ancestor);
        }
        return host;
      };
      for (const item of unshown.values()) if (!hostOf(item)) drawHere(item);
      for (const item of unshown.values()) {
        const host = hostOf(item);
        if (host && !holder.has(item.item))
          holder.set(item.item, "plan:" + host);
      }
    }
    // Planned in this folder itself; at the project, the unplaced items.
    if (level.dir)
      for (const item of await placedExactly(level.dir)) drawHere(item);
    else
      for (let offset = 0; ; offset += PAGE) {
        const page = await plannedUnplaced({ ...asked, offset, limit: PAGE });
        for (const item of page.items) if (plannedCode(item)) drawHere(item);
        if (offset + PAGE >= page.total) break;
      }
  } else if (level.type === "file") {
    for (let offset = 0; ; offset += PAGE) {
      const page = await planItemsWithCodeAt({
        ...asked,
        path: level.path,
        offset,
        limit: PAGE,
      });
      for (const item of page.items) {
        const link = item.links.find((l) => l.path === level.path);
        const node = link?.identity ?? "@file";
        const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
        // A disabled (optional) entry is listed, never counted.
        if (item.state !== "disabled") entry.items++;
        if (item.state === "built") entry.built++;
        tag(node, item);
      }
      if (offset + PAGE >= page.total) break;
    }
    for (const item of await placedExactly(level.path)) drawHere(item);
  } else if (level.type === "declarations") {
    const files = [
      ...new Set(level.nodes.map((key) => key.split("\u0000")[0]!)),
    ];
    const code = await planItemsWithCodeAtPaths({
      ...asked,
      paths: files,
      limit: PAGE,
    });
    for (const answer of Object.values(code.byPath))
      for (const item of answer.items)
        for (const link of item.links) {
          const node = link.path + "\u0000" + link.identity;
          if (!level.nodes.includes(node)) continue;
          const entry = (result.nodes[node] ??= {
            items: 0,
            built: 0,
            list: [],
          });
          // A disabled (optional) entry is listed, never counted.
          if (item.state !== "disabled") entry.items++;
          if (item.state === "built") entry.built++;
          tag(node, item);
          break;
        }
  } else
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedPartsInVersion({
        ...asked,
        item: level.item,
        offset,
        limit: PAGE,
      });
      for (const item of page.items) if (item.inVersion) drawHere(item);
      if (offset + PAGE >= page.total) break;
    }
  // Parts of each planned item drawn here, as its row counts them.
  for (const item of result.planned)
    if ("parts" in item && typeof item.parts === "number" && item.parts)
      result.parts["plan:" + item.item] = item.parts;
  // Planned connections between the nodes showing their two items.
  const joined = new Map<string, PlanLevel["connections"][number]>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await planVersionConnections({
      ...asked,
      offset,
      limit: PAGE,
    });
    for (const c of page.items) {
      if (c.kind === "part-of") continue;
      const from = holder.get(c.from),
        to = holder.get(c.to);
      if (!from || !to || from === to) continue;
      const key = from + "\u0000" + to;
      const edge = joined.get(key) ?? { from, to, kinds: {} };
      edge.kinds[c.kind] = (edge.kinds[c.kind] ?? 0) + 1;
      joined.set(key, edge);
    }
    if (offset + PAGE >= page.total) break;
  }
  result.connections = [...joined.values()];
  const drawn = new Set(result.planned.map((i) => i.item));
  const totals: Partial<typeof first.version> = { ...first.version };
  delete totals.items;
  return {
    ...result,
    version: totals as PlanLevel["version"],
    versions: first.versions,
    revision: first.revision,
    toBuild: first.version.items.map((item) => ({
      item: item.item,
      title: item.title || item.item,
      drawn: drawn.has(item.item),
    })),
  };
}
