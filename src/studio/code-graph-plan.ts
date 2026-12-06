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
  plannedAtPath,
  plannedPartsInVersion,
  plannedUnplaced,
  planVersionConnections,
  planVersionStatus,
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
  // The version's totals, with the first items still to build.
  let first: PlanVersionStatus;
  try {
    first = await planVersionStatus({
      root,
      noSync: true,
      toBuildOnly: true,
      limit: TO_BUILD_LISTED,
      ...(version ? { version } : {}),
    });
  } catch (error) {
    if (error instanceof PlanVersionError && error.code === "no-plan")
      return empty();
    throw error;
  }
  if (!first.version) return { ...empty(), versions: first.versions };
  const asked = { root, noSync: true, version: first.version.id } as const;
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
  const plannedCode = (item: PlanVersionItem & { inVersion: boolean }) =>
    item.inVersion &&
    item.state === "planned" &&
    !item.links.length &&
    CODE_KINDS.has(item.kind);
  /** Every planned item placed at or under a path (paged). */
  const placedAt = async (path: string) => {
    const found: (PlanVersionItem & { inVersion: boolean })[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedAtPath({ ...asked, path, offset, limit: PAGE });
      found.push(...page.items.filter(plannedCode));
      if (offset + PAGE >= page.total) return found;
    }
  };
  /** A planned item's parts in the version, with no place of their own. */
  const partsOf = async (item: string) => {
    const parts: PlanVersionItem[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await plannedPartsInVersion({
        ...asked,
        item,
        offset,
        limit: PAGE,
      });
      parts.push(
        ...page.items.filter((part) => plannedCode(part) && !part.links.length),
      );
      if (offset + PAGE >= page.total) return parts;
    }
  };
  /** A node's items with code under a path: counts, and the first few. */
  const codeAt = async (node: string, path: string) => {
    const code = await planItemsWithCodeAt({
      ...asked,
      path,
      limit: NODE_LIST,
    });
    if (!code.total) return;
    const entry = (result.nodes[node] ??= { items: 0, built: 0, list: [] });
    entry.items += code.counts.total;
    entry.built += code.counts.built;
    for (const item of code.items) tag(node, item);
  };
  if (level.type === "folder") {
    const prefix = level.dir ? level.dir + "/" : "";
    for (const node of level.nodes) {
      const path = prefix + node;
      await codeAt(node, path);
      for (const item of await placedAt(path)) {
        tag(node, item);
        // Its parts with no place of their own go where it goes.
        result.nodes[node]!.items += 1 + (await partsOf(item.item)).length;
      }
    }
    // Placed in this folder, or under a folder the code does not have yet.
    if (level.dir) for (const item of await placedAt(level.dir)) drawHere(item);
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
        entry.items++;
        if (item.state === "built") entry.built++;
        tag(node, item);
      }
      if (offset + PAGE >= page.total) break;
    }
    for (const item of await placedAt(level.path)) drawHere(item);
  } else if (level.type === "declarations") {
    const files = new Set(level.nodes.map((key) => key.split("\u0000")[0]!));
    for (const file of files)
      for (let offset = 0; ; offset += PAGE) {
        const page = await planItemsWithCodeAt({
          ...asked,
          path: file,
          offset,
          limit: PAGE,
        });
        for (const item of page.items)
          for (const link of item.links) {
            const node = link.path + "\u0000" + link.identity;
            if (!level.nodes.includes(node)) continue;
            const entry = (result.nodes[node] ??= {
              items: 0,
              built: 0,
              list: [],
            });
            entry.items++;
            if (item.state === "built") entry.built++;
            tag(node, item);
            break;
          }
        if (offset + PAGE >= page.total) break;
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
  // Parts of each planned item drawn here.
  for (const item of result.planned) {
    const parts = await plannedPartsInVersion({
      ...asked,
      item: item.item,
      limit: 1,
    });
    if (parts.total) result.parts["plan:" + item.item] = parts.total;
  }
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
