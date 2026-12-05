// SPDX-License-Identifier: MIT
// What one level of the code graph draws: its nodes, its links merged per
// pair over the chosen kinds, and what the side panel shows for a node.
import type {
  CodeGraphEdge,
  FileView,
  OpenCount,
} from "../../src/studio/code-graph";
import type { FanCount } from "../../src/studio/code-graph-detail";
import type { FolderNodes } from "../../src/studio/code-graph-folders";
import type { FocusView } from "../../src/studio/code-graph-focus";
import { groupOf, type DrawnEdge, type DrawnNode } from "./CodeGraphCanvas";
import { plannedNode, STATE_LABEL, type PlanOverlay } from "./code-graph-plan";
import type { PanelNode } from "./CodeGraphPanel";

export type Level =
  | { type: "folder"; dir: string }
  | { type: "file"; path: string; select?: string }
  | {
      type: "focus";
      id: string;
      name: string;
      file: string;
      direction: "out" | "in";
      depth: number;
    }
  | { type: "path"; from: string; to: string; name: string; file: string }
  /** Inside a planned item: its parts. */
  | { type: "plan"; item: string; title: string };
/** A folder level: its nodes, and its links once they are counted. */
export type FolderView = FolderNodes & {
  edges: CodeGraphEdge[];
  open: OpenCount[];
  linksReady: boolean;
};
/** A planned item's own level: drawn from the plan alone. */
export interface PlanLevelData {
  planItem: string;
}
export type LevelData = FolderView | FileView | FocusView | PlanLevelData;

function openCounts(open: OpenCount[], node: string) {
  let unresolved = 0,
    library = 0;
  for (const o of open)
    if (o.node === node)
      if (o.resolution === "unresolved") unresolved += o.count;
      else library += o.count;
  return { unresolved, library };
}

/** The level's nodes and its links merged per pair over the chosen kinds. */

