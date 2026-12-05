// SPDX-License-Identifier: MIT
// The plan over the code graph: which planned items each node of a level
// holds, by the code links the plan version reports (no second matcher) or
// by where the plan says an item will live, the planned items with no code
// yet drawn as their own nodes, and parts folded into the item they are part
// of.
import type {
  PlanVersionItem,
  PlanVersionStatus,
} from "../../src/architecture/plan-versions-store";
import type { Level, LevelData } from "./code-graph-draw";

export type PlanStatus = Pick<PlanVersionStatus, "version" | "versions"> &
  Partial<Pick<PlanVersionStatus, "revision">> & {
    /** Planned connections between the version's items (record IDs). */
    connections?: { from: string; to: string; kind: string }[];
    /** Each item's place in the plan: the item it is part of, and where in
     * the code it is meant to live. */
    records?: Record<
      string,
      { parent?: string; location?: { path?: string; symbol?: string } }
    >;
  };
/** A planned item's node id at the project level. */
export const plannedNode = (item: PlanVersionItem) => "plan:" + item.item;

/** The planned items whose code is in each node of this level. */
export function planByNode(
  plan: PlanStatus | null,
  level: Level,
  data: LevelData | null,
): Map<string, PlanVersionItem[]> {
  const byNode = new Map<string, PlanVersionItem[]>();
  const add = (node: string, item: PlanVersionItem) => {
    const list = byNode.get(node) ?? [];
    if (!list.includes(item)) list.push(item);
    byNode.set(node, list);
  };
  if (!data || level.type === "plan") return byNode;
  for (const item of plan?.version?.items ?? [])
    for (const link of item.links) {
      if (level.type === "folder") {
        const prefix = level.dir ? level.dir + "/" : "";
        if (!link.path.startsWith(prefix)) continue;
        const rest = link.path.slice(prefix.length);
        add(rest.split("/")[0]!, item);
      } else if ("symbols" in data) {
        if (link.path !== data.path) continue;
        const symbol = data.symbols.find((s) => s.identity === link.identity);
        add(symbol?.id ?? "@file", item);
      } else if ("focus" in data) {
        const node = data.nodes.find(
          (n) => n.file === link.path && n.name === link.identity,
        );
        if (node) add(node.id, item);
      }
    }
  return byNode;
}

/**
 * Kinds that are code: a planned item of one of them is drawn as a node.
 * Requirements, decisions, risks and the like are not code; they appear in
 * the panel's plan sections instead.
 */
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

/** Items of the version still waiting for code (planned, no code link) that are code. */
export function plannedOnly(plan: PlanStatus | null): PlanVersionItem[] {
  return (plan?.version?.items ?? []).filter(
    (item) =>
      item.state === "planned" &&
      item.links.length === 0 &&
      CODE_KINDS.has(item.kind),
  );
}

export const STATE_LABEL: Record<PlanVersionItem["state"], string> = {
  planned: "planned, not built",
  built: "built",
  unverified: "linked, not verified",
  dropped: "dropped",
  carried: "carried to the next version",
};

/** The plan shown over one level of the graph. */
export interface PlanOverlay {
  /** Items whose code (or planned place) is in each node of this level. */
  byNode: Map<string, PlanVersionItem[]>;
  /** Items with no code yet drawn as their own nodes here. */
  planned: PlanVersionItem[];
  /** Planned parts folded into a node here (its parent is that node). */
  parts: Map<string, number>;
  connections: { from: string; to: string; kind: string }[];
}

/**
 * Where the plan's items go at this level. Built items go where their code
 * is. A planned code item goes in the folder or file its location names (a
 * node here holding that path carries it as a tag), or at the project level
 * when it names none. A part whose parent is shown here folds into the
 * parent's node. Inside a planned item (`within`), its parts are the nodes.
 */
export function planOverlay(
  plan: PlanStatus | null,
  level: Level,
  data: LevelData | null,
): PlanOverlay {
  const items = plan?.version?.items ?? [];
  const records = plan?.records ?? {};
  const byNode = planByNode(plan, level, data);
  const ids = new Set(
    data && "nodes" in data && !("focus" in data)
      ? data.nodes.map((n) => n.id)
      : [],
  );
  const within = level.type === "plan" ? level.item : null;
  // An item's planned place: its own, or else the nearest ancestor's.
  const placeOf = (id: string) => {
    let current: string | undefined = id;
    for (let step = 0; current && step < 64; step++) {
      const path = records[current]?.location?.path;
      if (path) return path;
      current = records[current]?.parent;
    }
    return undefined;
  };
  // Where each item without code is placed: here (its own node), in a node
  // here (a tag), or not at this level.
  const place = new Map<string, "here" | { node: string }>();
  for (const item of items) {
    if (item.links.length || item.state !== "planned") continue;
    const parent = records[item.item]?.parent;
    if (within !== null) {
      if (parent === within) place.set(item.item, "here");
      continue;
    }
    if (!CODE_KINDS.has(item.kind)) continue;
    const path = placeOf(item.item);
    if (level.type === "folder") {
      const dir = level.dir;
      if (!path) {
        if (dir === "") place.set(item.item, "here");
        continue;
      }
      const prefix = dir ? dir + "/" : "";
      if (path === dir) place.set(item.item, "here");
      else if (path.startsWith(prefix)) {
        const child = path.slice(prefix.length).split("/")[0]!;
        place.set(item.item, ids.has(child) ? { node: child } : "here");
      }
    } else if (level.type === "file" && path === level.path)
      place.set(item.item, "here");
  }
  // A part folds into the nearest ancestor shown at this level.
  const shownAt = (id: string): string | undefined => {
    const placed = place.get(id);
    if (placed === "here") return "plan:" + id;
    if (placed) return placed.node;
    for (const [node, list] of byNode)
      if (list.some((i) => i.item === id)) return node;
    return undefined;
  };
  const parts = new Map<string, number>();
  const planned: PlanVersionItem[] = [];
  for (const item of items) {
    const placed = place.get(item.item);
    if (!placed) continue;
    let ancestor = records[item.item]?.parent;
    let host: string | undefined;
    for (let step = 0; ancestor && ancestor !== within && step < 64; step++) {
      host = shownAt(ancestor);
      if (host) break;
      ancestor = records[ancestor]?.parent;
    }
    if (host) {
      parts.set(host, (parts.get(host) ?? 0) + 1);
      if (!host.startsWith("plan:")) {
        const list = byNode.get(host) ?? [];
        list.push(item);
        byNode.set(host, list);
      }
    } else if (placed === "here") planned.push(item);
    else {
      const list = byNode.get(placed.node) ?? [];
      list.push(item);
      byNode.set(placed.node, list);
    }
  }
  if (within !== null)
    // Built parts of the item are shown as nodes too.
    for (const item of items)
      if (records[item.item]?.parent === within && item.links.length)
        planned.push(item);
  return { byNode, planned, parts, connections: plan?.connections ?? [] };
}
