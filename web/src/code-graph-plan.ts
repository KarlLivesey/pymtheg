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
import { shownItemState } from "./ui/state";

/** The plan answer for the level being shown. */
export type PlanStatus = PlanLevel;
/** A planned item's node id. */
export const plannedNode = ({ item }: Pick<PlanVersionItem, "item">) =>
  "plan:" + item;

export interface PlanOverlay {
  byNode: Map<string, NodePlan>;
  /** Of a file: what declarations hold that this page does not list, by their
   * names. */
  unlisted: Map<string, NodePlan>;
  planned: PlanVersionItem[];
  /** All that are planned here: the first of them are listed. */
  plannedTotal: number;
  parts: Map<string, number>;
  connections: { from: string; to: string; kinds: Record<string, number> }[];
}

const focusKey = (node: { file: string; name: string }) =>
  node.file + "\u0000" + node.name;

/** What to ask the server for this level: its kind and the nodes on screen. */
export function planRequest(
  level: Level,
  data: LevelData | null,
): PlanLevelRequest | null {
  if (level.type === "plan") return { type: "plan", item: level.item };
  if (level.type === "file") return { type: "file", path: level.path };
  if (!data) return null;
  if (level.type === "folder" && "nodes" in data && !("focus" in data))
    return {
      type: "folder",
      dir: data.dir,
      nodes: data.nodes.map((n) => n.id),
      ...(data.dir === level.dir ? {} : { from: level.dir }),
    };
  if ("focus" in data)
    return {
      type: "declarations",
      nodes: data.nodes.map(focusKey),
    };
  return null;
}

/** Index only as far as the plan needs. Keep the first node for each key,
 * including when a later connection asks for a key already passed. */
function nodeLookup<T extends { id: string }>(
  nodes: readonly T[],
  keyOf: (node: T) => string,
) {
  const ids = new Map<string, string>();
  let next = 0;
  return (key: string) => {
    const known = ids.get(key);
    if (known !== undefined) return known;
    while (next < nodes.length) {
      const node = nodes[next++]!;
      const name = keyOf(node);
      if (!ids.has(name)) ids.set(name, node.id);
      if (name === key) return node.id;
    }
    return undefined;
  };
}

/** The server's answer keyed by this level's node ids. */
export function planOverlay(
  plan: PlanStatus,
  data: LevelData | null,
): PlanOverlay {
  const file = data && "symbols" in data;
  const lookup = file
    ? nodeLookup(data.symbols, (s) => s.identity)
    : data && "focus" in data
      ? nodeLookup(data.nodes, focusKey)
      : null;
  const isNode = (key: string) =>
    !lookup || key.startsWith("plan:") || key === "@file";
  const id = (key: string) =>
    isNode(key) ? key : (lookup!(key) ?? (file ? "@file" : key));
  // What belongs to a declaration that is not listed here, as it is on another
  // page or within another one, is told by its name: never as the file's own.
  const unlisted = new Map<string, NodePlan>();
  const byNode = new Map<string, NodePlan>();
  for (const [key, entry] of Object.entries(plan.nodes)) {
    if (file && !isNode(key) && lookup!(key) === undefined) {
      unlisted.set(key, entry);
      continue;
    }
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
    unlisted,
    planned: plan.planned,
    plannedTotal: plan.plannedTotal,
    parts: new Map(Object.entries(plan.parts).map(([k, n]) => [id(k), n])),
    connections: plan.connections.map((c) => ({
      ...c,
      from: id(c.from),
      to: id(c.to),
    })),
  };
}

/** A planned item's state, in the words used everywhere. */
export const stateWord = ({
  state,
  kind,
}: Pick<PlanVersionItem, "state" | "kind">) => shownItemState(state, kind).word;
