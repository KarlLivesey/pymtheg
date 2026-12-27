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
import { plannedNode, stateWord, type PlanOverlay } from "./code-graph-plan";
import type { PanelNode } from "./CodeGraphPanel";

export type Level =
  | { type: "folder"; dir: string; page?: number; anchor?: string }
  | { type: "file"; path: string; page?: number; anchor?: string }
  | {
      type: "focus";
      id: string;
      name: string;
      file: string;
      direction: "out" | "in";
      /** 1 is told as a list, more is drawn. */
      depth: number;
      /** The list holds only what is in this folder. */
      under?: string;
    }
  | {
      type: "path";
      from: string;
      to: string;
      name: string;
      file: string;
      depth: number;
    }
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
  kinds: ReadonlySet<string>,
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
      // The drawing has no node for a declaration that the page does not list.
      const held = [
        overlay.byNode.get(node.id),
        ...(node.id === "@file" ? overlay.unlisted.values() : []),
      ].filter((one) => one !== undefined);
      if (held.length)
        node.plan = {
          items: held.reduce((n, one) => n + one.items, 0),
          built: held.reduce((n, one) => n + one.built, 0),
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
            : `${item.kind} · ${stateWord(item.state)}`,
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
    // A planned connection joins the nodes that show its two items here
    // (worked out by the server): a planned node, or the node holding the
    // item's code.
    const shown = new Set(nodes.map((n) => n.id));
    const planned = overlay.connections
      .filter((c) => shown.has(c.from) && shown.has(c.to) && c.from !== c.to)
      .map(
        (c): DrawnEdge => ({
          from: c.from,
          to: c.to,
          kinds: { ...c.kinds },
          allOf: false,
          planned: true,
        }),
      );
    drawnEdges.push(...planned);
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
  let folder: string | undefined;
  if ("focus" in data) return { type: "symbol", id };
  if ("planItem" in data) return null;
  if ("symbols" in data) {
    if (id === "@file") return { type: "file", path: data.path };
    if (id.startsWith("file:")) return { type: "file", path: id.slice(5) };
    // Search also finds declarations folded into a parent or the overflow
    // node. Their stored symbol IDs still open the exact detail and source.
    if (id.startsWith("symbol:")) return { type: "symbol", id };
  } else {
    const n = data.nodes.find((x) => x.id === id);
    if (n?.type === "file") return { type: "file", path: n.path };
    if (n?.type === "dir") folder = n.path;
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
  return folder === undefined
    ? { type: "group", node, fan }
    : { type: "group", node, fan, path: folder };
}
