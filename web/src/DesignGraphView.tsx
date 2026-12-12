// SPDX-License-Identifier: MIT
// The design as a graph: the plan's groups (each top-level record with its
// parts, and each plan folder's loose records) with their connections
// counted by kind, then one group's records a page at a time; beside them
// the design files' declarations (machines, interfaces, flows, …) with the
// dependencies the latest check found. Drawn by the code graph's canvas;
// the same nodes are listed beside it.
import { useEffect, useMemo, useState } from "react";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type { SymbolView } from "../../src/studio/protocol";
import { api } from "./api";
import { DesignFocusView, type Stop } from "./DesignFocus";
import { RecordPicker } from "./RecordPicker";
import "./design-graph.css";
import {
  CodeGraphCanvas,
  type DrawnEdge,
  type DrawnNode,
} from "./CodeGraphCanvas";

interface DesignNode {
  id: string;
  label: string;
  detail: string;
  type: "group" | "record" | "more" | "declaration";
  records: number;
  conflict?: boolean;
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
/** The group of the design files' declarations, made here from the run. */
const DESIGN = "design:files";
const PAGE = 60;
/** The server's nodes standing for what a level does not draw itself. */
const MORE = "@more",
  OTHERS = "@others";

/** The design files' declarations other than plain types, a page from
 * `offset`, with their dependencies counted by kind: one whose other end is
 * on another page is drawn to the node standing for those pages. */
function designFilesLevel(
  declared: readonly SymbolView[],
  dependencies: Report["dependencies"],
  offset: number,
): DesignLevel {
  const page = declared.slice(offset, offset + PAGE);
  const ids = new Set(page.map((s) => s.id));
  const edges = new Map<string, DesignLevel["edges"][number]>();
  const declaredIds = new Set(declared.map((s) => s.id));
  const place = (id: string) =>
    ids.has(id) ? id : declaredIds.has(id) ? MORE : null;
  for (const d of dependencies) {
    const from = place(d.from),
      to = place(d.to);
    if (!from || !to || from === to || (from === MORE && to === MORE)) continue;
    const key = `${from}\u0000${to}`;
    const edge = edges.get(key) ?? { from, to, kinds: {} };
    edge.kinds[d.kind] = (edge.kinds[d.kind] ?? 0) + 1;
    edges.set(key, edge);
  }
  const next = offset + PAGE < declared.length ? offset + PAGE : null;
  const nodes: DesignNode[] = page.map((s) => ({
    id: s.id,
    label: s.name,
    detail: s.kind,
    type: "declaration",
    records: 1,
    codeLinks: 0,
  }));
  if (declared.length > page.length)
    nodes.push({
      id: MORE,
      label:
        next !== null
          ? `${declared.length - next} more declarations`
          : "Earlier declarations",
      detail: "Declarations on other pages",
      type: "more",
      records: declared.length - page.length,
      codeLinks: 0,
    });
  return {
    group: DESIGN,
    nodes,
    edges: [...edges.values()],
    total: declared.length,
    offset,
    nextOffset: next,
  };
}

export function DesignGraphView({
  planningChanges,
  symbols,
  dependencies,
  onOpenRecord,
  onOpenCode,
  onOpenDeclaration,
}: {
  /** Counts planning store changes: a change reads the level again. */
  planningChanges: number;
  /** The design files' declarations and dependencies, from the latest run. */
  symbols: readonly SymbolView[];
  dependencies: Report["dependencies"];
  /** Opens a design file declaration in the design editor. */
  onOpenDeclaration: (span: Span) => void;
  /** Opens a record (its entity ID, `plan:R1`, or `plan:R1@…` for one of
   * several definitions) in Architecture. */
  onOpenRecord: (entity: string) => void;
  /** Opens the code graph (for a record's code links). */
  onOpenCode: () => void;
}) {
  const [trail, setTrail] = useState<Stop[]>([]);
  const focus = trail.at(-1);
  const follow = (id: string) =>
    setTrail((history) => [
      ...history.slice(-49),
      { id, incoming: 0, outgoing: 0 },
    ]);
  const [level, setLevel] = useState<Level>(top);
  const [answer, setAnswer] = useState<{ key: string; value: Answer } | null>(
    null,
  );
  const [error, setError] = useState("");
  // The node a user chose, with the level and page it was chosen on.
  const [selected, setSelected] = useState<{
    at: string;
    id: string;
  } | null>(null);
  const key = `${level.group}\u0000${level.offset}\u0000${planningChanges}`;
  const declared = useMemo(
    () => symbols.filter((s) => s.kind !== "type"),
    [symbols],
  );
  useEffect(() => {
    if (level.group === DESIGN) return;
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
  const data = useMemo((): DesignLevel | null => {
    if (level.group === DESIGN)
      return designFilesLevel(declared, dependencies, level.offset);
    const planLevel =
      shown && shown.planned && shown.current ? shown.level : null;
    // At the top, the design files are one group beside the plan's.
    if (level.group || !declared.length) return planLevel;
    if (!planLevel && !(shown && !shown.planned)) return null;
    const files: DesignNode = {
      id: DESIGN,
      label: "Design files",
      detail: `${declared.length} declarations`,
      type: "group",
      records: declared.length,
      codeLinks: 0,
    };
    return planLevel
      ? {
          ...planLevel,
          nodes: [files, ...planLevel.nodes],
          total: planLevel.total + 1,
        }
      : {
          group: null,
          nodes: [files],
          edges: [],
          total: 1,
          offset: 0,
          nextOffset: null,
        };
  }, [level, declared, dependencies, shown]);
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
            : n.type === "declaration"
              ? "symbol"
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
    else if (node.type === "record") {
      if (node.conflict) onOpenRecord(node.id);
      else follow(node.id);
    } else if (node.type === "declaration") {
      const symbol = declared.find((s) => s.id === id);
      if (symbol) onOpenDeclaration(symbol.span);
    } else if (node.id === OTHERS)
      // At the top level the other groups are the next page's (or, on the
      // last, the first's); from a group, they are the top level's.
      setLevel(level.group ? top : { ...top, offset: data.nextOffset ?? 0 });
    else if (data.nextOffset !== null)
      setLevel({ ...level, offset: data.nextOffset });
    else if (level.offset > 0) setLevel({ ...level, offset: 0 });
  };
  // The node the panel shows: the one chosen on this level and page, else
  // the page's first, so the panel always offers its node's next step.
  const page = `${level.group}\u0000${level.offset}`;
  const choice =
    selected?.at === page && byId.has(selected.id) ? selected.id : null;
  const choose = (id: string | null) => {
    setSelected(id === null ? null : { at: page, id });
    const node = id ? byId.get(id) : undefined;
    if (node?.type === "record" && !node.conflict) follow(node.id);
  };
  const shownId = choice ?? data?.nodes[0]?.id ?? null;
  const chosen = shownId === null ? undefined : byId.get(shownId);
  return (
    <section className="code-graph-view design-graph" aria-label="Design graph">
      <header className="code-graph-header">
        <div>
          <h1 className="view-title">Design graph</h1>
          {focus ? (
            <nav aria-label="Graph history" className="design-history">
              <button
                className="text-link"
                onClick={() => setTrail((t) => t.slice(0, -1))}
              >
                ← Back
              </button>
              <button className="text-link" onClick={() => setTrail([])}>
                Return to {level.label}
              </button>
            </nav>
          ) : (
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
          )}
          {!focus && data && (
            <p className="muted">
              {level.group
                ? `${level.group === DESIGN ? "Declarations" : "Records"} ${data.offset + 1}–${data.offset + data.nodes.filter((n) => n.type === "record" || n.type === "declaration").length} of ${data.total}`
                : `${data.total} groups`}
            </p>
          )}
        </div>
        <DesignSearch follow={follow} />
      </header>
      {focus && (
        <DesignFocusView
          key={JSON.stringify(focus)}
          stop={focus}
          refresh={planningChanges}
          follow={follow}
          move={(next) => setTrail((t) => [...t.slice(0, -1), next])}
          open={onOpenRecord}
        />
      )}
      <div className="design-map" hidden={!!focus}>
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
              selected={choice}
              shown={shownId}
              showOpen={false}
              planOnly={false}
              onSelect={choose}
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
          <div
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
                <button
                  className="button primary"
                  onClick={() => open(chosen.id)}
                >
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
            <ul className="code-graph-list">
              {(data?.nodes ?? []).map((n) => (
                <li key={n.id}>
                  <button
                    aria-pressed={shownId === n.id}
                    onClick={() => choose(n.id)}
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
          </div>
        </div>
      </div>
    </section>
  );
}

function DesignSearch({ follow }: { follow: (id: string) => void }) {
  const [query, setQuery] = useState("");
  return (
    <div
      className="design-search"
      onKeyDown={(e) => {
        if (e.key === "Escape") setQuery("");
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setQuery("");
      }}
    >
      <RecordPicker
        requireQuery
        label="Search the design graph"
        scope="planning"
        placeholder="Find a function, module or type…"
        value={query}
        onChange={setQuery}
        onPick={(record) => {
          setQuery("");
          follow(record.id);
        }}
      />
    </div>
  );
}
