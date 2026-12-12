// SPDX-License-Identifier: MIT
// The side panel of the code graph: what the selected node is, its note,
// how connected it is (links in and out by kind) and, for a declaration,
// its source. With nothing selected it ranks this level's nodes and ties.
import { useEffect, useState } from "react";
import type { FanCount, NodeDetail } from "../../src/studio/code-graph-detail";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { api } from "./api";
import { STATE_LABEL, type PlanStatus } from "./code-graph-plan";
import { PlanDrift, PlannedNotes, PlanProgress } from "./CodeGraphPlan";
import { CopyId } from "./CopyId";
import { DeclarationSource } from "./DeclarationSource";
import { CallPathActions } from "./CodeGraphPath";
import { PlanHereForm } from "./CodeGraphPlanForms";
import { short, type DrawnEdge, type DrawnNode } from "./CodeGraphCanvas";
import { addTie, keepStrongest, type WeightedTie } from "./code-graph-ties";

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

const SUMMARY_TIES = 6;

export function CodeGraphPanel({
  linksPending,
  codeChanges,
  selected,
  nodes,
  edges,
  onOpen,
  onSelect,
  onFocus,
  onShowInFile,
  pathStart,
  onPathStart,
  onPath,
  plan,
  planItems,
  planning,
}: {
  linksPending: boolean;
  codeChanges: number;
  selected: PanelNode | null;
  nodes: DrawnNode[];
  edges: DrawnEdge[];
  onOpen: (() => void) | null;
  onSelect: (id: string) => void;
  onFocus: (node: FocusTarget, direction: "out" | "in") => void;
  onShowInFile: ((path: string, id: string) => void) | null;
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
    codeChanges: number;
    detail?: NodeDetail;
    error?: string;
  }>({ key: "", codeChanges });
  const sameNode = read.key === key ? read : null;
  const current = sameNode?.codeChanges === codeChanges ? sameNode : null;
  const detail = current?.detail ?? null,
    source = detail?.source ?? null,
    error = current?.error ?? "";
  useEffect(() => {
    if (!key) return;
    const abort = new AbortController();
    const query = key.startsWith("id=") ? key + "&source=1" : key;
    api("code-graph/detail?" + query, undefined, abort.signal)
      .then((detail) => {
        if (!abort.signal.aborted)
          setRead({ key, codeChanges, detail: detail as NodeDetail });
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted)
          setRead({ key, codeChanges, error: String(e) });
      });
    return () => abort.abort();
  }, [key, codeChanges]);
  // Records linked to this code in any version: a version that finished
  // keeps its planned items and notes beside the code it built.
  // Keep their forms mounted while the same declaration refreshes.
  const codePath =
    selected?.type === "file"
      ? selected.path
      : selected?.type === "symbol"
        ? sameNode?.detail?.file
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
      .then((answer) => {
        if (!abort.signal.aborted)
          setLinked({
            key: linkedKey,
            ...(answer as { items: string[]; total: number }),
          });
      })
      .catch(() => {
        // The version's own items still show; the panel's reads report errors.
        if (!abort.signal.aborted)
          setLinked({ key: linkedKey, items: [], total: 0 });
      });
    return () => abort.abort();
  }, [linkedKey, codeChanges]);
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
    const ties: WeightedTie[] = [];
    for (const edge of edges) {
      if (edge.planned || edge.from === edge.to) continue;
      const weight = addTie(ties, edge, SUMMARY_TIES);
      for (const id of [edge.from, edge.to])
        degree.set(id, (degree.get(id) ?? 0) + weight);
    }
    keepStrongest(ties, SUMMARY_TIES);
    const ranked = nodes
      .filter((n) => n.type !== "elsewhere")
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
    const label = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
    const isolated = linksPending
      ? []
      : ranked.filter((n) => !degree.get(n.id));
    return (
      <section className="code-graph-panel" aria-label="Level summary">
        {plan?.version && <PlanProgress plan={plan} onSelect={onSelect} />}
        {plan?.version && <PlanDrift plan={plan} onSelect={onSelect} />}
        <PlanHereForm
          group={planning.group}
          parent={planning.parent}
          items={planning.items}
          onPlanned={(item) => planning.onChanged("plan:" + item)}
        />
        {!linksPending && <h2>Most connected</h2>}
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
            <h2>Strongest ties</h2>
            <ul className="code-graph-ranking">
              {ties.map(({ edge: e, weight }) => (
                <li key={e.from + "\u0000" + e.to}>
                  {label(e.from)} → {label(e.to)}{" "}
                  <span className="muted">{short(weight)}</span>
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
      </section>
    );
  }
  if (selected.type === "plan") {
    const item = [
      ...(plan?.planned ?? []),
      ...Object.values(plan?.nodes ?? {}).flatMap((n) => n.list),
    ].find((i) => i.item === selected.item);
    return (
      <section
        className="code-graph-panel"
        aria-label={`Planned ${selected.item}`}
      >
        <h2>{item?.title || selected.item}</h2>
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
      </section>
    );
  }
  if (selected.type === "symbol" && detail && !detail.exists)
    return (
      <section className="code-graph-panel" aria-label="Missing declaration">
        <p role="status">This declaration is no longer in the code index.</p>
      </section>
    );
  // Folder counts arrive after the nodes. Files and declarations get
  // their counts separately, with their detail. Only a known empty list
  // means the selection is isolated.
  const fan =
    selected.type === "group"
      ? linksPending
        ? undefined
        : selected.fan
      : detail?.fan;
  const title =
    selected.type === "group"
      ? selected.node.label
      : selected.type === "file"
        ? (detail?.name ?? selected.path)
        : (detail?.name ??
          nodes.find((node) => node.id === selected.id)?.label ??
          "Declaration");
  return (
    <section className="code-graph-panel" aria-label={`About ${title}`}>
      <h2>{title}</h2>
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
        <button className="button secondary" onClick={onOpen}>
          Open inside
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
          <CopyId key={selected.id} id={selected.id} label="Copy selector" />
          {onShowInFile && (
            <button
              type="button"
              className="text-link"
              onClick={() => onShowInFile(detail.file, selected.id)}
            >
              Show in file
            </button>
          )}
          <CallPathActions
            start={pathStart}
            selected={{ id: selected.id, name: detail.name, file: detail.file }}
            onStart={onPathStart}
            onPath={onPath}
          />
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
        {selected.type !== "group" && !error && (
          <section aria-label="Note">
            <h3>In the code</h3>
            <p className={detail?.note ? "code-graph-note" : "muted"}>
              {detail
                ? (detail.note ?? "No documentation comment recorded.")
                : "Loading…"}
            </p>
          </section>
        )}
      </div>
      {fan && <FanTable fan={fan} />}
      {error && <p className="message error-message">{error}</p>}
      {source && <DeclarationSource source={source} />}
    </section>
  );
}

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
