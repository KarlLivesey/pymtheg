// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NODE_HEIGHT, NODE_WIDTH, type layout } from "./code-graph-layout";

function fitted(width: number, graphWidth: number) {
  const k = Math.min(1, width / graphWidth);
  return { x: (width - graphWidth * k) / 2, y: 0, k };
}

/** Pan and zoom change the transform. The parent supplies the drawing as
 * children so these interactions can reuse the same nodes and links. */
export function GraphViewport({
  placed,
  selected,
  onClear,
  children,
}: {
  placed: ReturnType<typeof layout>;
  selected: string | null;
  onClear: () => void;
  children: ReactNode;
}) {
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const panned = useRef(false);
  // A new level starts fitted to the panel.
  useEffect(() => {
    const width = box.current?.clientWidth ?? placed.width;
    setView(fitted(width, placed.width));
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
  return (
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
        panned.current = false;
        if ((e.target as Element).closest(".code-graph-node, .code-graph-zoom"))
          return;
        drag.current = { x: e.clientX - view.x, y: e.clientY - view.y };
      }}
      onPointerMove={(e) => {
        if (drag.current) {
          panned.current = true;
          setView({
            ...view,
            x: e.clientX - drag.current.x,
            y: e.clientY - drag.current.y,
          });
        }
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onPointerLeave={() => (drag.current = null)}
      onClick={(e) => {
        if (
          !panned.current &&
          !(e.target as Element).closest(".code-graph-node, .code-graph-zoom")
        )
          onClear();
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
          {children}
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
          onClick={() => setView({ ...view, k: Math.max(0.2, view.k / 1.25) })}
        >
          −
        </button>
        <button
          type="button"
          onClick={() => {
            const width = box.current?.clientWidth ?? placed.width;
            setView(fitted(width, placed.width));
          }}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
