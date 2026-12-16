// SPDX-License-Identifier: MIT
// The code graph screen: the project's indexed code one level at a time.
// Folders and files first; open a folder to go down, open a file to see its
// declarations. Links between nodes are counted per pair, never drawn one
// by one, so a large project stays responsive.
import { useEffect, useMemo, useRef, useState } from "react";
import { useGraphHistory, type GraphStart } from "./code-graph-history";
import { GraphPages } from "./GraphPages";
import { CodeGraphSearch } from "./CodeGraphSearch";
import { draw, panelFor, type Level } from "./code-graph-draw";
import { apiJson } from "./api";
import { useGraphLevel } from "./useGraphLevel";
import { CodeGraphCanvas, KIND_GROUPS, short } from "./CodeGraphCanvas";
import { CallPathResult, CallPathStart } from "./CodeGraphPath";
import { CodeGraphPanel, type FocusTarget } from "./CodeGraphPanel";
import { PlanVersionPicker } from "./PlanVersionPicker";
import { GraphReadError } from "./GraphReadError";
import { ReindexCode } from "./ReindexCode";
import { OneAction } from "./OneAction";
import { planOverlay, planRequest, type PlanStatus } from "./code-graph-plan";

export function CodeGraphView({
  start,
  codeChanges,
  onIndexed,
  planningChanges = 0,
  onOpenRecord,
}: {
  start?: GraphStart;
  codeChanges: number;
  onIndexed: (completedRevision?: number) => void;
  /** Counts planning store changes by any process, so the plan is read again. */
  planningChanges?: number;
  /** Opens a planning record (`R1`) in the architecture view. */
  onOpenRecord?: ((item: string) => void) | undefined;
}) {
  const { level, setLevel, selected, setSelected, back, forward } =
    useGraphHistory(start);
  const {
    status,
    initialStatusPending,
    firstProblem,
    statusError,
    retryStatus,
    data,
    levelError,
    retryLevel,
    refreshingLinks,
  } = useGraphLevel(level, codeChanges);
  const [kinds, setKinds] = useState(
    () => new Set(KIND_GROUPS.map((g) => g.id)),
  );
  const [showOpen, setShowOpen] = useState(true);
  // The plan as the server works it out for this level's nodes; the last
  // answer is kept for the legend while the next level's is read.
  const [planRead, setPlanRead] = useState<{
    key: string;
    /** The level and version it answers: kept on screen while re-read. */
    shape: string;
    plan: PlanStatus;
  } | null>(null);
  const plan = planRead?.plan ?? null;
  const [showPlan, setShowPlan] = useState(true);
  const [planOnly, setPlanOnly] = useState(false);
  // Read the plan again after planning from the graph (or any change to
  // the planning store, by Studio, the CLI or an agent).
  const [planTick, setPlanTick] = useState(0);
  // The version shown: the open one (or the latest) unless one is chosen.
  const [planVersion, setPlanVersion] = useState("");
  const versionSelect = useRef<HTMLSelectElement>(null);
  const openVersion = plan?.versions.find((v) => v.status === "open");
  const viewedVersion = planVersion || plan?.version?.id;
  // The declaration a call path starts from, chosen in the panel.
  const [pathStart, setPathStart] = useState<FocusTarget | null>(null);
  // Folder nodes and links arrive separately. Read the plan once for the
  // same nodes and version, even when a refresh replaces their objects.
  const planShape = useMemo(() => {
    const ask = planRequest(level, data);
    return (
      ask && JSON.stringify({ level: ask, version: planVersion || undefined })
    );
  }, [level, data, planVersion]);
  const planKey = JSON.stringify([
    planShape,
    planTick,
    planningChanges,
    codeChanges,
  ]);
  const [planFailed, setPlanFailed] = useState<{
    key: string;
    error: string;
  } | null>(null);
  const planError = planFailed?.key === planKey ? planFailed.error : "";
  useEffect(() => {
    // The plan over the nodes on screen (none when the project has no plan).
    if (!planShape) return;
    const abort = new AbortController();
    apiJson("code-graph/plan-level", { body: planShape }, abort.signal)
      .then((p) => {
        if (abort.signal.aborted) return;
        setPlanFailed(null);
        setPlanRead({ key: planKey, shape: planShape, plan: p as PlanStatus });
      })
      .catch((e) => {
        // The graph stands without its plan; the error says why.
        if (!abort.signal.aborted)
          setPlanFailed({ key: planKey, error: String(e) });
      });
    return () => abort.abort();
  }, [planKey, planShape]);

  const overlay = useMemo(
    () =>
      data && showPlan && planRead?.shape === planShape && plan?.version
        ? planOverlay(plan, data)
        : null,
    [data, showPlan, planRead, planShape, plan],
  );
  const drawn = useMemo(
    () => (data ? draw(data, kinds, overlay) : null),
    [data, kinds, overlay],
  );
  const crumbs = useMemo(() => crumbsOf(level), [level]);
  const graph = useRef<HTMLElement>(null);
  // The graph holds focus only until this visit's file detail arrives.
  const [problem, setProblem] = useState<{
    path: string;
    codeChanges: number;
  } | null>(null);
  if (
    problem &&
    (level.type !== "file" ||
      level.path !== problem.path ||
      selected !== "@file" ||
      codeChanges !== problem.codeChanges ||
      levelError ||
      status?.indexExists === false)
  )
    setProblem(null);
  function openProblem(path: string) {
    setLevel({ type: "file", path }, "@file");
    graph.current?.focus({ preventScroll: true });
    setProblem({ path, codeChanges });
  }
  const statusFailure = (
    <GraphReadError
      error={statusError}
      label="Retry status"
      retry={() => {
        graph.current?.focus();
        retryStatus();
      }}
    />
  );
  if (status && !status.indexExists)
    return (
      <section
        ref={graph}
        tabIndex={-1}
        className="code-graph-view empty-state"
        aria-label="Code graph"
      >
        <h1 className="view-title">Code graph</h1>
        <h2>No code graph yet</h2>
        {statusFailure}
        <ReindexCode
          statusError={statusError}
          graphSync={status.autoSync}
          onIndexed={retryStatus}
          focusTarget={graph}
        />
        <p>
          The graph will appear here once the project is indexed. You can also
          run <code>pymtheg graph index</code> in the project folder or ask your
          agent to use the <code>code_graph</code> tool.
        </p>
      </section>
    );
  const focusOn = (node: FocusTarget, direction: "out" | "in") =>
    setLevel({
      type: "focus",
      ...node,
      direction,
      depth: level.type === "focus" ? level.depth : 1,
    });
  const tracePath = (from: FocusTarget, to: string) =>
    setLevel({
      type: "path",
      from: from.id,
      to,
      name: from.name,
      file: from.file,
    });
  const open = (id: string) => {
    if (!data) return;
    if (id !== selected) setSelected(id);
    if (id.startsWith("plan:")) {
      // Inside a planned item: its parts.
      const item = id.slice(5);
      const title =
        overlay?.planned.find((i) => i.item === item)?.title || item;
      setLevel({ type: "plan", item, title });
    } else if ("focus" in data) {
      // Opening a declaration in a focus moves the focus to it.
      const node = data.nodes.find((n) => n.id === id);
      if (node) focusOn(node, data.direction === "in" ? "in" : "out");
    } else if ("nodes" in data) {
      const node = data.nodes.find((n) => n.id === id);
      if (node)
        setLevel(
          node.type === "dir"
            ? { type: "folder", dir: node.path }
            : { type: "file", path: node.path },
        );
    } else if (id.startsWith("file:"))
      setLevel({ type: "file", path: id.slice(5) });
  };
  const linksPending = !!data && "linksReady" in data && !data.linksReady;
  const panelNode = drawn && selected ? panelFor(data!, drawn, selected) : null;
  return (
    <section
      ref={graph}
      tabIndex={-1}
      className="code-graph-view"
      onBlur={(event) => {
        if (event.target === event.currentTarget) setProblem(null);
      }}
      aria-label="Code graph"
    >
      <header className="code-graph-header">
        <div>
          <div className="code-graph-heading">
            <h1 className="view-title">Code graph</h1>
            <div role="group" aria-label="Graph history">
              <button
                className="button secondary"
                disabled={!back}
                onClick={back ?? undefined}
              >
                ← Back
              </button>
              <button
                className="button secondary"
                disabled={!forward}
                onClick={forward ?? undefined}
              >
                Forward →
              </button>
            </div>
          </div>
          <nav aria-label="Graph level" className="code-graph-crumbs">
            {crumbs.map((crumb, i) => (
              <span key={i}>
                {i > 0 && " / "}
                {i === crumbs.length - 1 ? (
                  <strong aria-current="location">{crumb.label}</strong>
                ) : (
                  <button
                    className="text-link"
                    onClick={() => setLevel(crumb.level)}
                  >
                    {crumb.label}
                  </button>
                )}
              </span>
            ))}
          </nav>
          {status?.counts && (
            <p className="muted">
              {short(status.counts.files)} files ·{" "}
              {short(status.counts.symbols)} declarations ·{" "}
              {short(status.counts.links)} links (from the last index)
              {firstProblem && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="text-link"
                    title={firstProblem}
                    aria-description={firstProblem}
                    onClick={() => openProblem(firstProblem)}
                  >
                    Open first indexing problem
                  </button>
                </>
              )}
            </p>
          )}
          {statusFailure}
          {!initialStatusPending && (
            <ReindexCode
              statusError={statusError}
              graphSync={status?.autoSync}
              hideIdle
              focusTarget={graph}
              onIndexed={onIndexed}
            />
          )}
        </div>
        <CodeGraphSearch
          codeChanges={codeChanges}
          problems={
            (status?.counts?.failed ?? 0) + (status?.counts?.partial ?? 0)
          }
          onOpen={(hit) => {
            if (hit.problem) openProblem(hit.file);
            else if (hit.node.type === "file")
              setLevel({ type: "file", path: hit.node.path });
            else setLevel({ type: "file", path: hit.file }, hit.node.id);
          }}
        />
      </header>
      {pathStart && (
        <CallPathStart
          start={pathStart}
          onShow={() =>
            setLevel({ type: "file", path: pathStart.file }, pathStart.id)
          }
          onClear={() => setPathStart(null)}
        />
      )}
      <div className="code-graph-legend" role="group" aria-label="Link kinds">
        {KIND_GROUPS.map((g) => (
          <label key={g.id} className={`kind-${g.id}`}>
            <input
              type="checkbox"
              checked={kinds.has(g.id)}
              onChange={() =>
                setKinds((old) => {
                  const next = new Set(old);
                  if (next.has(g.id)) next.delete(g.id);
                  else next.add(g.id);
                  return next;
                })
              }
            />
            <span className="swatch" /> {g.label}
          </label>
        ))}
        <span className="all-of-key">
          <span className="swatch" /> all of several targets
        </span>
        {plan?.version && showPlan && (
          <span className="planned-key">
            <span className="swatch" /> planned connection
          </span>
        )}
        <label>
          <input
            type="checkbox"
            checked={showOpen}
            onChange={() => setShowOpen((v) => !v)}
          />{" "}
          Show unresolved and library-only counts
        </label>
        {planShape && planRead?.key !== planKey && !planError && (
          <span className="muted" role="status">
            Reading the plan…
          </span>
        )}
        {plan?.version && (
          <>
            <label>
              <input
                type="checkbox"
                checked={showPlan}
                onChange={() => setShowPlan((v) => !v)}
              />{" "}
              Plan {plan.version.title || plan.version.id}:{" "}
              {plan.version.progress.built}/{plan.version.progress.total} built
            </label>
            <label>
              <input
                type="checkbox"
                checked={planOnly}
                disabled={!showPlan}
                onChange={() => setPlanOnly((v) => !v)}
              />{" "}
              Only planned code
            </label>
            {overlay && plan.plannedTotal > overlay.planned.length && (
              <span role="status">
                Showing the first {overlay.planned.length} of{" "}
                {plan.plannedTotal} planned nodes at this level.
              </span>
            )}
            {plan.versions.length > 1 && viewedVersion && (
              <PlanVersionPicker
                label="As of"
                plan={plan}
                selected={viewedVersion}
                select={versionSelect}
                onChoose={setPlanVersion}
              />
            )}
          </>
        )}
      </div>
      {level.type === "folder" || level.type === "file" ? (
        <GraphPages
          kind={level.type}
          page={level.page}
          data={
            data && ("linksReady" in data || "symbols" in data) ? data : null
          }
          onPage={(page) =>
            setLevel(
              level.type === "folder"
                ? { ...level, page }
                : { type: "file", path: level.path, page },
            )
          }
          error={levelError}
          retry={retryLevel}
          graph={graph}
        />
      ) : (
        <GraphReadError
          error={levelError}
          label="Retry level"
          retry={() => {
            graph.current?.focus({ preventScroll: true });
            retryLevel();
          }}
        />
      )}
      <GraphReadError
        error={planError}
        label="Retry plan"
        retry={() => setPlanTick((tick) => tick + 1)}
      />
      {level.type === "focus" && (
        <label className="code-graph-depth">
          Links away{" "}
          <select
            value={level.depth}
            onChange={(e) =>
              setLevel({ ...level, depth: Number(e.target.value) })
            }
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
      )}
      {level.type === "path" && data && "focus" in data && (
        <CallPathResult data={data} to={level.to} onTrace={tracePath} />
      )}
      {(linksPending || refreshingLinks) && !levelError && (
        <p className="muted" role="status">
          {refreshingLinks
            ? "Refreshing folder links…"
            : "Counting the links between these nodes…"}
        </p>
      )}
      <div className="code-graph-body">
        {drawn ? (
          <CodeGraphCanvas
            nodes={drawn.nodes}
            edges={drawn.edges}
            selected={selected}
            showOpen={showOpen}
            planOnly={!!overlay && planOnly}
            onSelect={setSelected}
            onOpen={open}
          />
        ) : levelError || statusError ? null : (
          <p className="code-graph-canvas muted" aria-busy="true">
            Loading this level…
          </p>
        )}
        <OneAction>
          <CodeGraphPanel
            linksPending={linksPending}
            codeChanges={codeChanges}
            selected={panelNode}
            nodes={drawn?.nodes ?? []}
            edges={drawn?.edges ?? []}
            onSelect={setSelected}
            onFocus={focusOn}
            onOpenProblem={openProblem}
            onProblemRead={
              problem
                ? (section) => {
                    setProblem(null);
                    if (document.activeElement === graph.current)
                      section?.focus();
                  }
                : null
            }
            onShowInFile={
              panelNode?.type === "file" ||
              level.type === "focus" ||
              level.type === "path"
                ? (path, id) => {
                    setLevel({ type: "file", path }, id);
                    graph.current?.focus();
                  }
                : null
            }
            plan={overlay ? plan : null}
            planItems={(selected && overlay?.byNode.get(selected)?.list) || []}
            planning={{
              group:
                level.type === "folder"
                  ? level.dir
                  : level.type === "file"
                    ? level.path
                    : "",
              parent:
                level.type === "plan"
                  ? { item: level.item, title: level.title }
                  : undefined,
              revision: plan && "revision" in plan ? String(plan.revision) : "",
              // Keep the requested version while its overlay is loading.
              version:
                showPlan && plan && viewedVersion
                  ? {
                      id: viewedVersion,
                      finished: viewedVersion !== openVersion?.id,
                      showOpen: openVersion
                        ? () => {
                            setPlanVersion(openVersion.id);
                            versionSelect.current?.focus();
                          }
                        : undefined,
                      titles: Object.fromEntries(
                        plan.versions.map((v) => [v.id, v.title]),
                      ),
                    }
                  : undefined,
              // Items this level shows, to connect a new or edited one to.
              items: overlay
                ? [
                    ...overlay.planned,
                    ...[...overlay.byNode.values()].flatMap((n) => n.list),
                  ]
                : [],
              onChanged: (select) => {
                setPlanTick((n) => n + 1);
                if (select) {
                  // A new item belongs to the open version, even when
                  // planning from a finished one. Follow the open plan again.
                  if (plan?.version?.status === "finished") {
                    setPlanRead(null);
                    setPlanVersion("");
                  }
                  setSelected(select);
                }
              },
              onOpenRecord,
            }}
            pathStart={pathStart}
            onPathStart={setPathStart}
            onPath={(to) => pathStart && tracePath(pathStart, to)}
            onOpen={
              selected &&
              ((panelNode?.type === "file" &&
                !(level.type === "file" && selected === "@file")) ||
                (panelNode?.type === "group" && panelNode.node.type === "dir"))
                ? () => open(selected)
                : null
            }
          />
        </OneAction>
      </div>
      {data && "focus" in data && data.more > 0 && (
        <p className="muted">
          {`${data.more} more declarations are further away than the ${data.nodes.length} shown.`}
        </p>
      )}
    </section>
  );
}

/** The path above the graph: folders, the file, and what is focused. */
function crumbsOf(level: Level): { label: string; level: Level }[] {
  const path =
    level.type === "folder"
      ? level.dir
      : level.type === "file"
        ? level.path
        : level.type === "plan"
          ? ""
          : level.file;
  const parts = path ? path.split("/") : [];
  const list: { label: string; level: Level }[] = [
    { label: "Project", level: { type: "folder", dir: "" } },
    ...parts.map((part, i): { label: string; level: Level } => ({
      label: part,
      level:
        level.type !== "folder" && i === parts.length - 1
          ? { type: "file", path }
          : { type: "folder", dir: parts.slice(0, i + 1).join("/") },
    })),
  ];
  if (level.type === "focus")
    list.push({
      label:
        level.direction === "out"
          ? `what ${level.name} touches`
          : `what touches ${level.name}`,
      level,
    });
  if (level.type === "path")
    list.push({ label: `call path from ${level.name}`, level });
  if (level.type === "plan")
    list.push({ label: `inside planned ${level.title}`, level });
  return list;
}