export function draw(
  data: LevelData,
  kinds: Set<string>,
  overlay: PlanOverlay | null,
) {
  const nodes: DrawnNode[] = [];
  if ("planItem" in data) {
    // The parts come from the overlay below.
  } else if ("focus" in data) {
    for (const n of data.nodes)
      nodes.push({
        id: n.id,
        label: n.name,
        detail: `${n.kind} · ${n.file.slice(n.file.lastIndexOf("/") + 1)}:${n.line}`,
        type: "symbol",
        unresolved: 0,
        library: 0,
      });
  } else if ("nodes" in data) {
    for (const n of data.nodes)
      nodes.push({
        id: n.id,
        label: n.label + (n.type === "dir" ? "/" : ""),
        detail: `${n.type === "dir" ? `${n.files} files · ` : ""}${n.symbols} declarations`,
        type: n.type,
        ...openCounts(data.open, n.id),
      });
  } else {
    nodes.push({
      id: "@file",
      label: data.path.slice(data.path.lastIndexOf("/") + 1),
      detail: "this file (imports, top-level code)",
      type: "file",
      ...openCounts(data.open, "@file"),
    });
    for (const s of data.symbols)
      nodes.push({
        id: s.id,
        label: s.name,
        detail: `${s.kind} · line ${s.line}${s.folded ? ` · ${s.folded} nested` : ""}`,
        type: "symbol",
        note: s.note,
        ...openCounts(data.open, s.id),
      });
    for (const f of data.files)
      nodes.push({
        id: f.id,
        label: f.path.slice(f.path.lastIndexOf("/") + 1),
        detail: f.path,
        type: "elsewhere",
        unresolved: 0,
        library: 0,
      });
  }
  const used = new Set<string>();
  const open = "open" in data ? data.open : [];
  const levelEdges = "edges" in data ? data.edges : [];
  const edges = new Map<string, DrawnEdge>();
  for (const e of levelEdges) {
    if (!kinds.has(groupOf(e.kind))) continue;
    used.add(e.from).add(e.to);
    const key = e.from + "\u0000" + e.to;
    const edge = edges.get(key) ?? {
      from: e.from,
      to: e.to,
      kinds: {},
      allOf: true,
    };
    edge.kinds[e.kind] = (edge.kinds[e.kind] ?? 0) + e.count;
    edge.allOf &&= e.class === "all-of";
    edges.set(key, edge);
  }
  const special: Record<string, string> = {
    "@outside": "Elsewhere in the project",
    "@more": `${"more" in data ? data.more : 0} more`,
    "@others": `${"otherFiles" in data ? data.otherFiles : 0} other files`,
  };
  for (const [id, label] of Object.entries(special))
    if (used.has(id))
      nodes.push({
        id,
        label,
        detail: "combined",
        type: "elsewhere",
        ...openCounts(open, id),
      });
  if (overlay) {
    for (const node of nodes) {
      const items = overlay.byNode.get(node.id);
      if (items)
        node.plan = {
          items: items.length,
          built: items.filter((i) => i.state === "built").length,
        };
    }
    // Designed items drawn here: where the plan places them, or the parts
    // of the item whose level this is.
    for (const item of overlay.planned)
      nodes.push({
        id: plannedNode(item),
        label: item.title || item.item,
        detail:
          item.state === "planned"
            ? `planned ${item.kind}${item.group ? ` · ${item.group}` : ""}`
            : `${item.kind} · ${STATE_LABEL[item.state]}`,
        type: "planned",
        unresolved: 0,
        library: 0,
        ...(item.links.length
          ? { plan: { items: 1, built: item.state === "built" ? 1 : 0 } }
          : {}),
      });
    for (const node of nodes) {
      const parts = overlay.parts.get(node.id);
      if (parts)
        node.detail += ` · ${parts} planned part${parts === 1 ? "" : "s"}`;
    }
  }
  const drawnEdges = [...edges.values()];
  if (overlay) {
    // A planned connection joins the nodes that show its two items here: a
    // planned node, or the node holding the item's code.
    const shown = new Set(nodes.map((n) => n.id));
    const nodeOf = new Map<string, string>();
    for (const [node, items] of overlay.byNode)
      for (const item of items)
        if (shown.has(node) && !nodeOf.has(item.item))
          nodeOf.set(item.item, node);
    for (const item of overlay.planned)
      if (shown.has(plannedNode(item)))
        nodeOf.set(item.item, plannedNode(item));
    const planned = new Map<string, DrawnEdge>();
    for (const c of overlay.connections) {
      const from = nodeOf.get(c.from),
        to = nodeOf.get(c.to);
      if (!from || !to || from === to) continue;
      const key = from + "\u0000" + to;
      const edge = planned.get(key) ?? {
        from,
        to,
        kinds: {},
        allOf: false,
        planned: true,
      };
      edge.kinds[c.kind] = (edge.kinds[c.kind] ?? 0) + 1;
      planned.set(key, edge);
    }
    drawnEdges.push(...planned.values());
  }
  return {
    nodes,
    // Links inside one node are part of its count, not an arrow.
    edges: drawnEdges.filter((e) => e.from !== e.to),
  };
}

export function panelFor(
  data: LevelData,
  drawn: { nodes: DrawnNode[]; edges: DrawnEdge[] },
  id: string,
): PanelNode | null {
  if (id.startsWith("plan:")) return { type: "plan", item: id.slice(5) };
  if ("focus" in data) return { type: "symbol", id };
  if ("planItem" in data) return null;
  if ("symbols" in data) {
    if (id === "@file") return { type: "file", path: data.path };
    if (id.startsWith("file:")) return { type: "file", path: id.slice(5) };
    if (data.symbols.some((s) => s.id === id)) return { type: "symbol", id };
  } else {
    const n = data.nodes.find((x) => x.id === id);
    if (n?.type === "file") return { type: "file", path: n.path };
  }
  const node = drawn.nodes.find((n) => n.id === id);
  if (!node) return null;
  const fan: FanCount[] = [];
  for (const e of data.edges)
    if (e.from !== e.to && (e.from === id || e.to === id))
      fan.push({
        direction: e.from === id ? "out" : "in",
        kind: e.kind,
        class: e.class,
        count: e.count,
      });
  for (const o of data.open)
    if (o.node === id)
      fan.push({
        direction: "out",
        kind: o.kind,
        class: o.resolution,
        count: o.count,
      });
  return { type: "group", node, fan };
}
