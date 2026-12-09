// SPDX-License-Identifier: MIT
// The design as a graph: the plan's groups (each top-level record with its
// parts, and each plan folder's loose records) with their connections
// counted by kind, then one group's records a page at a time. Drawn by the
// code graph's canvas; the same nodes are listed beside it.
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import {
  CodeGraphCanvas,
  type DrawnEdge,
  type DrawnNode,
} from "./CodeGraphCanvas";

interface DesignNode {
  id: string;
  label: string;
  detail: string;
  type: "group" | "record" | "more";
  records: number;
  codeLinks: number;
}
interface DesignLevel {
  group: string | null;
  nodes: DesignNode[];
  edges: { from: string; to: string; kinds: Record<string, number> }[];
  total: number;
  offset: number;
  nextOffset: number | null;
}
type Answer =
  | { planned: false }
  | { planned: true; current: false }
  | { planned: true; current: true; level: DesignLevel };
interface Level {
  group: string;
  label: string;
  offset: number;
}
const top: Level = { group: "", label: "All groups", offset: 0 };

export function DesignGraphView({
  planningChanges,
  onOpenRecord,
  onOpenCode,
}: {
  /** Counts planning store changes: a change reads the level again. */
  planningChanges: number;
  /** Opens a record (its plan ID, `R1`) in Architecture. */
  onOpenRecord: (item: string) => void;
  /** Opens the code graph (for a record's code links). */
  onOpenCode: () => void;
}) {
  const [level, setLevel] = useState<Level>(top);
  const [answer, setAnswer] = useState<{ key: string; value: Answer } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const key = `${level.group}\u0000${level.offset}\u0000${planningChanges}`;
  useEffect(() => {
    const cancel = new AbortController();
    const query = new URLSearchParams({
      group: level.group,
      offset: String(level.offset),
    });
    api(`architecture/design-graph?${query}`, undefined, cancel.signal)
      .then((value) => {
        setAnswer({ key, value: value as Answer });
        setError("");
      })
      .catch((e: unknown) => {
        if (!cancel.signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => cancel.abort();
  }, [key, level]);
  const shown = answer?.key === key ? answer.value : null;
  const data = shown && shown.planned && shown.current ? shown.level : null;
  const drawn = useMemo(() => {
    if (!data) return null;
    const nodes: DrawnNode[] = data.nodes.map((n) => ({
      id: n.id,
      label: n.label,
      detail: n.detail + (n.codeLinks ? ` · ${n.codeLinks} code links` : ""),
      type:
        n.type === "group"
          ? "dir"
          : n.type === "record"
            ? "planned"
            : "elsewhere",
      unresolved: 0,
      library: 0,
    }));
    const edges: DrawnEdge[] = data.edges.map((e) => ({
      ...e,
      allOf: false,
      planned: true,
    }));
    return { nodes, edges };
  }, [data]);
  const byId = useMemo(
    () => new Map((data?.nodes ?? []).map((n) => [n.id, n])),
    [data],
  );
  const open = (id: string) => {
    const node = byId.get(id);
    if (!node || !data) return;
    setSelected(null);
    if (node.type === "group")
      setLevel({ group: node.id, label: node.label, offset: 0 });
    else if (node.type === "record") onOpenRecord(node.id.slice(5));
    else if (data.nextOffset !== null)
      setLevel({ ...level, offset: data.nextOffset });
    else if (level.offset > 0) setLevel({ ...level, offset: 0 });
  };
  const chosen = selected ? byId.get(selected) : undefined;
  return (
    <section className="code-graph-view" aria-label="Design graph">
      <header className="code-graph-header">
        <div>
          <span className="eyebrow">THE DESIGN AS A GRAPH</span>
          <nav aria-label="Graph level" className="code-graph-crumbs">
            {level.group ? (
              <>
                <button className="text-link" onClick={() => setLevel(top)}>
                  {top.label}
                </button>
                {" / "}
                <strong aria-current="location">{level.label}</strong>
              </>
            ) : (
              <strong aria-current="location">{top.label}</strong>
            )}
          </nav>
          {data && (
            <p className="muted">
              {level.group
                ? `Records ${data.offset + 1}–${data.offset + data.nodes.filter((n) => n.type === "record").length} of ${data.total}`
                : `${data.total} groups`}
            </p>
          )}
        </div>
      </header>
      {error && <p className="message error-message">{error}</p>}
      {shown && !shown.planned && (
        <p className="message notice-message">
          This project has no planning records yet. Plan records in
          Architecture, or with an agent, to see them here.
        </p>
      )}
      {shown && shown.planned && !shown.current && (
        <p className="message notice-message">
          The plan's stored rows are being brought up to date; they are read
          again after the next planning change.
        </p>
      )}
      <div className="code-graph-body">
        {drawn ? (
          <CodeGraphCanvas
            nodes={drawn.nodes}
            edges={drawn.edges}
            selected={selected}
            showOpen={false}
            planOnly={false}
            onSelect={setSelected}
            onOpen={open}
          />
        ) : (
          !error &&
          !(shown && (!shown.planned || !shown.current)) && (
            <p className="code-graph-canvas muted" aria-busy="true">
              Loading this level…
            </p>
          )
        )}
        <aside className="code-graph-panel" aria-label="Design graph nodes">
          {chosen && (
            <div className="code-graph-selected">
              <h3>{chosen.label}</h3>
              <p className="muted">{chosen.detail}</p>
              {chosen.codeLinks > 0 && (
                <p>
                  {chosen.codeLinks} code links{" "}
                  <button className="text-link" onClick={onOpenCode}>
                    Open the code graph
                  </button>
                </p>
              )}
              <button className="text-link" onClick={() => open(chosen.id)}>
                {chosen.type === "group"
                  ? "Show its records"
                  : chosen.type === "record"
                    ? "Open in Architecture"
                    : "Show more"}
              </button>
            </div>
          )}
          <ul className="code-graph-list">
            {(data?.nodes ?? []).map((n) => (
              <li key={n.id}>
                <button
                  aria-pressed={selected === n.id}
                  onClick={() => setSelected(n.id)}
                  onDoubleClick={() => open(n.id)}
                >
                  <strong>{n.label}</strong>{" "}
                  <span className="muted">
                    {n.type === "group"
                      ? `${n.records} records`
                      : n.type === "more"
                        ? ""
                        : n.detail}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {data && data.nextOffset !== null && (
            <button
              className="quiet-action"
              onClick={() => setLevel({ ...level, offset: data.nextOffset! })}
            >
              {level.group ? "Next records" : "Next groups"}
            </button>
          )}
          {data && data.offset > 0 && (
            <button
              className="quiet-action"
              onClick={() => setLevel({ ...level, offset: 0 })}
            >
              Back to the first page
            </button>
          )}
        </aside>
      </div>
    </section>
  );
}
