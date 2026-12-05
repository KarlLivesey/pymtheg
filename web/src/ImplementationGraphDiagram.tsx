// SPDX-License-Identifier: MIT
import type { GraphPage } from "../../src/implementation/protocol";
import { statusText } from "./ImplementationGraphStatus";

/**
 * The first twelve records of a page drawn as plan-to-code links (gaps) or as
 * a graph of their visible connections. The record list offers the same nodes.
 */
export function ImplementationGraphDiagram({
  mode,
  items,
  edges,
  selected,
  onChoose: choose,
}: {
  mode: "planned" | "existing" | "gaps";
  items: GraphPage["items"];
  edges: GraphPage["edges"];
  selected: string;
  onChoose: (id: string) => void;
}) {
  const scoped = items.slice(0, 12);
  const positions = new Map(
    scoped.map((n, i) => [
      n.id,
      { x: 24 + (i % 3) * 242, y: 30 + Math.floor(i / 3) * 118 },
    ]),
  );
  const scopedEdges = edges
    .filter((e) => e.to && positions.has(e.from) && positions.has(e.to))
    .slice(0, 36);
  return (
    <details className="implementation-diagram" open>
      <summary>
        {mode === "gaps"
          ? `This page · ${scoped.length} planned records · ${scoped.reduce((total, n) => total + (n.linkCount ?? 0), 0)} explicit code links`
          : `Graph of this page · ${scoped.length} nodes · ${scopedEdges.length} visible connections`}
      </summary>
      <div
        className="implementation-canvas"
        tabIndex={0}
        role="region"
        aria-label="Scrollable system diagram"
      >
        {mode === "gaps" ? (
          <svg
            viewBox={`0 0 750 ${Math.max(155, scoped.length * 108 + 45)}`}
            role="group"
            aria-label="Plan to code links; equivalent details are in the selectable list below"
          >
            <text x="24" y="23" fontSize="14" fill="#385d68">
              PLANNED
            </text>
            <text x="438" y="23" fontSize="14" fill="#385d68">
              EXISTING CODE
            </text>
            {scoped.map((n, i) => (
              <g
                key={n.id}
                role="button"
                tabIndex={0}
                aria-label={`Inspect ${n.name}`}
                onClick={() => choose(n.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    choose(n.id);
                  }
                }}
                transform={`translate(0 ${40 + i * 108})`}
              >
                <rect
                  x="20"
                  width="266"
                  height="78"
                  rx="9"
                  fill={selected === n.id ? "#d7efea" : "white"}
                  stroke="#87aea8"
                />
                <text x="32" y="29" fontSize="15" fill="#173f49">
                  <title>{n.name}</title>
                  {n.name.length > 27 ? n.name.slice(0, 26) + "…" : n.name}
                </text>
                <text x="32" y="54" fontSize="13" fill="#45636e">
                  <title>{statusText(n)}</title>
                  {statusText(n, true)}
                </text>
                <line
                  x1="287"
                  y1="39"
                  x2="427"
                  y2="39"
                  stroke={n.code ? "#468c7f" : "#aabfc5"}
                  strokeDasharray={n.code ? undefined : "5 4"}
                />
                <rect
                  x="428"
                  width="298"
                  height="78"
                  rx="9"
                  fill={n.code ? "#eef6f4" : "#f5f7f8"}
                  stroke="#bacdd2"
                  strokeDasharray={n.code ? undefined : "5 4"}
                />
                <text x="440" y="29" fontSize="15" fill="#173f49">
                  <title>
                    {n.codeLinks?.map((link) => link.name).join(", ") ??
                      n.code?.name ??
                      "No confirmed code link"}
                  </title>
                  {(n.linkCount ?? 0) > 1
                    ? `${n.linkCount} linked declarations`
                    : n.code
                      ? n.code.name.length > 28
                        ? n.code.name.slice(0, 27) + "…"
                        : n.code.name
                      : "No confirmed code link"}
                </text>
                <text x="440" y="54" fontSize="12" fill="#45636e">
                  {(n.linkCount ?? 0) > 1
                    ? "Select the record to inspect each link"
                    : n.code
                      ? n.code.file.length > 33
                        ? n.code.file.slice(0, 32) + "…"
                        : n.code.file
                      : "Review and link a declaration"}
                </text>
              </g>
            ))}
          </svg>
        ) : (
          <svg
            viewBox={`0 0 750 ${Math.max(160, Math.ceil(scoped.length / 3) * 118 + 30)}`}
            role="group"
            aria-label={`${mode} graph; the selectable record list below provides the same nodes`}
          >
            <defs>
              <marker
                id="implementation-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#7b969e" />
              </marker>
            </defs>
            {scopedEdges.map((edge, i) => {
              const a = positions.get(edge.from)!,
                b = positions.get(edge.to!)!;
              return (
                <line
                  key={i}
                  x1={a.x + 105}
                  y1={a.y + 72}
                  x2={b.x + 105}
                  y2={b.y}
                  stroke="#7b969e"
                  strokeWidth="1.5"
                  markerEnd="url(#implementation-arrow)"
                />
              );
            })}
            {scoped.map((n) => {
              const p = positions.get(n.id)!;
              return (
                <g
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect ${n.name}`}
                  onClick={() => choose(n.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      choose(n.id);
                    }
                  }}
                  transform={`translate(${p.x} ${p.y})`}
                >
                  <rect
                    width="210"
                    height="74"
                    rx="9"
                    fill={selected === n.id ? "#d7efea" : "white"}
                    stroke={selected === n.id ? "#187366" : "#b4c9cf"}
                    strokeWidth="2"
                  />
                  <text x="12" y="28" fontSize="15" fill="#163e49">
                    {n.name.length > 23 ? n.name.slice(0, 22) + "…" : n.name}
                  </text>
                  <text x="12" y="52" fontSize="12" fill="#48616b">
                    <title>{statusText(n)}</title>
                    {statusText(n, true)}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <p>
        Connections outside these nodes are retained in the selected record's
        relationship list. Use search and pages to explore the full graph.
      </p>
    </details>
  );
}
