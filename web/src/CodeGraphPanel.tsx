// SPDX-License-Identifier: MIT
// The side panel of the code graph: what the selected node is, its note,
// how connected it is (links in and out by kind) and, for a declaration,
// its source. With nothing selected it ranks this level's nodes and ties.
import { useEffect, useMemo, useRef } from "react";
import type { FanCount, NodeDetail } from "../../src/studio/code-graph-detail";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { usePanelRead } from "./usePanelRead";
import { stateWord, type PlanStatus } from "./code-graph-plan";
import { PlanDrift, PlanProgress } from "./CodeGraphPlan";
import { PlannedNotes, type NoteVersion } from "./PlannedNotes";
import { PossibleCallers } from "./PossibleCallers";
import { LinkedRecords, type LinkedPage } from "./LinkedRecords";
import { CodeGraphLinkHint } from "./CodeGraphLinkHint";
import { GraphReadError } from "./GraphReadError";
import { CopyId } from "./CopyId";
import {
  CopyLocation,
  DeclarationSource,
  NumberedSource,
} from "./DeclarationSource";
import { WhyOfSymbol } from "./questions/WhyOfCode";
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
  listed,
  isDrawn,
  onShowInFile,
  onOpenProblem,
  onProblemRead,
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
  /** Without `depth` as many links away as now; 1 is the list. */
  onFocus: (node: FocusTarget, direction: "out" | "in", depth?: number) => void;
  onOpenProblem: (path: string) => void;
  onProblemRead: ((section: HTMLElement | null) => void) | null;
  /** The list beside it: of its users, with those that are not certain, or of
   * what it uses. */
  listed: "in" | "out" | undefined;
  /** Beside a drawing, whose strongest links are told while none is chosen. */
  isDrawn: boolean;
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
    version?: NoteVersion | undefined;
    items: PlanVersionItem[];
    onChanged: (select?: string) => void;
    /** Opens a planning record (`R1`) in the architecture view, where offered. */
    onOpenRecord?: ((item: string) => void) | undefined;
  };
}) {
  const problemSection = useRef<HTMLElement>(null);
  function problemButton(path: string | undefined, label: string) {
    if (!path) return null;
    return (
      <button
        type="button"
        className="text-link"
        title={path}
        onClick={() => onOpenProblem(path)}
      >
        {label}
      </button>
    );
  }
  const details = usePanelRead<NodeDetail>(
    selected?.type === "symbol"
      ? "code-graph/detail?id=" + encodeURIComponent(selected.id) + "&source=1"
      : selected?.type === "file"
        ? "code-graph/detail?path=" +
          encodeURIComponent(selected.path) +
          "&source=1"
        : "",
    codeChanges,
  );
  const { data: detail, error } = details;
  // A failed read or a file repaired in the meantime also ends the request.
  useEffect(() => {
    if (detail || error) onProblemRead?.(problemSection.current);
  }, [detail, error, onProblemRead]);
  const source = detail?.source;
  // Records linked to this code in any version: a version that finished
  // keeps its planned items and notes beside the code it built.
  // Keep their forms mounted while the same declaration refreshes.
  const codePath =
    selected?.type === "file"
      ? selected.path
      : selected?.type === "symbol"
        ? details.last?.file
        : selected?.type === "group"
          ? selected.path
          : undefined;
  const linkedPath = codePath
    ? "code-graph/planned-for?path=" +
      encodeURIComponent(codePath) +
      (selected?.type === "symbol"
        ? "&id=" + encodeURIComponent(selected.id)
        : "")
    : "";
  const linked = usePanelRead<LinkedPage>(
    linkedPath,
    codeChanges,
    planning.revision,
  );
  // A failed lookup cannot establish that nothing links here. For a
  // declaration the detail read supplies the path the lookup needs.
  const failed = linked.error || (selected?.type === "symbol" && error);
  const linkedPending =
    !failed &&
    ((selected?.type === "symbol" && !codePath) ||
      (!!codePath && !linked.data));
  const linkedNow = linked.last ?? { items: [], total: 0 };
  const plannedHere = [
    ...new Set([...planItems.map((i) => i.item), ...linkedNow.items]),
  ];
  const showPlanned = plannedHere.length > 0 || (!!plan?.version && !failed);
  // Items from the overlay can also occur on a later linked page.
  // Only the complete union has an exact count.
  const moreLinks = linkedNow.items.length < linkedNow.total;
  const first = linked.previous;
  const browse = first && (first.total > 3 || plannedHere.length > 3);
  // Only the summary of a drawing needs the rankings. A display change leaves
  // the same code links in place.
  const summaryEdges = selected || !isDrawn ? null : edges;
  const { degree, ties } = useMemo(() => {
    const degree = new Map<string, number>();
    // Code links only: planned connections are not links in the code.
    const ties: WeightedTie[] = [];
    for (const edge of summaryEdges ?? []) {
      if (edge.planned || edge.from === edge.to) continue;
      const weight = addTie(ties, edge, SUMMARY_TIES);
      for (const id of [edge.from, edge.to])
        degree.set(id, (degree.get(id) ?? 0) + weight);
    }
    keepStrongest(ties, SUMMARY_TIES);
    return { degree, ties };
  }, [summaryEdges]);
  if (!selected) {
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
        {isDrawn && (
          <>
            {!linksPending && <h2>Most connected</h2>}
            <ol className="code-graph-ranking">
              {ranked
                .filter((n) => degree.get(n.id))
                .slice(0, 8)
                .map((n) => (
                  <li key={n.id}>
                    <button
                      className="text-link"
                      onClick={() => onSelect(n.id)}
                    >
                      {n.label}
                    </button>{" "}
                    <span className="muted">
                      {short(degree.get(n.id)!)} links
                    </span>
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
                {isolated.length} without recorded links at this level (
                {isolated
                  .slice(0, 5)
                  .map((n) => n.label)
                  .join(", ")}
                {isolated.length > 5 ? ", …" : ""})
              </p>
            )}
            <p className="muted">
              Select a node to see its note and links. Double-click or press
              Enter to open it.
            </p>
          </>
        )}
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
          {item ? stateWord(item.state) : "planned"}
          {item?.links.length ? "" : "; no code links to it yet."}
        </p>
        <PlannedNotes
          items={[selected.item]}
          version={planning.version}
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
          {detail.node.type === "symbol" &&
          detail.status &&
          detail.status !== "clean"
            ? ` · parsed ${detail.status}`
            : ""}
        </p>
      )}
      {detail?.leftOut && (
        <p className="muted">This file has {detail.leftOut}.</p>
      )}
      {detail?.node.type === "file" &&
        (detail.status === "failed" || detail.status === "partial") && (
          <section
            className="code-graph-warning"
            aria-label="Indexing problem"
            tabIndex={-1}
            ref={problemSection}
            aria-description={[detail.file, detail.diagnostic]
              .filter(Boolean)
              .join(". ")}
          >
            <h3>
              {detail.status === "failed"
                ? "File indexing failed"
                : "File partially indexed"}
            </h3>
            {detail.diagnostic && <p>{detail.diagnostic}</p>}
            {detail.problemSource && (
              <>
                <h4>Indexed source · line {detail.problemSource.line}</h4>
                <NumberedSource
                  lines={detail.problemSource.lines}
                  firstLine={detail.problemSource.firstLine}
                  highlight={detail.problemSource.line}
                />
                <CopyLocation
                  source={{
                    file: detail.file,
                    line: detail.problemSource.line,
                  }}
                />
              </>
            )}
            <p>
              Declarations and links may be missing. Fix the problem and
              re-index the project.
            </p>
            {(detail.previousProblem || detail.nextProblem) && (
              <div className="code-graph-actions">
                {problemButton(detail.previousProblem, "Previous problem")}
                {problemButton(detail.nextProblem, "Next problem")}
              </div>
            )}
          </section>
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
          {(["out", "in"] as const)
            .filter((direction) => direction !== listed)
            .map((direction) => (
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
                {direction === "out" ? "What this uses" : "Who uses this"}
              </button>
            ))}
          <CopyId key={selected.id} id={selected.id} label="Copy selector" />
          {source && <CopyLocation source={source} />}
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
      {selected.type === "symbol" && details.last?.exists && (
        <WhyOfSymbol
          key={`why ${selected.id}`}
          detail={details.last}
          id={selected.id}
          round={`${codeChanges} ${planning.revision}`}
        />
      )}
      <GraphReadError
        error={linked.error}
        label="Retry linked records"
        retry={linked.retry}
      />
      <div className={showPlanned ? "code-graph-notes" : undefined}>
        {showPlanned && (
          <PlannedNotes
            items={plannedHere}
            onOpen={planning.onOpenRecord}
            moreLinks={moreLinks}
            pending={linkedPending}
            version={planning.version}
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
      {browse && planning.onOpenRecord && (
        <LinkedRecords
          key={linkedPath}
          path={linkedPath}
          first={first}
          refreshing={!linked.data}
          onOpen={planning.onOpenRecord}
        />
      )}
      {/* Not beside details that could not be read again: it may be of before. */}
      {selected.type === "symbol" &&
        details.last &&
        !error &&
        listed !== "in" && (
          <PossibleCallers
            key={selected.id}
            id={selected.id}
            after={details.last}
            onShow={() => {
              const { name, file } = details.last!;
              onFocus({ id: selected.id, name, file }, "in", 1);
            }}
          />
        )}
      {fan && <FanTable fan={fan} />}
      {detail?.handedOver && (
        <section aria-label="Possible targets">
          <h3>Possible targets</h3>
          <ul>
            {detail.handedOver.map(({ line, name, known }) => (
              <li key={`${line} ${name}`}>
                <code>{name}</code> on line {line}. {known}
              </li>
            ))}
          </ul>
        </section>
      )}
      {detail && (
        <CodeGraphLinkHint detail={detail} onShowInFile={onShowInFile} />
      )}
      <GraphReadError
        error={error}
        label="Retry details"
        retry={details.retry}
      />
      {source && <DeclarationSource source={source} />}
    </section>
  );
}

function FanTable({ fan }: { fan: FanCount[] }) {
  if (!fan.length)
    return <p className="muted">No certain links in or out (nesting aside).</p>;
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
