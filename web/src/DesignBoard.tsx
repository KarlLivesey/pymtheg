// SPDX-License-Identifier: MIT
import { useEffect, useRef, type ReactNode } from "react";
import { connectionLabel } from "./DesignFocus";
import type {
  DesignLevel as PlanLevel,
  DesignNode as PlanNode,
} from "../../src/studio/design-graph";

export type DesignNode = Omit<PlanNode, "type"> & {
  type: PlanNode["type"] | "declaration";
};
export type DesignLevel = Omit<PlanLevel, "nodes"> & { nodes: DesignNode[] };

type Neighbours = Map<string, Record<string, number>>;

function Connections({
  title,
  nodes,
  links,
  choose,
}: {
  title: "Incoming" | "Outgoing";
  nodes: DesignNode[];
  links: Neighbours;
  choose: (id: string) => void;
}) {
  if (!links.size) return null;
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {nodes.map((node) => {
        const kinds = links.get(node.id);
        if (!kinds) return null;
        return (
          <button
            key={node.id}
            className="design-neighbour"
            onClick={() => choose(node.id)}
          >
            <strong>{node.label}</strong>
            <span>
              {Object.entries(kinds)
                .map(
                  ([kind, count]) =>
                    connectionLabel(kind, title === "Incoming") + " × " + count,
                )
                .join(" · ")}
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** Browse and Network have the same targets, selection and page controls.
 * The readable grid highlights only the chosen node's direct neighbours. */
export function DesignBoard({
  data,
  shownId,
  choose,
  follow,
  open,
  onOpenCode,
  move,
  canvas,
}: {
  data: DesignLevel;
  shownId: string | null;
  choose: (id: string) => void;
  follow: (id: string) => void;
  open: (id: string) => void;
  onOpenCode: () => void;
  move: (offset: number) => void;
  canvas: ReactNode;
}) {
  const { nodes, edges, group, nextOffset, offset } = data;
  const chosen = nodes.find((n) => n.id === shownId);
  const incoming: Neighbours = new Map(),
    outgoing: Neighbours = new Map();
  for (const edge of edges) {
    if (edge.from === shownId) outgoing.set(edge.to, edge.kinds);
    if (edge.to === shownId) incoming.set(edge.from, edge.kinds);
  }
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const network = !!canvas;
  useEffect(() => {
    // In Network the node list can be below the canvas on a phone.
    if (network) return;
    panel.current?.scrollTo(0, 0);
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shownId, network]);

  const internal = chosen?.internal && (
    <section className="design-internal" aria-label="Within this group">
      <h3>Within this group</h3>
      <p className="muted">Choose an example to follow its links.</p>
      {chosen.internal.map(({ kind, count, target }) => (
        <button
          key={kind}
          className="design-neighbour"
          onClick={() => follow(target)}
        >
          <span>
            {connectionLabel(kind, false)} × {count}
          </span>
          <strong>Explore {target.slice(5)}</strong>
        </button>
      ))}
    </section>
  );

  const list = (
    <ul className="code-graph-list">
      {nodes.map((n) => {
        const selected = shownId === n.id;
        const links = n.internal?.reduce((sum, link) => sum + link.count, 0);
        const from = incoming.has(n.id),
          to = outgoing.has(n.id);
        return (
          <li key={n.id} className={from || to ? "connected" : undefined}>
            <button
              ref={selected ? active : undefined}
              aria-pressed={selected}
              onClick={() => choose(n.id)}
              onDoubleClick={() => open(n.id)}
            >
              <strong>{n.label}</strong>{" "}
              <span className="muted">
                {n.type === "group" && n.rootKind
                  ? (n.records === 1 ? "1 record" : n.records + " records") +
                    " · " +
                    n.rootKind
                  : n.type === "more"
                    ? ""
                    : n.detail}
                {links
                  ? ` · ${links} internal ${links === 1 ? "link" : "links"}`
                  : ""}
              </span>
              {!network && (from || to) && (
                <span
                  className="design-direction-mark"
                  role="img"
                  aria-label={
                    from && to
                      ? "Both directions"
                      : from
                        ? "Incoming"
                        : "Outgoing"
                  }
                >
                  {from && to ? "↔" : from ? "←" : "→"}
                </span>
              )}
            </button>
            {!network && n.type === "group" && (
              <button
                className="design-enter"
                aria-label={"Open " + n.label}
                onClick={() => open(n.id)}
              >
                ›
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className={"code-graph-body " + (network ? "" : "design-board")}>
      {canvas || list}
      <div
        ref={panel}
        className="code-graph-panel"
        role="region"
        aria-label="Design graph nodes"
      >
        {chosen && (
          <div className="code-graph-selected">
            <h2>{chosen.label}</h2>
            <p className="muted">{chosen.detail}</p>
            {chosen.codeLinks > 0 && (
              <p>
                {chosen.codeLinks} code links{" "}
                <button className="text-link" onClick={onOpenCode}>
                  Open the code graph
                </button>
              </p>
            )}
            <button className="button primary" onClick={() => open(chosen.id)}>
              {chosen.type === "group"
                ? "Show its records"
                : chosen.type === "record"
                  ? chosen.conflict
                    ? "Open in Architecture"
                    : "Explore record"
                  : chosen.type === "declaration"
                    ? "Open in the design editor"
                    : "Show more"}
            </button>
          </div>
        )}
        {network && internal}
        {network && list}
        {(nextOffset !== null || offset > 0) && (
          <div className="design-pages">
            {offset > 0 && (
              <button className="text-link" onClick={() => move(0)}>
                Back to the first page
              </button>
            )}
            {nextOffset !== null && (
              <button className="text-link" onClick={() => move(nextOffset)}>
                {group ? "Next records" : "Next groups"}
              </button>
            )}
          </div>
        )}
        {!network && chosen && (
          <div className="design-neighbours" key={chosen.id}>
            {internal}
            <Connections
              title="Outgoing"
              nodes={nodes}
              links={outgoing}
              choose={choose}
            />
            <Connections
              title="Incoming"
              nodes={nodes}
              links={incoming}
              choose={choose}
            />
            {!chosen.internal && !incoming.size && !outgoing.size && (
              <p className="muted">
                No connections to other nodes on this map.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
