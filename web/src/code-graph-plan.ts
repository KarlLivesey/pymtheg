// SPDX-License-Identifier: MIT
// The plan over one level of the code graph, as the server works it out for
// the nodes on screen (src/studio/code-graph-plan.ts): what each node holds,
// the planned items drawn here, parts and planned connections. The browser
// maps the server's node keys to the level's node ids and holds nothing more.
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import type {
  NodePlan,
  PlanLevel,
  PlanLevelRequest,
} from "../../src/studio/code-graph-plan";
import type { Level, LevelData } from "./code-graph-draw";

/** The plan answer for the level being shown. */
export type PlanStatus = PlanLevel;
/** A planned item's node id. */
export const plannedNode = (item: PlanVersionItem) => "plan:" + item.item;

export interface PlanOverlay {
  byNode: Map<string, NodePlan>;
  planned: PlanVersionItem[];
  parts: Map<string, number>;
  connections: { from: string; to: string; kinds: Record<string, number> }[];
}

/** What to ask the server for this level: its kind and the nodes on screen. */
export function planRequest(
  level: Level,
  data: LevelData | null,
): PlanLevelRequest | null {
  if (level.type === "plan") return { type: "plan", item: level.item };
  if (!data) return null;
  if (level.type === "folder" && "nodes" in data && !("focus" in data))
    return {
      type: "folder",
      dir: level.dir,
      nodes: data.nodes.map((n) => n.id),
    };
  if (level.type === "file") return { type: "file", path: level.path };
  if ("focus" in data)
    return {
      type: "declarations",
      nodes: data.nodes.map((n) => n.file + "\u0000" + n.name),
    };
  return null;
}

/** The server's answer keyed by this level's node ids. */
export function planOverlay(
  plan: PlanStatus,
  data: LevelData | null,
): PlanOverlay {
  const id = (key: string) => {
    if (key.startsWith("plan:") || !data) return key;
    if ("symbols" in data)
      return key === "@file"
        ? key
        : (data.symbols.find((s) => s.identity === key)?.id ?? "@file");
    if ("focus" in data) {
      const [file, name] = key.split("\u0000");
      return (
        data.nodes.find((n) => n.file === file && n.name === name)?.id ?? key
      );
    }
    return key;
  };
  const byNode = new Map<string, NodePlan>();
  for (const [key, entry] of Object.entries(plan.nodes)) {
    const node = id(key);
    const seen = byNode.get(node);
    byNode.set(
      node,
      seen
        ? {
            items: seen.items + entry.items,
            built: seen.built + entry.built,
            list: [...seen.list, ...entry.list],
          }
        : entry,
    );
  }
  return {
    byNode,
    planned: plan.planned,
    parts: new Map(Object.entries(plan.parts).map(([k, n]) => [id(k), n])),
    connections: plan.connections.map((c) => ({
      ...c,
      from: id(c.from),
      to: id(c.to),
    })),
  };
}

export const STATE_LABEL: Record<PlanVersionItem["state"], string> = {
  planned: "planned, not built",
  built: "built",
  accepted: "accepted by the design, no code",
  unverified: "linked, not verified",
  dropped: "dropped",
  carried: "carried to the next version",
  disabled: "optional, disabled for this version",
};
