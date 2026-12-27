// SPDX-License-Identifier: MIT
// The design as a graph: the plan's groups (each top-level record with its
// parts, and each plan folder's loose records) with their connections
// counted by kind, then one group's records a page at a time; beside them
// the design files' declarations (machines, interfaces, flows, …) with the
// dependencies the latest check found. Both layouts use the same level.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DesignGraphAnswer } from "../../src/studio/design-graph";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import {
  designPageSize as PAGE,
  type SymbolView,
} from "../../src/studio/protocol";
import { readUntilAnswered } from "./api";
import { GraphReadError } from "./GraphReadError";
import { PageNavigation } from "./GraphPages";
import { useChanged } from "./useChanged";
import { useFocusOnRemoval } from "./useFocusOnRemoval";
import { usePhone } from "./useCompactArchitecture";
import { Menu } from "./ui/Menu";
import { menuReason, SaveButton, useSavingWaits } from "./SaveButton";
import {
  followRecord,
  mapAddress,
  mapPosition,
  type DesignPosition,
  type Stop,
} from "./design-position";
import { canAddFunction, type RecordAction } from "./useGraphEditor";
import { DesignFocusView, useDesignFocus } from "./DesignFocus";
import { DesignSearch } from "./DesignSearch";
import "./design-graph.css";
import {
  CodeGraphCanvas,
  type DrawnEdge,
  type DrawnNode,
} from "./CodeGraphCanvas";

import { DesignBoard, type DesignLevel, type DesignNode } from "./DesignBoard";
import { Segmented } from "./ui/Segmented";
import { PlanViews } from "./PlanViews";
import { Slot } from "./Slots";
import type { Address } from "./address";
import type { Ask } from "./useAddress";

type Level = DesignPosition["level"];
const top: Level = { group: "", label: "All groups", offset: 0 };
/** The group of the design files' declarations, made here from the run. */
const DESIGN = "design:files";
const pageKey = (level: Level) =>
  JSON.stringify([level.group, level.offset, level.anchor]);
const readKey = (page: string, changes: number) => `${page}\u0000${changes}`;
/** The server's nodes standing for what a level does not draw itself. */
const MORE = "@more",
  OTHERS = "@others";

/** The Design files card appears on every top page. Only the server's
 * groups count towards the page limit there. */
function pagedTotal(
  level: Level,
  answer: DesignGraphAnswer | null,
  declarations: number,
): number | null {
  // The run's declarations may still be loading after a reload.
  if (level.group === DESIGN) return declarations || null;
  if (!answer || (answer.planned && !answer.current)) return null;
  return answer.planned ? answer.level.total : 0;
}

