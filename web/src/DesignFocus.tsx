// SPDX-License-Identifier: MIT
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { DesignFocus, Neighbour } from "../../src/studio/design-focus";
import type { DesignRecordPage } from "../../src/studio/design-graph";
import { usePanelRead } from "./usePanelRead";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { isFunctionKind } from "../../src/architecture/function-design";
import { DesignCall, type CallChange } from "./DesignCall";
import {
  canAddFunction,
  graphEditable,
  type RecordAction,
} from "./useGraphEditor";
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
      <strong>{node.unresolved ? node.id : node.title}</strong>
      <span>
        {node.kind}
        {!node.unresolved && ` · ${node.id.slice(5)}`}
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
  removeCall,
  follow,
  move,
}: {
  side: "incoming" | "outgoing";
  page: DesignFocus["incoming"];
  offset: number;
  busy: boolean;
  removeCall: { ready: boolean; open: (node: Neighbour) => void } | undefined;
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
      {!busy && !page.items.length && (
        <p className="muted">No {side} plan links on this page.</p>
      )}
      {[...groups].map(([name, items]) => (
        <div key={name} inert={busy}>
          <h3>{name}</h3>
          {items.map((node, i) => (
            <Fragment key={`${i}:${node.id}`}>
              <LinkCard node={node} follow={follow} />
              {removeCall && node.relation === "calls" && (
                <button
                  className="text-link design-remove-call"
                  aria-label={
                    node.unresolved
                      ? `Remove call to ${node.id}`
                      : `Remove call to ${node.title} (${node.id.slice(5)})`
                  }
                  aria-haspopup="dialog"
                  aria-disabled={!removeCall.ready}
                  onClick={() => {
                    if (removeCall.ready) removeCall.open(node);
                  }}
                >
                  Remove call
                </button>
              )}
            </Fragment>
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

type ShowGroup = (page: DesignRecordPage) => void;

/** Keep the card open until its page arrives. Tie the request to this
 * card's answer so that a refresh cancels the jump. */
function ShowInGroup({
  record,
  show,
}: {
  record: DesignFocus | undefined;
  show: ShowGroup;
}) {
  const [requested, setRequested] = useState<DesignFocus>();
  const active = record && requested === record;
  const { data, error, retry } = usePanelRead<DesignRecordPage>(
    active
      ? "architecture/design-graph?" +
          new URLSearchParams({ record: record.id }).toString()
      : "",
    record ?? "",
  );
  const arrive = useEffectEvent(show);
  useEffect(() => {
    if (data) arrive(data);
  }, [data]);
  const loading = active && !error;
  return (
    <>
      <button
        className="text-link"
        aria-disabled={!record}
        onClick={() => {
          if (!record) return;
          if (error) retry();
          else setRequested(loading ? undefined : record);
        }}
      >
        {loading ? "Cancel" : error ? "Retry group" : "Show in group"}
      </button>
      {loading && <span role="status">Opening group…</span>}
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function DesignFocusView({
  graph,
  stop,
  read,
  follow,
  move,
  open,
  showGroup,
}: {
  graph: RefObject<HTMLElement | null>;
  stop: Stop;
  read: ReturnType<typeof useDesignFocus>;
  follow: Follow;
  move: (next: Stop) => void;
  open: (action: RecordAction) => void;
  showGroup: ShowGroup;
}) {
  const record = read.last;
  const [change, setChange] = useState<CallChange>();
  const [notice, setNotice] = useState("");
  // Focus the graph on entry. When the reply arrives, leave focus alone
  // if the user has moved elsewhere, for example to start another search.
  const leaving = useFocusOnRemoval(graph);
  const opening = useRef(true);
  const heading = useRef<HTMLHeadingElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (opening.current || document.activeElement === graph.current)
      (retry.current ?? heading.current ?? graph.current)?.focus({
        preventScroll: true,
      });
    opening.current = false;
  }, [graph, read.error, record?.id]);
  if (read.error)
    return (
      <div key="error" ref={leaving} role="alert">
        {read.error}{" "}
        <button ref={retry} className="text-link" onClick={read.retry}>
          Retry
        </button>{" "}
        <button className="text-link" onClick={() => open({ id: stop.id })}>
          Open in Architecture
        </button>
      </div>
    );
  if (!record) return <p role="status">Reading the design…</p>;
  const { id, kind } = record;
  const showAddFunction = canAddFunction(kind);
  return (
    <div ref={leaving} className="design-focus" aria-busy={!read.data}>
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
          <ShowInGroup record={read.data} show={showGroup} />
          <button className="text-link" onClick={() => open({ id: record.id })}>
            Open in Architecture
          </button>
        </div>
        <h2 ref={heading} tabIndex={-1}>
          {record.title}
        </h2>
        {graphEditable(kind) && (
          <div className="design-actions">
            {showAddFunction && (
              <button
                className="button primary"
                aria-disabled={!read.data}
                onClick={() => {
                  if (read.data) open({ id, action: "add-function" });
                }}
              >
                Add function
              </button>
            )}
            {/* Edit and Change parent pass only identity and kind. The editor
                checks both at its own revision, so a card refresh need not
                interrupt a keyboard activation. Calls use the card's data. */}
            <button
              className={
                showAddFunction ? "button secondary" : "button primary"
              }
              onClick={() => open({ id, kind, action: "edit" })}
            >
              Edit {kind}
            </button>
            {isFunctionKind(kind) && (
              <>
                <button
                  className="button secondary"
                  aria-haspopup="dialog"
                  aria-disabled={!read.data}
                  onClick={() => {
                    if (!read.data) return;
                    setNotice("");
                    setChange({ caller: record });
                  }}
                >
                  Add call
                </button>
                <button
                  className="button secondary"
                  onClick={() =>
                    open({ id, kind, action: "edit", focus: "parent" })
                  }
                >
                  {record.parent ? "Change parent" : "Set parent"}
                </button>
              </>
            )}
            {notice && <span role="status">{notice}</span>}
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
          removeCall={
            side === "outgoing" && isFunctionKind(record.kind)
              ? {
                  ready: !!read.data,
                  open: (remove) => {
                    setNotice("");
                    setChange({ caller: record, remove });
                  },
                }
              : undefined
          }
          follow={follow}
          move={(offset) => move({ ...stop, [side]: offset })}
        />
      ))}
      {change && (
        <DesignCall
          change={change}
          close={() => setChange(undefined)}
          refresh={read.retry}
          saved={(message) => {
            setNotice(message);
            if (change.remove) {
              heading.current?.focus();
              const page = record.outgoing;
              if (
                page.items.length === 1 &&
                page.next === null &&
                page.previous !== null
              )
                move({ ...stop, outgoing: page.previous });
            }
            read.retry();
          }}
        />
      )}
    </div>
  );
}
