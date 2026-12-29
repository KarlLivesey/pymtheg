// SPDX-License-Identifier: MIT
// The side panel of the code graph: what the selected node is, its note,
// how connected it is (links in and out by kind) and, for a declaration,
// its source. With nothing selected it ranks this level's nodes and ties.
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { NodeDetail } from "../../src/studio/code-graph-detail";
import type { PlanVersionItem } from "../../src/architecture/plan-versions-store";
import { usePanelRead } from "./usePanelRead";
import { stateWord, type PlanStatus } from "./code-graph-plan";
import { PlanDrift, PlanProgress } from "./CodeGraphPlan";
import { PlannedNotes, type NoteVersion } from "./PlannedNotes";
import { PossibleCallers } from "./PossibleCallers";
import { LinkedRecords, type LinkedPage } from "./LinkedRecords";
import { GraphReadError } from "./GraphReadError";
import { DeclarationSource } from "./DeclarationSource";
import { SaidOfFile } from "./questions/SaidInCode";
import { WhyOfSymbol } from "./questions/WhyOfCode";
import { IndexProblem } from "./code/IndexProblem";
import { MoreActions } from "./code/MoreActions";
import { Button } from "./ui/Button";
import { PlanHere } from "./code/PlanHere";
import { short, type DrawnEdge, type DrawnNode } from "./CodeGraphCanvas";
import { addTie, keepStrongest, type WeightedTie } from "./code-graph-ties";

export type PanelNode =
  | { type: "symbol"; id: string }
  | { type: "file"; path: string }
  /** A folder's group has its path. */
  | { type: "group"; node: DrawnNode; path?: string }
  | { type: "plan"; item: string };

export interface FocusTarget {
  id: string;
  name: string;
  file: string;
}

const SUMMARY_TIES = 6;

export function CodeGraphPanel({
  saidRound,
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
  onVersions,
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
  /** Another number whenever something may have been said. */
  saidRound: string;
  /** The plan version over the graph, when the overlay is on. */
  plan: PlanStatus | null;
  /** Goes to the versions of the plan. */
  onVersions: () => void;
  /** The planned items whose code is in the selected node. */
  planItems: PlanVersionItem[];
  /** Planning here: the group a new item joins, the version's items, and a refresh. */
  planning: {
    group: string;
    /** The place is a file. */
    isFile: boolean;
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
  // Who planned something goes on at its record, which takes the line's place.
  const plannedName = useRef<HTMLHeadingElement>(null),
    hasPlanned = useRef(false);
  useLayoutEffect(() => {
    if (!hasPlanned.current || !plannedName.current) return;
    hasPlanned.current = false;
    plannedName.current.focus();
  });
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
      <section
        className={`code-graph-panel ${isDrawn ? "" : "plain"}`.trim()}
        aria-label="Level summary"
      >
        {plan?.version && (
          <PlanDrift
            plan={plan}
            codeChanges={codeChanges}
            onSelect={onSelect}
          />
        )}
        {plan?.version && <PlanProgress plan={plan} onVersions={onVersions} />}
        <PlanHere
          key={planning.parent?.item ?? planning.group}
          group={planning.group}
          isFile={planning.isFile}
          parent={planning.parent}
          onPlanned={(item, isLast) => {
            hasPlanned.current = isLast;
            planning.onChanged(isLast ? "plan:" + item : undefined);
          }}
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
        <h2 ref={plannedName} tabIndex={-1}>
          {item?.title || selected.item}
        </h2>
        <p className="muted">
          {item ? stateWord(item.state) : "planned"}
          {item?.links.length ? "" : "; no code links to it yet."}
        </p>
        <PlannedNotes
          items={[selected.item]}
          isTitleSaid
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
  const title =
    selected.type === "group"
      ? selected.node.label
      : selected.type === "file"
        ? (detail?.name ?? selected.path)
        : (detail?.name ??
          nodes.find((node) => node.id === selected.id)?.label ??
          "Declaration");
  const target = selected.type === "symbol" &&
    detail?.exists && {
      id: selected.id,
      name: detail.name,
      file: detail.file,
    };
  return (
    <section
      className="code-graph-panel code-about"
      aria-label={`About ${title}`}
    >
      {detail && <p className="muted">{whatItIs(detail)}</p>}
      <div className="code-about-name">
        <h2>{title}</h2>
        {target && (
          <MoreActions
            key={target.id}
            target={target}
            line={detail.line}
            start={pathStart}
            onStart={onPathStart}
          />
        )}
      </div>
      {detail?.note && <p className="code-graph-note">{detail.note}</p>}
      {selected.type === "group" && (
        <p className="muted">{selected.node.detail}</p>
      )}
      {detail?.leftOut && (
        <p className="muted">This file has {detail.leftOut}.</p>
      )}
      {detail?.node.type === "file" &&
        (detail.status === "failed" || detail.status === "partial") && (
          <IndexProblem
            detail={detail}
            section={problemSection}
            onOpenProblem={onOpenProblem}
          />
        )}
      {!detail && !error && selected.type !== "group" && (
        <p className="muted">Loading…</p>
      )}
      <GraphReadError
        error={error}
        label="Retry details"
        retry={details.retry}
      />
      {source && <DeclarationSource source={source} saidRound={saidRound} />}
      {detail?.node.type === "file" && (
        <SaidOfFile file={detail.file} round={saidRound} />
      )}
      {onOpen && (
        <Button look="primary" onClick={onOpen}>
          Open it
        </Button>
      )}
      {target && (
        <div className="code-graph-actions">
          {pathStart && pathStart.id !== target.id && (
            <Button onClick={() => onPath(target.id)}>
              Call path from {pathStart.name} to here
            </Button>
          )}
          {listed !== "in" && (
            <Button onClick={() => onFocus(target, "in")}>Who uses this</Button>
          )}
          {listed !== "out" && (
            <Button onClick={() => onFocus(target, "out")}>
              What this uses
            </Button>
          )}
          {onShowInFile && (
            <button
              type="button"
              className="text-link"
              onClick={() => onShowInFile(target.file, target.id)}
            >
              Show in file
            </button>
          )}
        </div>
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
      <GraphReadError
        error={linked.error}
        label="Retry linked records"
        retry={linked.retry}
      />
      {showPlanned && (
        <PlannedNotes
          heading="Built for"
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
      {browse && planning.onOpenRecord && (
        <LinkedRecords
          key={linkedPath}
          path={linkedPath}
          first={first}
          refreshing={!linked.data}
          onOpen={planning.onOpenRecord}
        />
      )}
      {selected.type === "symbol" && details.last?.exists && (
        <WhyOfSymbol
          key={`why ${selected.id}`}
          detail={details.last}
          id={selected.id}
          round={`${codeChanges} ${planning.revision}`}
        />
      )}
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
    </section>
  );
}

/** `Function in src/orders/refund.ts, line 12`. */
function whatItIs({ node, kind, file, line, status }: NodeDetail): string {
  const name = kind.slice(0, 1).toUpperCase() + kind.slice(1);
  if (node.type === "file") {
    const dir = file.slice(0, Math.max(0, file.lastIndexOf("/")));
    return dir ? `${name} in ${dir}` : name;
  }
  const at = `${name} in ${file}${line ? `, line ${line}` : ""}`;
  return status && status !== "clean" ? `${at}, read in part` : at;
}
