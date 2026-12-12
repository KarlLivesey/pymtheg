// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";
import type { DesignFocus, Neighbour } from "../../src/studio/design-focus";
import { usePanelRead } from "./usePanelRead";
import { isFunctionKind } from "../../src/architecture/function-design";
import { DesignCall } from "./DesignCall";
import { canAddFunction, type RecordAction } from "./useGraphEditor";
import { FunctionDesignSummary } from "./FunctionDesign";
import type { Stop } from "./design-position";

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
  offset,
  busy,
  follow,
  move,
}: {
  side: "incoming" | "outgoing";
  page: DesignFocus["incoming"];
  offset: number;
  busy: boolean;
  follow: Follow;
  move: (offset: number) => void;
}) {
  const incoming = side === "incoming";
  const title = incoming ? "Incoming" : "Outgoing";
  const section = useRef<HTMLElement>(null);
  const paged = page.previous !== null || page.next !== null;
  function turn(to: number | null) {
    if (busy || to === null) return;
    // The pager stays pinned while reading a long list. Reveal the
    // beginning only when it has scrolled away.
    section.current
      ?.querySelector(".design-link")
      ?.scrollIntoView({ block: "nearest" });
    move(to);
  }
  const groups = new Map<string, Neighbour[]>();
  for (const node of page.items) {
    const label = connectionLabel(node.relation, incoming);
    const list = groups.get(label) ?? [];
    list.push(node);
    groups.set(label, list);
  }
  return (
    <section
      ref={section}
      className={"design-links " + side}
      aria-label={title}
    >
      <div className="design-direction">
        <span>
          {title} <span aria-hidden="true">→</span>
        </span>
        {paged && (
          <>
            <span role="status">
              {busy
                ? "Loading…"
                : page.items.length
                  ? `${offset + 1}–${offset + page.items.length}`
                  : "No links"}
            </span>
            <div className="design-pager">
              <button
                className="text-link"
                aria-disabled={busy || page.previous === null}
                onClick={() => turn(page.previous)}
              >
                Previous
              </button>
              <button
                className="text-link"
                aria-disabled={busy || page.next === null}
                onClick={() => turn(page.next)}
              >
                Next
              </button>
            </div>
          </>
        )}
      </div>
      {!page.items.length && (
        <p className="muted">No {side} plan links on this page.</p>
      )}
      {[...groups].map(([name, items]) => (
        <div key={name} inert={busy}>
          <h3>{name}</h3>
          {items.map((node, i) => (
            <LinkCard key={i} node={node} follow={follow} />
          ))}
        </div>
      ))}
    </section>
  );
}

export function useDesignFocus(
  stop: Stop | undefined,
  group: string,
  refresh: number,
) {
  const query = new URLSearchParams();
  if (stop) {
    query.set("id", stop.id);
    query.set("incoming", String(stop.incoming));
    query.set("outgoing", String(stop.outgoing));
    if (group.startsWith("plan:")) query.set("group", group);
  }
  return usePanelRead<DesignFocus>(
    stop ? "architecture/design-focus?" + query.toString() : "",
    refresh,
    group,
    stop?.id,
  );
}

export function DesignFocusView({
  stop,
  read,
  follow,
  move,
  open,
}: {
  stop: Stop;
  read: ReturnType<typeof useDesignFocus>;
  follow: Follow;
  move: (next: Stop) => void;
  open: (action: RecordAction) => void;
}) {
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
        <button className="text-link" onClick={() => open({ id: stop.id })}>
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
          <button className="text-link" onClick={() => open({ id: record.id })}>
            Open in Architecture
          </button>
        </div>
        <h2 ref={heading} tabIndex={-1}>
          {record.title}
        </h2>
        {canAddFunction(record.kind) && (
          <button
            className="button primary"
            disabled={!read.data}
            onClick={() => open({ id: record.id, action: "add-function" })}
          >
            Add function
          </button>
        )}
        {isFunctionKind(record.kind) && (
          <div className="design-actions">
            <button
              className="button primary"
              disabled={!read.data}
              onClick={() => open({ id: record.id, action: "edit" })}
            >
              Edit {record.kind}
            </button>
            <DesignCall
              record={record}
              ready={!!read.data}
              refresh={read.retry}
            />
          </div>
        )}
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
          {isFunctionKind(record.kind) || record.functionDesign?.why?.trim()
            ? "What it does"
            : "What and why"}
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
          offset={stop[side]}
          busy={!read.previous}
          follow={follow}
          move={(offset) => move({ ...stop, [side]: offset })}
        />
      ))}
    </div>
  );
}
