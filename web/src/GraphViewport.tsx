// SPDX-License-Identifier: MIT
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { NODE_HEIGHT, NODE_WIDTH, type layout } from "./code-graph-layout";
import { IconButton } from "./ui/IconButton";
import { Button } from "./ui/Button";

type Layout = ReturnType<typeof layout>;
type View = {
  x: number;
  y: number;
  k: number;
  width: number;
  mode: "width" | "fit" | "manual";
};

function sameLayout(a: Layout, b: Layout) {
  if (a === b) return true;
  if (
    a.width !== b.width ||
    a.height !== b.height ||
    a.positions.size !== b.positions.size
  )
    return false;
  for (const [id, point] of a.positions) {
    const next = b.positions.get(id);
    if (!next || next.x !== point.x || next.y !== point.y) return false;
  }
  return true;
}

function fitted(
  area: HTMLDivElement,
  graph: Layout,
  controls?: HTMLDivElement | null,
): View {
  const width = area.clientWidth || graph.width;
  let k = Math.min(1, width / graph.width);
  if (controls && area.clientHeight) {
    k = Math.min(k, area.clientHeight / graph.height);
    // Narrow, centred graphs can use the full height beside the buttons.
    if (
      (width + graph.width * k) / 2 > controls.offsetLeft &&
      controls.offsetTop > 0
    )
      k = Math.min(k, controls.offsetTop / graph.height);
  }
  return {
    x: (width - graph.width * k) / 2,
    y: 0,
    k,
    width,
    mode: controls ? "fit" : "width",
  };
}

/** Pan and zoom change the transform. The parent supplies the drawing as
 * children so these interactions can reuse the same nodes and links. */
export function GraphViewport({
  placed,
  selected,
  reveal,
  onClear,
  children,
}: {
  placed: Layout;
  selected: string | null;
  reveal: string | null;
  onClear: () => void;
  children: ReactNode;
}) {
  const [view, setView] = useState<View>({
    x: 0,
    y: 0,
    k: 1,
    width: 0,
    mode: "width",
  });
  const box = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const panned = useRef(false);
  const previous = useRef<{
    placed: Layout;
    selected: string | null;
    reveal: string | null;
  } | null>(null);

  function zoom(factor: number, point?: { x: number; y: number }) {
    const area = box.current;
    if (!area) return;
    // Buttons follow the top-centred layout. Wheel zoom follows the pointer.
    const anchor = point ?? { x: area.clientWidth / 2, y: 0 };
    const minimum = Math.min(0.2, fitted(area, placed, controls.current).k);
    setView((v) => {
      // After a resize, zooming out must never enlarge a previously fitted graph.
      const k = Math.min(3, Math.max(Math.min(minimum, v.k), v.k * factor));
      return {
        ...v,
        mode: "manual",
        k,
        x: anchor.x - ((anchor.x - v.x) * k) / v.k,
        y: anchor.y - ((anchor.y - v.y) * k) / v.k,
      };
    });
  }

  const showNode = useCallback(
    (target: string) => {
      const area = box.current;
      const buttons = controls.current;
      const p = placed.positions.get(target);
      if (!area || !p) return;
      setView((v) => {
        const x = v.x + p.x * v.k,
          y = v.y + p.y * v.k;
        const right = x + NODE_WIDTH * v.k;
        const bottom = y + NODE_HEIGHT * v.k;
        if (
          x >= 0 &&
          y >= 0 &&
          right <= area.clientWidth &&
          bottom <= area.clientHeight &&
          (!buttons ||
            right <= buttons.offsetLeft ||
            bottom <= buttons.offsetTop)
        )
          return v;
        return {
          ...v,
          mode: "manual",
          x: area.clientWidth / 2 - (p.x + NODE_WIDTH / 2) * v.k,
          y: area.clientHeight / 2 - (p.y + NODE_HEIGHT / 2) * v.k,
        };
      });
    },
    [placed],
  );

  useEffect(() => {
    const area = box.current;
    if (!area) return;
    // A refresh can replace the data without moving any nodes. Keep the
    // user's zoom and pan, even if they panned away from the selection.
    const last = previous.current;
    previous.current = { placed, selected, reveal };
    const changed = !last || !sameLayout(last.placed, placed);
    if (changed) setView(fitted(area, placed));
    // A jump can bring the already selected declaration back into view.
    else if (last.selected === selected && last.reveal === reveal) return;

    // Reveal a breadcrumb's child when fitting the layout. Clearing a
    // selection afterwards should leave the user's pan and zoom alone.
    const target = selected ?? (changed ? reveal : null);
    if (target) showNode(target);
  }, [selected, placed, reveal, showNode]);

  useEffect(() => {
    const area = box.current;
    if (!area) return;
    const observer = new ResizeObserver(() => {
      const graph = previous.current?.placed;
      const width = area.clientWidth;
      if (!graph || !width || !area.clientHeight) return;
      setView((v) => {
        if (v.mode === "fit") return fitted(area, graph, controls.current);
        if (v.width === width) return v;
        if (v.mode === "width") return fitted(area, graph);
        // Keep the same graph point at the horizontal centre after a pan,
        // zoom or jump to a node. The vertical origin stays at the top.
        return { ...v, width, x: v.x + (width - v.width) / 2 };
      });
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={box}
      className="code-graph-canvas"
      onWheel={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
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
            mode: "manual",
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
        onFocus={(e) => {
          // Keep a pointer target still between press and click.
          const id = e.target.getAttribute("data-node");
          if (id && e.target.matches(":focus-visible")) showNode(id);
        }}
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
      <div ref={controls} className="code-graph-zoom">
        <IconButton label="Zoom in" onClick={() => zoom(1.25)}>
          +
        </IconButton>
        <IconButton label="Zoom out" onClick={() => zoom(1 / 1.25)}>
          −
        </IconButton>
        <Button
          look="quiet"
          bar
          type="button"
          onClick={() => {
            if (box.current)
              setView(fitted(box.current, placed, controls.current));
          }}
        >
          Fit
        </Button>
      </div>
    </div>
  );
}
