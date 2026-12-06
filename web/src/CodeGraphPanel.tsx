// SPDX-License-Identifier: MIT
// The side panel of the code graph: what the selected node is, its note,
// how connected it is (links in and out by kind) and, for a declaration,
// its source. With nothing selected it ranks this level's nodes and ties.
import { useEffect, useState } from "react";
import type {
  FanCount,
  NodeDetail,
  SymbolSource,
} from "../../src/studio/code-graph-detail";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { STATE_LABEL, type PlanStatus } from "./code-graph-plan";
import { PlanDrift, PlannedNotes, PlanProgress } from "./CodeGraphPlan";
import { PlanHereForm } from "./CodeGraphPlanForms";
import { short, type DrawnEdge, type DrawnNode } from "./CodeGraphCanvas";

export type PanelNode =
  | { type: "symbol"; id: string }
  | { type: "file"; path: string }
  /** A folder's group has its path. */
  | { type: "group"; node: DrawnNode; fan: FanCount[]; path?: string }
  | { type: "plan"; item: string };

export interface FocusTarget {
  id: string;
  name: string;
  file: string;
}

const sum = (edge: DrawnEdge) =>
  Object.values(edge.kinds).reduce((t, n) => t + n, 0);

export function CodeGraphPanel({
  selected,
  nodes,
  edges,
  onOpen,
  onSelect,
  onFocus,
  pathStart,
  onPathStart,
  onPath,
  plan,
  planItems,
  planning,
}: {
  selected: PanelNode | null;
  nodes: DrawnNode[];
  edges: DrawnEdge[];
  onOpen: ((id: string) => void) | null;
  onSelect: (id: string) => void;
  onFocus: (node: FocusTarget, direction: "out" | "in") => void;
  pathStart: FocusTarget | null;
  onPathStart: (node: FocusTarget) => void;
  onPath: (to: string) => void;
  /** The plan version over the graph, when the overlay is on. */
  plan: PlanStatus | null;
  /** The planned items whose code is in the selected node. */
  planItems: PlanVersionItem[];
  /** Planning here: the group a new item joins, the version's items, and a refresh. */
  planning: {
    group: string;
    parent?: { item: string; title: string } | undefined;
    revision: string;
    items: PlanVersionItem[];
    onChanged: (select?: string) => void;
    /** Opens a planning record (`R1`) in the architecture view, where offered. */
    onOpenRecord?: ((item: string) => void) | undefined;
  };
}) {
  const key =
    selected?.type === "symbol"
      ? "id=" + encodeURIComponent(selected.id)
      : selected?.type === "file"
        ? "path=" + encodeURIComponent(selected.path)
        : "";
  // Answers belong to the node they were read for.
  const [read, setRead] = useState<{
    key: string;
    detail?: NodeDetail;
    source?: SymbolSource;
    error?: string;
  }>({ key: "" });
  const current = read.key === key ? read : { key };
  const detail = current.detail ?? null,
    source = current.source ?? null,
    error = current.error ?? "";
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    void (async () => {
      try {
        const detail = (await api(
          "code-graph/detail?" + key,
          undefined,
          abort.signal,
        )) as NodeDetail;
        setRead({ key, detail });
        if (key.startsWith("id="))
          setRead({
            key,
            detail,
            source: (await api(
              "code-graph/source?" + key,
              undefined,
              abort.signal,
            )) as SymbolSource,
          });
      } catch (e) {
        if (!abort.signal.aborted) setRead({ key, error: String(e) });
      }
    })();
    return () => abort.abort();
  }, [key]);
  // Records linked to this code in any version: a version that finished
  // keeps its planned items and notes beside the code it built.
  const codePath =
    selected?.type === "file"
      ? selected.path
      : selected?.type === "symbol"
        ? detail?.file
        : selected?.type === "group"
          ? selected.path
          : undefined;
  const linkedKey = codePath
    ? planning.revision +
      " path=" +
      encodeURIComponent(codePath) +
      (selected?.type === "symbol"
        ? "&id=" + encodeURIComponent(selected.id)
        : "")
    : "";
  const [linked, setLinked] = useState<{
    key: string;
    items: string[];
    total: number;
  }>({ key: "", items: [], total: 0 });
  useEffect(() => {
    if (!linkedKey) return;
    const abort = new AbortController();
    api(
      "code-graph/planned-for?" + linkedKey.slice(linkedKey.indexOf(" ") + 1),
      undefined,
      abort.signal,
    )
      .then((answer) =>
        setLinked({
          key: linkedKey,
          ...(answer as { items: string[]; total: number }),
        }),
      )
      .catch(() => {
        // The version's own items still show; the panel's reads report errors.
        if (!abort.signal.aborted)
          setLinked({ key: linkedKey, items: [], total: 0 });
      });
    return () => abort.abort();
  }, [linkedKey]);
  // Until the lookup answers, "nothing links here" would be a guess.
  const linkedPending =
    (selected?.type === "symbol" ||
      selected?.type === "file" ||
      (selected?.type === "group" && selected.path !== undefined)) &&
    !error &&
    (codePath === undefined || (!!codePath && linked.key !== linkedKey));
  const linkedNow = linked.key === linkedKey ? linked : { items: [], total: 0 };
  const plannedHere = [
    ...new Set([...planItems.map((i) => i.item), ...linkedNow.items]),
  ];
  // The lookup sends a first page: its total counts the rest.
  const plannedTotal = Math.max(
    plannedHere.length,
    plannedHere.length - linkedNow.items.length + linkedNow.total,
  );
  if (!selected) {
    const degree = new Map<string, number>();
    // Code links only: planned connections are not links in the code.
    const code = edges.filter((e) => !e.planned);
    for (const e of code)
      if (e.from !== e.to)
        for (const id of [e.from, e.to])
          degree.set(id, (degree.get(id) ?? 0) + sum(e));
    const ranked = nodes
      .filter((n) => n.type !== "elsewhere")
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
    const label = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
    const ties = code
      .filter((e) => e.from !== e.to)
      .sort((a, b) => sum(b) - sum(a))
      .slice(0, 6);
    const isolated = ranked.filter((n) => !degree.get(n.id));
    return (
      <aside className="code-graph-panel" aria-label="Level summary">
        {plan?.version && <PlanProgress plan={plan} onSelect={onSelect} />}
        {plan?.version && (
          <PlanDrift
            plan={plan}
            onSelect={onSelect}
            onChanged={() => planning.onChanged()}
          />
        )}
        <PlanHereForm
          group={planning.group}
          parent={planning.parent}
          items={planning.items}
          onPlanned={(item) => planning.onChanged("plan:" + item)}
        />
        <h3>Most connected</h3>
        <ol className="code-graph-ranking">
          {ranked
            .filter((n) => degree.get(n.id))
            .slice(0, 8)
            .map((n) => (
              <li key={n.id}>
                <button className="text-link" onClick={() => onSelect(n.id)}>
                  {n.label}
                </button>{" "}
                <span className="muted">{short(degree.get(n.id)!)} links</span>
              </li>
            ))}
        </ol>
        {ties.length > 0 && (
          <>
            <h3>Strongest ties</h3>
            <ul className="code-graph-ranking">
              {ties.map((e) => (
                <li key={e.from + "\u0000" + e.to}>
                  {label(e.from)} → {label(e.to)}{" "}
                  <span className="muted">{short(sum(e))}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {isolated.length > 0 && (
          <p className="muted">
            Not linked to anything else at this level: {isolated.length} (
            {isolated
              .slice(0, 5)
              .map((n) => n.label)
              .join(", ")}
            {isolated.length > 5 ? ", …" : ""})
          </p>
        )}
        <p className="muted">
          Select a node to see its note and links. Double-click or press Enter
          to open it.
        </p>
      </aside>
    );
  }
  if (selected.type === "plan") {
    const item = [
      ...(plan?.planned ?? []),
      ...Object.values(plan?.nodes ?? {}).flatMap((n) => n.list),
    ].find((i) => i.item === selected.item);
    return (
      <aside
        className="code-graph-panel"
        aria-label={`Planned ${selected.item}`}
      >
        <h3>{item?.title || selected.item}</h3>
        <p className="muted">
          {item ? STATE_LABEL[item.state] : "planned"}
          {item?.links.length ? "" : "; no code links to it yet."}
        </p>
        <PlannedNotes
          items={[selected.item]}
          onOpen={planning.onOpenRecord}
          revision={planning.revision}
          edit={{ items: planning.items, onSaved: () => planning.onChanged() }}
        />
      </aside>
    );
  }
  const fan = selected.type === "group" ? selected.fan : (detail?.fan ?? []);
  const title =
    selected.type === "group"
      ? selected.node.label
      : (detail?.name ?? (selected.type === "file" ? selected.path : ""));
  return (
    <aside className="code-graph-panel" aria-label={`About ${title}`}>
      <h3>{title}</h3>
      {detail && (
        <p className="muted">
          {detail.kind} · {detail.file}
          {detail.line ? `:${detail.line}` : ""}
          {detail.module ? ` · ${detail.module}` : ""}
          {detail.status && detail.status !== "clean"
            ? ` · parsed ${detail.status}`
            : ""}
        </p>
      )}
      {selected.type === "group" && (
        <p className="muted">{selected.node.detail}</p>
      )}
      {onOpen && (
        <button
          className="button secondary"
          onClick={() => onOpen(selectedId(selected))}
        >
          Open {selected.type === "symbol" ? "file" : "inside"}
        </button>
      )}
      {selected.type === "symbol" && detail?.exists && (
        <div className="code-graph-actions">
          {(["out", "in"] as const).map((direction) => (
            <button
              key={direction}
              className="button secondary"
              onClick={() =>
                onFocus(
                  { id: selected.id, name: detail.name, file: detail.file },
                  direction,
                )
              }
            >
              {direction === "out" ? "What this touches" : "What touches this"}
            </button>
          ))}
          {pathStart && pathStart.id !== selected.id ? (
            <button
              className="button secondary"
              onClick={() => onPath(selected.id)}
            >
              Call path from {pathStart.name} to here
            </button>
          ) : (
            <button
              className="text-link"
              onClick={() =>
                onPathStart({
                  id: selected.id,
                  name: detail.name,
                  file: detail.file,
                })
              }
            >
              {pathStart?.id === selected.id
                ? "Call path starts here: select another declaration"
                : "Start a call path here"}
            </button>
          )}
        </div>
      )}
      <div
        className={
          plan?.version || plannedHere.length ? "code-graph-notes" : undefined
        }
      >
        {(plan?.version || plannedHere.length > 0) && (
          <PlannedNotes
            items={plannedHere}
            onOpen={planning.onOpenRecord}
            total={plannedTotal}
            pending={linkedPending}
            version={
              plan?.version
                ? {
                    id: plan.version.id,
                    titles: Object.fromEntries(
                      plan.versions.map((v) => [v.id, v.title]),
                    ),
                  }
                : undefined
            }
            revision={planning.revision}
            edit={{
              items: planning.items,
              onSaved: () => planning.onChanged(),
            }}
          />
        )}
        {selected.type !== "group" && (
          <section aria-label="Note">
            <h4>In the code</h4>
            <p className={detail?.note ? "code-graph-note" : "muted"}>
              {detail
                ? (detail.note ?? "No documentation comment recorded.")
                : "Loading…"}
            </p>
          </section>
        )}
      </div>
      <FanTable fan={fan} />
      {error && <p className="message error-message">{error}</p>}
      {source && (
        <section aria-label="Source">
          <h4>
            Source · lines {source.line}–{source.endLine}
          </h4>
          <pre className="code-graph-source">
            {source.text.split("\n").map((line, i) => (
              <span key={i}>
                <i>{source.line + i}</i>
                {line + "\n"}
              </span>
            ))}
          </pre>
          {source.truncated && (
            <p className="muted">Showing the first 400 lines.</p>
          )}
        </section>
      )}
    </aside>
  );
}

const selectedId = (node: PanelNode) =>
  node.type === "group"
    ? node.node.id
    : node.type === "file"
      ? "file:" + node.path
      : node.type === "plan"
        ? "plan:" + node.item
        : node.id;

function FanTable({ fan }: { fan: FanCount[] }) {
  if (!fan.length)
    return (
      <p className="muted">Isolated: no links in or out (nesting aside).</p>
    );
  const kinds = [...new Set(fan.map((f) => f.kind))].sort();
  const count = (direction: string, kind: string, cls?: string) =>
    fan
      .filter(
        (f) =>
          f.direction === direction &&
          f.kind === kind &&
          (cls
            ? f.class === cls
            : f.class === "resolved" || f.class === "all-of"),
      )
      .reduce((t, f) => t + f.count, 0);
  return (
    <table className="code-graph-fan">
      <caption>Links by kind</caption>
      <thead>
        <tr>
          <th scope="col">Kind</th>
          <th scope="col">In</th>
          <th scope="col">Out</th>
          <th scope="col">Out, unresolved</th>
          <th scope="col">Out, library</th>
        </tr>
      </thead>
      <tbody>
        {kinds.map((kind) => (
          <tr key={kind}>
            <th scope="row">{kind}</th>
            <td>{short(count("in", kind))}</td>
            <td>{short(count("out", kind))}</td>
            <td>{short(count("out", kind, "unresolved"))}</td>
            <td>{short(count("out", kind, "library"))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
