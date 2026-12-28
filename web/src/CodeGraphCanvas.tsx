// SPDX-License-Identifier: MIT
// One level of the code graph drawn as boxes and weighted arrows, with pan
// and zoom. Links of one pair of nodes are drawn as one arrow whose width
// grows with their count; its tooltip lists the counts by kind.
import { useMemo } from "react";
import { GraphViewport } from "./GraphViewport";
import { layout, NODE_HEIGHT, NODE_WIDTH } from "./code-graph-layout";
import { phoneLines, straightLine } from "./code-graph-lines";
import {
  addTie,
  keepStrongest,
  weightOf,
  type WeightedTie,
} from "./code-graph-ties";
import { usePhone } from "./useCompactArchitecture";

export interface DrawnNode {
  id: string;
  label: string;
  detail: string;
  /** The first line of its documentation comment, shown on hover. */
  note?: string | null;
  type: "dir" | "file" | "symbol" | "elsewhere" | "planned";
  /** Planned items whose code is in this node, and how many are built. */
  plan?: { items: number; built: number };
  /** Links whose target is unknown, and links that only reach libraries. */
  unresolved: number;
  library: number;
}
export interface DrawnEdge {
  from: string;
  to: string;
  /** Count by link kind. */
  kinds: Record<string, number>;
  /** Every counted link is one of a complete set of several targets. */
  allOf: boolean;
  /** A connection the plan states (not a link in the code). */
  planned?: boolean;
}
export const KIND_GROUPS: { id: string; label: string; kinds: string[] }[] = [
  { id: "calls", label: "Calls", kinds: ["calls"] },
  { id: "imports", label: "Imports", kinds: ["imports", "exports", "modules"] },
  {
    id: "implements",
    label: "Implements",
    kinds: ["implements", "extends", "embeds"],
  },
  { id: "types", label: "Type uses", kinds: ["types", "receiver"] },
  { id: "references", label: "Other references", kinds: [] },
];
export const groupOf = (kind: string) =>
  KIND_GROUPS.find((g) => g.kinds.includes(kind))?.id ?? "references";
const EDGE_LIMIT = 120;

function canvasTies(edges: DrawnEdge[]) {
  const strong: WeightedTie[] = [];
  let heaviest = 1;
  for (const edge of edges) {
    const weight = addTie(strong, edge, EDGE_LIMIT);
    heaviest = Math.max(heaviest, weight);
  }
  // Keep the original drawing order when all ties fit.
  if (strong.length > EDGE_LIMIT) keepStrongest(strong, EDGE_LIMIT);
  return { strong, heaviest };
}

