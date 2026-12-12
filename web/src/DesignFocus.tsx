// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";
import type { DesignFocus, Neighbour } from "../../src/studio/design-focus";
import { usePanelRead } from "./usePanelRead";
import { FunctionDesignSummary } from "./FunctionDesign";

export interface Stop {
  id: string;
  incoming: number;
  outgoing: number;
}
type Follow = (id: string) => void;

function LinkCard({ node, follow }: { node: Neighbour; follow: Follow }) {
  return (
    <button
      type="button"
      className="design-link"
      disabled={node.unresolved}
      onClick={() => follow(node.id)}
    >
      <strong>{node.title}</strong>
      <span>
        {node.kind} · {node.id.slice(5)}
      </span>
    </button>
  );
}

export function connectionLabel(relation: string, incoming: boolean) {
  if (relation === "calls") return incoming ? "Called by" : "Calls";
  if (relation === "uses-type") return incoming ? "Used by" : "Types used";
  if (relation === "depends-on") return incoming ? "Needed by" : "Depends on";
  if (relation === "part of") return incoming ? "Contains" : "Part of";
  if (relation === "contains") return "Contains";
  return (incoming ? "Incoming · " : "") + relation.replaceAll("-", " ");
}

function Connections({
  side,
  page,
  follow,
  move,
}: {
  side: "incoming" | "outgoing";
  page: DesignFocus["incoming"];
  follow: Follow;
  move: (offset: number) => void;
}) {
  const incoming = side === "incoming";
  const title = incoming ? "Incoming" : "Outgoing";
  const groups = new Map<string, Neighbour[]>();
  for (const node of page.items) {
    const label = connectionLabel(node.relation, incoming);
    const list = groups.get(label) ?? [];
    list.push(node);
    groups.set(label, list);
  }
  return (
    <section className={"design-links " + side} aria-label={title}>
      <div className="design-direction">
        {title} <span aria-hidden="true">→</span>
      </div>
      {!page.items.length && (
        <p className="muted">No {side} plan links on this page.</p>
      )}
      {[...groups].map(([name, items]) => (
        <div key={name}>
          <h3>{name}</h3>
          {items.map((node, i) => (
            <LinkCard key={i} node={node} follow={follow} />
          ))}
        </div>
      ))}
      <div className="navigation-actions">
        {page.previous !== null && (
          <button className="text-link" onClick={() => move(page.previous!)}>
            Previous
          </button>
        )}
        {page.next !== null && (
          <button className="text-link" onClick={() => move(page.next!)}>
            Next
          </button>
        )}
      </div>
    </section>
  );
}

export function DesignFocusView({
  stop,
  refresh,
  follow,
  move,
  open,
}: {
  stop: Stop;
  refresh: number;
  follow: Follow;
  move: (next: Stop) => void;
  open: Follow;
}) {
  const query = new URLSearchParams({
    id: stop.id,
    incoming: String(stop.incoming),
    outgoing: String(stop.outgoing),
  });
  const read = usePanelRead<DesignFocus>(
    "architecture/design-focus?" + query.toString(),
    refresh,
  );
  const record = read.last;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [record?.id]);
  if (read.error)
    return (
      <div role="alert">
        {read.error}{" "}
        <button className="text-link" onClick={read.retry}>
          Retry
        </button>{" "}
        <button className="text-link" onClick={() => open(stop.id)}>
          Open in Architecture
        </button>
      </div>
    );
  if (!record) return <p role="status">Reading the design…</p>;
  return (
    <div className="design-focus" aria-busy={!read.data}>
      <article>
        <div className="design-context">
          {record.parent && (
            <button
              className="text-link"
              disabled={record.parent.unresolved}
              onClick={() => follow(record.parent!.id)}
            >
              {record.parent.title}
            </button>
          )}
          <span>
            {record.kind} · {record.id.slice(5)}
          </span>
          <button className="text-link" onClick={() => open(record.id)}>
            Open in Architecture
          </button>
        </div>
        <h2 ref={heading} tabIndex={-1}>
          {record.title}
        </h2>
        {record.signature && <code>{record.signature}</code>}
        {(record.path || record.symbol) && (
          <dl className="design-location">
            {record.path && (
              <>
                <dt>Planned path</dt>
                <dd>
                  <code>{record.path}</code>
                </dd>
              </>
            )}
            {record.symbol && (
              <>
                <dt>Symbol</dt>
                <dd>
                  <code>{record.symbol}</code>
                </dd>
              </>
            )}
          </dl>
        )}
        <h3>
          {record.functionDesign?.why?.trim() ? "What it does" : "What and why"}
        </h3>
        <div className="design-note">
          {record.detail || "No description recorded yet."}
        </div>
        <FunctionDesignSummary design={record.functionDesign} />
        {record.acceptance?.trim() && (
          <>
            <h3>Done when</h3>
            <div className="design-note">{record.acceptance}</div>
          </>
        )}
      </article>
      {(["incoming", "outgoing"] as const).map((side) => (
        <Connections
          key={side}
          side={side}
          page={record[side]}
          follow={follow}
          move={(offset) => move({ ...stop, [side]: offset })}
        />
      ))}
    </div>
  );
}
