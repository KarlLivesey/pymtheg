// SPDX-License-Identifier: MIT
// The lines between the chosen record and what goes with it, drawn over the
// map where its records lie now.
import { useLayoutEffect, useState, type RefObject } from "react";
import type { MapTies, TieKind } from "../../../src/shared/plan-map";
import { lineTo, rowsOf, type Box, type Line } from "./map-lines";

/** Those that a line leads to. What is part of the other stands with it. */
const drawnKinds = ["needs", "neededBy", "linked"] as const;
interface Drawn {
  width: number;
  height: number;
  lines: Record<(typeof drawnKinds)[number], Line[]>;
}

export function MapLines({
  map,
  ties,
  /** Whatever else moves the records. */
  laid,
}: {
  map: RefObject<HTMLElement | null>;
  ties: MapTies;
  laid: unknown;
}) {
  const [drawn, setDrawn] = useState<Drawn>();
  useLayoutEffect(() => {
    const at = map.current;
    if (!at) return;
    const draw = () => setDrawn(drawnOn(at, ties));
    draw();
    const seen = new ResizeObserver(draw);
    seen.observe(at);
    return () => seen.disconnect();
  }, [map, ties, laid]);
  if (!drawn) return null;
  return (
    <svg
      className="map-lines"
      width={drawn.width}
      height={drawn.height}
      aria-hidden="true"
    >
      {drawnKinds.map((side) => (
        <g key={side} className={side}>
          {drawn.lines[side].map(({ id, path, end }) => (
            <g key={id}>
              <path d={path} />
              <circle cx={end.x} cy={end.y} r="3" />
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

function drawnOn(map: HTMLElement, ties: MapTies): Drawn {
  const origin = map.getBoundingClientRect();
  const boxes = new Map<string, Box>();
  for (const slate of map.querySelectorAll<HTMLElement>("[data-slate]")) {
    const { left, right, top, bottom } = slate.getBoundingClientRect();
    boxes.set(slate.dataset.slate!, {
      left: left - origin.left,
      right: right - origin.left,
      top: top - origin.top,
      bottom: bottom - origin.top,
    });
  }
  const rows = rowsOf(boxes.values()),
    from = boxes.get(ties.id);
  const lanes = {
    left: Math.min(...rows.map(({ left }) => left)) - 9,
    right: Math.max(...rows.map(({ right }) => right)) + 9,
  };
  const lines = (how: TieKind, side: "left" | "right") =>
    from
      ? ties.ties.flatMap((tie) => {
          const box = tie.how === how && boxes.get(tie.id);
          return box
            ? lineTo(rows, from, { id: tie.id, box }, side, lanes[side])
            : [];
        })
      : [];
  return {
    width: origin.width,
    height: origin.height,
    lines: {
      needs: lines("needs", "left"),
      neededBy: lines("neededBy", "right"),
      linked: lines("linked", "right"),
    },
  };
}
