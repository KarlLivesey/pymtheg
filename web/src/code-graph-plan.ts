// SPDX-License-Identifier: MIT
// The plan over the code graph: which planned items each node of a level
// holds, by the code links the plan version reports (no second matcher), and
// the planned items with no code yet, drawn as their own nodes.
import type {
  PlanVersionItem,
  PlanVersionStatus,
} from "../../src/architecture/plan-versions-store";
import type { Level, LevelData } from "./code-graph-draw";

export type PlanStatus = Pick<PlanVersionStatus, "version" | "versions"> &
  Partial<Pick<PlanVersionStatus, "revision">> & {
    /** Planned connections between the version's items (record IDs). */
    connections?: { from: string; to: string; kind: string }[];
  };
/** A planned item's node id at the project level. */
export const plannedNode = (item: PlanVersionItem) => "plan:" + item.item;

/** The planned items whose code is in each node of this level. */
export function planByNode(
  plan: PlanStatus | null,
  level: Level,
  data: LevelData,
): Map<string, PlanVersionItem[]> {
  const byNode = new Map<string, PlanVersionItem[]>();
  const add = (node: string, item: PlanVersionItem) => {
    const list = byNode.get(node) ?? [];
    if (!list.includes(item)) list.push(item);
    byNode.set(node, list);
  };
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