export function CodeGraphCanvas({
  nodes,
  edges,
  selected: selection,
  shown = null,
  reveal = null,
  showOpen,
  planOnly,
  onSelect,
  onOpen,
}: {
  nodes: DrawnNode[];
  edges: DrawnEdge[];
  selected: string | null;
  /** With no node selected, the node a panel beside shows: marked as the
   * chosen one, without dimming the rest as a selection does. */
  shown?: string | null;
  /** The target of a breadcrumb or declaration jump on this page. */
  reveal?: string | null;
  showOpen: boolean;
  /** Dim the nodes that hold no planned item. */
  planOnly: boolean;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
}) {
  const { strong, heaviest } = useMemo(() => canvasTies(edges), [edges]);
  const onPhone = usePhone();
  const placed = useMemo(
    () =>
      layout(
        nodes.map((n) => n.id),
        strong.map(({ edge, weight }) => ({
          from: edge.from,
          to: edge.to,
          weight,
        })),
        onPhone,
      ),
    [nodes, strong, onPhone],
  );
  // The panel can show a declaration folded into another node. Only dim
  // unrelated nodes and links when the selection has a place on this canvas.
  const selected =
    selection && placed.positions.has(selection) ? selection : null;
  // A selected node also shows its weaker ties, in input order.
  const { drawn, near } = useMemo(() => {
    const near = new Set<string>();
    if (!selected) return { drawn: strong, near };
    const drawn = [...strong];
    const shownEdges = new Set(strong.map(({ edge }) => edge));
    for (const edge of edges) {
      if (edge.from !== selected && edge.to !== selected) continue;
      near.add(edge.from);
      near.add(edge.to);
      if (!shownEdges.has(edge)) drawn.push({ edge, weight: weightOf(edge) });
    }
    return { drawn, near };
  }, [edges, selected, strong]);
  const position = (id: string) => placed.positions.get(id)!;
  const lines = useMemo(() => {
    const ends = drawn.flatMap(({ edge }) => {
      const a = placed.positions.get(edge.from),
        b = placed.positions.get(edge.to);
      return a && b ? [{ edge, ends: [a, b] as const }] : [];
    });
    const paths = onPhone
      ? phoneLines(
          placed.positions.values(),
          ends.map((one) => one.ends),
        )
      : ends.map(({ ends: [a, b] }) => straightLine(a, b));
    return new Map(ends.map(({ edge }, i) => [edge, paths[i]!]));
  }, [drawn, placed, onPhone]);
  return (
    <div className="code-graph-stage">
      {edges.length > strong.length && (
        <p className="muted code-graph-tie-note">
          Showing the {strong.length} strongest of {edges.length} ties. Select a
          node to see all of its ties.
        </p>
      )}
      <GraphViewport
        placed={placed}
        selected={selected}
        reveal={reveal}
        onClear={() => onSelect(null)}
      >
        {drawn.map(({ edge, weight: count }) => {
          const line = lines.get(edge);
          if (!line) return null;
          const kinds = Object.entries(edge.kinds).sort((p, q) => q[1] - p[1]);
          const dim =
            selected && edge.from !== selected && edge.to !== selected;
          return (
            <path
              key={
                (edge.planned ? "plan\u0000" : "") +
                edge.from +
                "\u0000" +
                edge.to
              }
              className={`code-graph-edge ${edge.planned ? "planned" : `kind-${groupOf(kinds[0]![0])}`} ${edge.allOf ? "all-of" : ""} ${dim ? "dim" : ""}`}
              d={line}
              strokeWidth={1 + (onPhone ? 2 : 5) * Math.sqrt(count / heaviest)}
              markerEnd="url(#code-graph-arrow)"
            >
              <title>
                {(edge.planned
                  ? "Planned: "
                  : `${count} link${count === 1 ? "" : "s"}${edge.allOf ? " (all of several targets)" : ""}: `) +
                  kinds.map(([k, n]) => `${n} ${k}`).join(", ")}
              </title>
            </path>
          );
        })}
        {nodes.map((node) => {
          const p = position(node.id);
          if (!p) return null;
          const dim = selected && node.id !== selected && !near.has(node.id);
          const chosen = node.id === (selected ?? shown);
          return (
            <g
              key={node.id}
              className={`code-graph-node type-${node.type} ${node.plan ? "in-plan" : ""} ${chosen ? "selected" : ""} ${dim || (planOnly && !node.plan && node.type !== "planned") ? "dim" : ""}`}
              transform={`translate(${p.x} ${p.y})`}
              role="button"
              tabIndex={0}
              aria-pressed={chosen}
              aria-label={`${node.label}, ${node.detail}`}
              data-node={node.id}
              onClick={() => onSelect(node.id)}
              onDoubleClick={() => onOpen(node.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onOpen(node.id);
                if (e.key === "Escape" && selection !== null) {
                  e.preventDefault();
                  onSelect(null);
                }
                if (e.key === " ") {
                  e.preventDefault();
                  onSelect(node.id);
                }
              }}
            >
              <title>{`${node.label}\n${node.detail}${node.note ? "\n\n" + node.note : ""}`}</title>
              <rect width={NODE_WIDTH} height={NODE_HEIGHT} rx="8" />
              <text x="10" y="20" className="label">
                {clip(node.label, node.plan ? 18 : 24)}
              </text>
              {node.plan && (
                <text
                  x={NODE_WIDTH - 8}
                  y="20"
                  className="plan-tag"
                  textAnchor="end"
                >
                  {`plan ${node.plan.built}/${node.plan.items}`}
                </text>
              )}
              <text x="10" y="38" className="detail">
                {clip(node.detail, 30)}
              </text>
              {showOpen && node.unresolved + node.library > 0 && (
                <text x="10" y="55" className="open">
                  {node.unresolved
                    ? `${short(node.unresolved)} unresolved`
                    : ""}
                  {node.unresolved && node.library ? " · " : ""}
                  {node.library ? `${short(node.library)} library` : ""}
                </text>
              )}
            </g>
          );
        })}
      </GraphViewport>
    </div>
  );
}

const clip = (text: string, length: number) =>
  text.length > length ? text.slice(0, length - 1) + "…" : text;
export const short = (n: number) =>
  n >= 10000
    ? Math.round(n / 1000) + "k"
    : n >= 1000
      ? (n / 1000).toFixed(1) + "k"
      : String(n);
