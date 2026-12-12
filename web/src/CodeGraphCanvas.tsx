// SPDX-License-Identifier: MIT
// One level of the code graph drawn as boxes and weighted arrows, with pan
// and zoom. Links of one pair of nodes are drawn as one arrow whose width
// grows with their count; its tooltip lists the counts by kind.
import { useEffect, useMemo, useRef, useState } from "react";
import { layout, NODE_HEIGHT, NODE_WIDTH } from "./code-graph-layout";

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
const total = (edge: DrawnEdge) =>
  Object.values(edge.kinds).reduce((t, n) => t + n, 0);

export function CodeGraphCanvas({
  nodes,
  edges,
  selected: selection,
  shown = null,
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
  showOpen: boolean;
  /** Dim the nodes that hold no planned item. */
  planOnly: boolean;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
}) {
  // A dense level draws its strongest ties; a selected node shows all of its own.
  const strong = useMemo(
    () =>
      edges.length <= EDGE_LIMIT
        ? edges
        : [...edges].sort((a, b) => total(b) - total(a)).slice(0, EDGE_LIMIT),
    [edges],
  );
  const placed = useMemo(
    () =>
      layout(
        nodes.map((n) => n.id),
        strong.map((e) => ({ from: e.from, to: e.to, weight: total(e) })),
      ),
    [nodes, strong],
  );
  // The panel can show a declaration folded into another node. Only dim
  // unrelated nodes and links when the selection has a place on this canvas.
  const selected =
    selection && placed.positions.has(selection) ? selection : null;
  const drawn = selected
    ? [
        ...strong,
        ...edges.filter(
          (e) =>
            (e.from === selected || e.to === selected) && !strong.includes(e),
        ),
      ]
    : strong;
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  // A new level starts fitted to the panel.
  useEffect(() => {
    const width = box.current?.clientWidth ?? placed.width;
    const k = Math.min(1, width / placed.width);
    setView({ x: (width - placed.width * k) / 2, y: 0, k });
  }, [placed]);
  // A node chosen elsewhere (search, ranking) is brought into view.
  useEffect(() => {
    const p = selected ? placed.positions.get(selected) : undefined;
    const area = box.current;
    if (!p || !area) return;
    setView((v) => {
      const x = v.x + p.x * v.k,
        y = v.y + p.y * v.k;
      const inside =
        x >= 0 &&
        y >= 0 &&
        x + NODE_WIDTH * v.k <= area.clientWidth &&
        y + NODE_HEIGHT * v.k <= area.clientHeight;
      return inside
        ? v
        : {
            ...v,
            x: area.clientWidth / 2 - (p.x + NODE_WIDTH / 2) * v.k,
            y: area.clientHeight / 2 - (p.y + NODE_HEIGHT / 2) * v.k,
          };
    });
  }, [selected, placed]);
  // A loop, not a spread: a level may have more edges than a call takes.
  let heaviest = 1;
  for (const e of edges) heaviest = Math.max(heaviest, total(e));
  const near = new Set(
    selected
      ? edges
          .filter((e) => e.from === selected || e.to === selected)
          .flatMap((e) => [e.from, e.to])
      : [],
  );
  const position = (id: string) => placed.positions.get(id)!;
  return (
    <div className="code-graph-stage">
      {edges.length > strong.length && (
        <p className="muted code-graph-tie-note">
          Showing the {strong.length} strongest of {edges.length} ties. Select a
          node to see all of its ties.
        </p>
      )}
      <div
        ref={box}
        className="code-graph-canvas"
        onWheel={(e) => {
          const rect = box.current!.getBoundingClientRect();
          const k = Math.min(
            3,
            Math.max(0.2, view.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15)),
          );
          const px = e.clientX - rect.left,
            py = e.clientY - rect.top;
          setView({
            k,
            x: px - ((px - view.x) * k) / view.k,
            y: py - ((py - view.y) * k) / view.k,
          });
        }}
        onPointerDown={(e) => {
          if ((e.target as Element).closest(".code-graph-node")) return;
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
        }}
        onPointerMove={(e) => {
          if (drag.current)
            setView({
              ...view,
              x: e.clientX - drag.current.x,
              y: e.clientY - drag.current.y,
            });
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerLeave={() => (drag.current = null)}
        onClick={(e) => {
          if (!(e.target as Element).closest(".code-graph-node"))
            onSelect(null);
        }}
      >
        <svg
          width="100%"
          height="100%"
          role="group"
          aria-label="Code graph; the same nodes are listed beside it"
        >
          <defs>
            <marker
              id="code-graph-arrow"
              viewBox="0 0 10 10"
              refX="10"
              refY="5"
              markerUnits="userSpaceOnUse"
              markerWidth="11"
              markerHeight="11"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {drawn.map((edge) => {
              const a = position(edge.from),
                b = position(edge.to);
              if (!a || !b) return null;
              const count = total(edge);
              const x1 = a.x + NODE_WIDTH / 2,
                x2 = b.x + NODE_WIDTH / 2;
              const down = b.y > a.y;
              const y1 = down ? a.y + NODE_HEIGHT : a.y,
                y2 = down ? b.y : b.y + NODE_HEIGHT;
              const bend = b.y === a.y ? -60 : (y2 - y1) / 2;
              const kinds = Object.entries(edge.kinds).sort(
                (p, q) => q[1] - p[1],
              );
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
                  d={`M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`}
                  strokeWidth={1 + 5 * Math.sqrt(count / heaviest)}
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
              const dim =
                selected && node.id !== selected && !near.has(node.id);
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
          </g>
        </svg>
        <div className="code-graph-zoom">
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => setView({ ...view, k: Math.min(3, view.k * 1.25) })}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() =>
              setView({ ...view, k: Math.max(0.2, view.k / 1.25) })
            }
          >
            −
          </button>
          <button
            type="button"
            onClick={() => {
              const width = box.current?.clientWidth ?? placed.width;
              const k = Math.min(1, width / placed.width);
              setView({ x: (width - placed.width * k) / 2, y: 0, k });
            }}
          >
            Fit
          </button>
        </div>
      </div>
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
