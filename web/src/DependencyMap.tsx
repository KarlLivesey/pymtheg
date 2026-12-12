// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import type { SymbolView } from "../../src/studio/protocol";
import { useAnalysisPage } from "./AnalysisList";

export interface DependencyGraph {
  incoming: Map<string, Set<string>>;
  outgoing: Map<string, Set<string>>;
  nodes: Map<string, SymbolView>;
}

function useMapColumn(
  graph: DependencyGraph,
  root: string | undefined,
  direction: "incoming" | "outgoing",
) {
  const rows = useMemo(() => {
    const links: SymbolView[] = [];
    if (root) {
      for (const id of graph[direction].get(root) ?? []) {
        const symbol = graph.nodes.get(id);
        if (symbol && id !== root) links.push(symbol);
      }
    }
    return links;
  }, [graph, root, direction]);
  return useAnalysisPage({
    rows,
    pageSize: 6,
    showLabel: true,
    label: direction === "incoming" ? "Incoming" : "Outgoing",
  });
}

export function DependencyMap({
  symbols,
  graph,
  selected,
  onSelect,
  onOpen,
}: {
  symbols: SymbolView[];
  graph: DependencyGraph;
  selected: string;
  onSelect: (id: string) => void;
  onOpen: (symbol: SymbolView) => void;
}) {
  const root =
    graph.nodes.get(selected) ??
    symbols.find((s) => s.kind === "flow") ??
    symbols[0];
  const { page: left, pager: incoming } = useMapColumn(
    graph,
    root?.id,
    "incoming",
  );
  const { page: right, pager: outgoing } = useMapColumn(
    graph,
    root?.id,
    "outgoing",
  );
  if (!root) return null;
  const height = Math.max(left.length, right.length, 1) * 64 + 24;
  const y = (index: number, count: number) =>
    (height - count * 64) / 2 + index * 64 + 32;
  const card = (symbol: SymbolView, center = false) => (
    <button
      key={symbol.id}
      className={`dependency-node ${center ? "center-node" : ""}`}
      title={symbol.signature}
      aria-label={`Explore ${symbol.name}`}
      onClick={() => onSelect(symbol.id)}
    >
      <strong>{symbol.name}</strong>
      <span>{symbol.kind}</span>
    </button>
  );
  if (!left.length && !right.length)
    return (
      <section className="dependency-map" aria-label="Component dependencies">
        <p className="map-empty">
          {root.name} has no direct consumers or dependencies.{" "}
          <button
            className="text-link"
            title={root.signature}
            onClick={() => onSelect(root.id)}
          >
            Explore {root.name}
          </button>{" "}
          <button className="text-link" onClick={() => onOpen(root)}>
            Open {root.name} source ↗
          </button>
        </p>
      </section>
    );
  return (
    <section className="dependency-map" aria-label="Component dependencies">
      <div className="map-heading">
        <div>
          <h3>How {root.name} fits into the design</h3>
        </div>
        <button className="text-link" onClick={() => onOpen(root)}>
          Open {root.name} source ↗
        </button>
      </div>
      {incoming}
      {outgoing}
      <div className="map-column-labels">
        <span>Depends on {root.name}</span>
        <span>Selected component</span>
        <span>{root.name} depends on</span>
      </div>
      <div className="map-canvas" style={{ height }}>
        <svg
          viewBox={`0 0 1000 ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="dependency-arrow"
              markerWidth="6"
              markerHeight="6"
              refX="5"
              refY="3"
              orient="auto"
            >
              <path d="M 0 0 L 6 3 L 0 6 z" />
            </marker>
          </defs>
          {left.map((s, i) => (
            <path
              key={s.id}
              d={`M 280 ${y(i, left.length)} C 325 ${y(i, left.length)},325 ${height / 2},380 ${height / 2}`}
              markerEnd="url(#dependency-arrow)"
            />
          ))}
          {right.map((s, i) => (
            <path
              key={s.id}
              d={`M 620 ${height / 2} C 675 ${height / 2},675 ${y(i, right.length)},720 ${y(i, right.length)}`}
              markerEnd="url(#dependency-arrow)"
            />
          ))}
        </svg>
        <div className="map-column">
          {left.map((s) => card(s))}
          {!left.length && <p className="no-relations">None</p>}
        </div>
        <div className="map-column center-column">{card(root, true)}</div>
        <div className="map-column">
          {right.map((s) => card(s))}
          {!right.length && <p className="no-relations">None</p>}
        </div>
      </div>
    </section>
  );
}