/** A saved page can disappear after an edit. */
function availableLevel(level: Level, total: number | null): Level {
  if (total === null) return level;
  if (!total) return level.group || level.offset ? top : level;
  if (level.offset < total) return level;
  return { ...level, offset: Math.floor((total - 1) / PAGE) * PAGE };
}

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
  start,
  ask,
  onShown,
  onOpenView,
  waits,
  recordChanges,
  planningChanges,
  symbols,
  dependencies,
  onOpenRecord,
  onOpenCode,
  onOpenDeclaration,
}: {
  start: DesignPosition | null;
  /** The address the browser asked for last, of any place. */
  ask: Ask;
  onShown: (address: Address, position: DesignPosition) => void;
  /** Another view of the plan. */
  onOpenView: (view: string) => void;
  /** How many questions wait for whoever is here. */
  waits: number;
  recordChanges: number;
  /** A plan or code-link change refreshes the graph and record card. */
  planningChanges: number;
  /** The design files' declarations and dependencies, from the latest run. */
  symbols: readonly SymbolView[];
  dependencies: Report["dependencies"];
  /** Opens a design file declaration in the design editor. */
  onOpenDeclaration: (span: Span) => void;
  /** Open or create a planning record and keep the way back to the graph. */
  onOpenRecord: (action: RecordAction, position: DesignPosition) => void;
  /** Opens the code graph (for a record's code links). */
  onOpenCode: () => void;
}) {
  const [network, setNetwork] = useState(start?.network ?? false);
  const [trail, setTrail] = useState<Stop[]>(start?.trail ?? []);
  const focus = trail.at(-1);
  const follow = (id: string) =>
    setTrail((history) => followRecord(history, id));
  const [level, setLevel] = useState<Level>(start?.level ?? top);
  const focusRead = useDesignFocus(focus, level.group, planningChanges);
  // Only the current read can tell us a page disappeared. Keep the other
  // direction and all earlier stops where the user left them.
  if (focus && focusRead.data) {
    const { incoming, outgoing } = focusRead.data;
    const backIn = incoming.items.length ? null : incoming.previous;
    const backOut = outgoing.items.length ? null : outgoing.previous;
    if (backIn !== null || backOut !== null)
      setTrail([
        ...trail.slice(0, -1),
        {
          ...focus,
          incoming: backIn ?? focus.incoming,
          outgoing: backOut ?? focus.outgoing,
        },
      ]);
  }
  const graph = useRef<HTMLElement>(null);
  const phone = usePhone();
  const reason = useSavingWaits() && menuReason;
  const historyNav = useFocusOnRemoval(graph);
  const [answer, setAnswer] = useState<{
    /** The page it is of, and that page as it was read. */
    page: string;
    key: string;
    value: DesignGraphAnswer;
    /** The plan's rows were not up to date: it is asked again. */
    behind: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  // The node a user chose, with the level and page it was chosen on.
  const page = pageKey(level);
  const [selected, setSelected] = useState<{ at: string; id: string } | null>(
    start?.selectedId ? { at: page, id: start.selectedId } : null,
  );
  const selectedId = selected?.at === page ? selected.id : null;
  // Back, Forward or a typed address while the map is shown.
  const [asked, setAsked] = useState(ask.count);
  if (asked !== ask.count) {
    setAsked(ask.count);
    const to =
      ask.address.show === "map" ? mapPosition(ask.address, ask.more) : null;
    if (to) {
      setNetwork(to.network);
      setTrail(to.trail);
      setLevel(to.level);
      // Out of a group: it is the one chosen where one arrives.
      const id = to.selectedId ?? (to.level.group ? null : level.group);
      setSelected(id ? { at: pageKey(to.level), id } : null);
    }
  }
  const say = useEffectEvent(() => {
    const position = { level, network, trail, selectedId };
    onShown(mapAddress(position), position);
  });
  useLayoutEffect(() => say(), [level, network, trail, selectedId]);
  const inspect = (action: RecordAction) =>
    onOpenRecord(action, { level, network, trail, selectedId });
  const key = readKey(page, planningChanges);
  const declared = useMemo(
    () => symbols.filter((s) => s.kind !== "type"),
    [symbols],
  );
  // Grouping walks the whole plan. Wait until the map is visible and
  // reuse its current page when returning from an unchanged record.
  const needsPage = !focus && level.group !== DESIGN && answer?.key !== key;
  // Pause after failure until the user retries or leaves this page.
  if (useChanged([key, needsPage]) && error) setError("");
  const loading = needsPage && !error;
  useEffect(() => {
    if (!loading) return;
    const cancel = new AbortController();
    const query = new URLSearchParams({
      group: level.group,
      offset: String(level.offset),
    });
    if (!level.group && !level.offset && level.anchor)
      query.set("anchor", level.anchor);
    readUntilAnswered(`architecture/design-graph?${query}`, cancel.signal)
      .then((value) => {
        if (cancel.signal.aborted) return;
        const read = value as DesignGraphAnswer;
        const behind = read.planned && !read.current;
        // One that is not up to date never takes the place of one that was.
        setAnswer((old) => ({
          page,
          key,
          value: behind && old?.page === page ? old.value : read,
          behind,
        }));
      })
      .catch((e: unknown) => {
        if (cancel.signal.aborted) return;
        const message = e instanceof Error ? e.message : String(e);
        setError(message || "Could not load this level.");
      });
    return () => cancel.abort();
  }, [key, page, level, loading]);
  const behind = answer?.key === key && answer.behind;
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(
      () => setAnswer((old) => old && { ...old, key: "" }),
      1000,
    );
    return () => clearTimeout(timer);
  }, [behind, answer]);
  // While the plan is read again its page stays: what one is on, and presses,
  // must not go from under them.
  const shown = answer?.page === page ? answer.value : null;
  const pageTotal = pagedTotal(level, shown, declared.length);
  if (!focus) {
    const available = availableLevel(level, pageTotal);
    if (available !== level) {
      setSelected(null);
      setLevel(available);
    }
  }
  const data = useMemo((): DesignLevel | null => {
    if (level.group === DESIGN)
      return designFilesLevel(declared, dependencies, level.offset);
    const planLevel =
      shown && shown.planned && shown.current ? shown.level : null;
    // At the top, the design files are one group beside the plan's.
    if (level.group) return planLevel;
    // Lead with the application's modules. Keep every group on its original page.
    const groups = planLevel && {
      ...planLevel,
      nodes: [...planLevel.nodes].sort(
        (a, b) =>
          Number(b.rootKind === "module") - Number(a.rootKind === "module"),
      ),
    };
    if (!declared.length) return groups;
    if (!planLevel && !(shown && !shown.planned)) return null;
    const files: DesignNode = {
      id: DESIGN,
      label: "Design files",
      detail: `${declared.length} declarations`,
      type: "group",
      records: declared.length,
      codeLinks: 0,
    };
    return groups
      ? {
          ...groups,
          nodes: [...groups.nodes, files],
          total: groups.total + 1,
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
    if (!data || !network) return null;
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
  }, [data, network]);
  const byId = useMemo(
    () => new Map((data?.nodes ?? []).map((n) => [n.id, n])),
    [data],
  );
  const pendingReturn = useRef<Level | null>(null);
  function reveal(target: Level, id: string) {
    pendingReturn.current = target;
    setSelected({ at: pageKey(target), id });
    setLevel(target);
  }
  function allGroups() {
    const target =
      level.group === DESIGN
        ? { ...top, offset: level.fromOffset ?? 0 }
        : { ...top, anchor: level.group };
    graph.current?.focus({ preventScroll: true });
    reveal(target, level.group);
  }
  const open = (id: string) => {
    const node = byId.get(id);
    if (!node || !data) return;
    setSelected(null);
    if (node.type === "group")
      setLevel({
        group: node.id,
        label: node.label,
        offset: 0,
        ...(node.id === DESIGN ? { fromOffset: data.offset } : {}),
      });
    else if (node.type === "record") {
      if (node.conflict) inspect({ id: node.id });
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
  const choice = selectedId && byId.has(selectedId) ? selectedId : null;
  // The card or breadcrumb is gone. Only move focus if it stayed on the graph
  // during this return, including a retry of the same read.
  useEffect(() => {
    if (pendingReturn.current !== level) return;
    if (!focus && !data && !shown) return;
    pendingReturn.current = null;
    if (focus || !choice || graph.current !== document.activeElement) return;
    const selector = network
      ? '[data-node][aria-pressed="true"]'
      : '.code-graph-list button[aria-pressed="true"]';
    graph.current
      ?.querySelector<HTMLElement | SVGElement>(selector)
      ?.focus({ preventScroll: network });
  }, [level, focus, data, shown, choice, network]);
  const choose = (id: string | null) => {
    setSelected(id === null ? null : { at: page, id });
    const node = id ? byId.get(id) : undefined;
    if (node?.type === "record" && !node.conflict) follow(node.id);
  };
  const shownId = choice ?? data?.nodes[0]?.id ?? null;
  const groupTitle = focus ? focusRead.last?.rootTitle : data?.rootTitle;
  const label = groupTitle ?? level.label;
  const addModule = !focus &&
    !level.group &&
    shown &&
    (!shown.planned || shown.current) && (
      <SaveButton
        look={data ? "secondary" : "primary"}
        onClick={() => inspect({ action: "add-module" })}
      >
        Add module
      </SaveButton>
    );

  const views = (
    <PlanViews
      current="map"
      waits={waits}
      onChoose={(view) => {
        if (view !== "map") return onOpenView(view);
        // Pressed again, it is the way back to the whole map.
        setTrail([]);
        allGroups();
      }}
    />
  );
  if (addModule && !data)
    return (
      <section
        ref={graph}
        tabIndex={-1}
        className="code-graph-view design-graph"
        aria-label="Design graph"
      >
        {views}
        <div className="design-start">
          <h2>Start with a module</h2>
          <p>
            Give one part of your application a name. Then add its functions and
            connect them to show which ones call each other.
          </p>
          {addModule}
        </div>
      </section>
    );

  const place = (
    <>
      {focus ? (
        <nav
          key="history"
          ref={historyNav}
          aria-label="Graph history"
          className="design-history"
        >
          <button className="text-link" onClick={() => setTrail([])}>
            Return to {label}
          </button>
        </nav>
      ) : (
        <nav aria-label="Graph level" className="code-graph-crumbs">
          {level.group ? (
            <>
              <button className="text-link" onClick={allGroups}>
                {top.label}
              </button>
              {" / "}
              <strong aria-current="location">{label}</strong>
            </>
          ) : (
            <strong aria-current="location">{top.label}</strong>
          )}
        </nav>
      )}
      {!focus && data && data.total > 0 && (
        <p className="muted">
          {level.group
            ? `${level.group === DESIGN ? "Declarations" : "Records"} ${data.offset + 1}–${data.offset + data.nodes.filter((n) => n.type === "record" || n.type === "declaration").length} of ${data.total}`
            : data.total === 1
              ? "1 group"
              : `${data.total} groups`}
        </p>
      )}
    </>
  );
  const addFunction = !focus && canAddFunction(data?.rootKind);
  return (
    <section
      ref={graph}
      tabIndex={-1}
      className="code-graph-view design-graph"
      aria-label="Design graph"
    >
      {views}
      {/* On a phone the header holds the views: this stands with the map. */}
      {phone ? (
        <div className="map-place">{place}</div>
      ) : (
        <Slot name="where">{place}</Slot>
      )}
      <Slot name="filter">
        <DesignSearch follow={follow} planningChanges={recordChanges} />
        {!focus && (
          <Segmented
            label="Graph layout"
            options={[
              ["browse", "Browse"],
              ["network", "Network"],
            ]}
            value={network ? "network" : "browse"}
            onChange={(layout) => setNetwork(layout === "network")}
          />
        )}
      </Slot>
      <Slot name="actions">
        {phone && (addModule || addFunction) ? (
          <Menu
            className="button secondary"
            label="⋯"
            ariaLabel="More"
            items={[
              ...(addFunction
                ? [
                    {
                      label: "Add function",
                      reason,
                      onSelect: () =>
                        inspect({ id: level.group, action: "add-function" }),
                    },
                  ]
                : []),
              ...(addModule
                ? [
                    {
                      label: "Add module",
                      reason,
                      onSelect: () => inspect({ action: "add-module" }),
                    },
                  ]
                : []),
            ]}
          />
        ) : (
          <>
            {addModule}
            {addFunction && (
              <SaveButton
                look="primary"
                onClick={() =>
                  inspect({ id: level.group, action: "add-function" })
                }
              >
                Add function
              </SaveButton>
            )}
          </>
        )}
      </Slot>
      {focus && (
        <DesignFocusView
          key={focus.id}
          graph={graph}
          stop={focus}
          read={focusRead}
          follow={follow}
          move={(next) => setTrail((t) => [...t.slice(0, -1), next])}
          open={inspect}
          showGroup={({ group, label, level: result }) => {
            const target = { group, label, offset: result.offset };
            setAnswer({
              page: pageKey(target),
              key: readKey(pageKey(target), planningChanges),
              value: { planned: true, current: true, level: result },
              behind: false,
            });
            setTrail([]);
            reveal(target, focus.id);
          }}
        />
      )}
      <div className="design-map" hidden={!!focus}>
        <PageNavigation
          graph={graph}
          label="Design graph pages"
          unit={
            level.group === DESIGN
              ? "declarations"
              : level.group
                ? "records"
                : "groups"
          }
          page={Math.floor((data?.offset ?? level.offset) / PAGE) + 1}
          pages={pageTotal === null ? null : Math.ceil(pageTotal / PAGE)}
          onPage={(next) =>
            setLevel({
              ...(level.group ? level : top),
              offset: (next - 1) * PAGE,
            })
          }
          loading={loading && !shown ? "Loading this level…" : ""}
        />
        {error && (
          <div role="alert">
            <GraphReadError
              error={error}
              label="Retry level"
              focusTarget={graph}
              retry={() => setError("")}
            />
          </div>
        )}
        {behind && (
          <p className="message notice-message">
            The plan is being brought up to date; it is read again in a moment.
          </p>
        )}
        {level.group === DESIGN && !declared.length ? (
          <p>No declarations available from the current check.</p>
        ) : data ? (
          <DesignBoard
            key={page}
            data={data}
            shownId={shownId}
            choose={choose}
            follow={follow}
            open={open}
            onOpenCode={onOpenCode}
            canvas={
              drawn && (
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
              )
            }
          />
        ) : null}
      </div>
    </section>
  );
}
