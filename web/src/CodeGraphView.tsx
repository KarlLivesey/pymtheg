// SPDX-License-Identifier: MIT
// The code graph screen: the project's indexed code one level at a time.
// Folders and files first; open a folder to go down, open a file to see its
// declarations. Links between nodes are counted per pair, never drawn one
// by one, so a large project stays responsive.
import { useEffect, useMemo, useState } from "react";
import type { FileView } from "../../src/studio/code-graph";
import type {
  FolderLinks,
  FolderNodes,
} from "../../src/studio/code-graph-folders";
import type { SearchHit } from "../../src/studio/code-graph-detail";
import type { FocusView } from "../../src/studio/code-graph-focus";
import { draw, panelFor, type Level, type LevelData } from "./code-graph-draw";
import { api } from "./api";
import { CodeGraphCanvas, KIND_GROUPS, short } from "./CodeGraphCanvas";
import { CodeGraphPanel } from "./CodeGraphPanel";
import { OneAction } from "./OneAction";
import { planOverlay, planRequest, type PlanStatus } from "./code-graph-plan";

interface Status {
  indexExists: boolean;
  counts?: { files: number; symbols: number; links: number };
}

export function CodeGraphView({
  planningChanges = 0,
  onOpenRecord,
}: {
  /** Counts planning store changes by any process, so the plan is read again. */
  planningChanges?: number;
  /** Opens a planning record (`R1`) in the architecture view. */
  onOpenRecord?: ((item: string) => void) | undefined;
} = {}) {
  const [status, setStatus] = useState<Status | null>(null);
  const [level, setLevel] = useState<Level>({ type: "folder", dir: "" });
  const levelKey = JSON.stringify(level);
  // Each answer and selection belongs to the level it was made on.
  const [loaded, setLoaded] = useState<{
    key: string;
    data: LevelData;
  } | null>(null);
  const planItem = level.type === "plan" ? level.item : null;
  const data = useMemo<LevelData | null>(
    () =>
      planItem !== null
        ? { planItem }
        : loaded?.key === levelKey
          ? loaded.data
          : null,
    [planItem, loaded, levelKey],
  );
  const [choice, setChoice] = useState<{
    key: string;
    id: string | null;
  } | null>(null);
  const selected =
    choice?.key === levelKey
      ? choice.id
      : level.type === "file"
        ? (level.select ?? null)
        : level.type === "focus"
          ? level.id
          : level.type === "path"
            ? level.from
            : null;
  const setSelected = (id: string | null) => setChoice({ key: levelKey, id });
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
  const [query, setQuery] = useState("");
  // The answer for one search text: its hits, or why the search failed.
  const [found, setFound] = useState<{
    text: string;
    hits: SearchHit[];
    error?: string;
  }>({ text: "", hits: [] });
  const searchText = query.trim(),
    answered = found.text === searchText,
    hits = answered ? found.hits : [];
  const [error, setError] = useState("");
  // The declaration a call path starts from, chosen in the panel.
  const [pathStart, setPathStart] = useState<{
    id: string;
    name: string;
    file: string;
  } | null>(null);
  const planAsk = useMemo(() => planRequest(level, data), [level, data]);
  const planShape = JSON.stringify([planAsk, planVersion]);
  const planKey = JSON.stringify([planShape, planTick, planningChanges]);
  const [planFailed, setPlanFailed] = useState("");
  useEffect(() => {
    // The plan over the nodes on screen (none when the project has no plan).
    if (!planAsk) return;
    const abort = new AbortController();
    api(
      "code-graph/plan-level",
      { level: planAsk, ...(planVersion ? { version: planVersion } : {}) },
      abort.signal,
    )
      .then((p) =>
        setPlanRead({ key: planKey, shape: planShape, plan: p as PlanStatus }),
      )
      .catch((e) => {
        // The graph stands without its plan; the error says why.
        if (!abort.signal.aborted) {
          setPlanFailed(planKey);
          setError(String(e));
        }
      });
    return () => abort.abort();
  }, [planAsk, planKey, planShape, planVersion]);

  useEffect(() => {
    void api("code-graph/status")
      .then((s) => setStatus(s as Status))
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!status?.indexExists) return;
    const abort = new AbortController();
    const fail = (e: unknown) => {
      if (!abort.signal.aborted) setError(String(e));
    };
    // A planned item's parts come from the plan the view already has.
    if (level.type === "plan") return;
    if (level.type === "focus" || level.type === "path")
      api(
        level.type === "focus"
          ? `code-graph/focus?id=${encodeURIComponent(level.id)}&direction=${level.direction}&depth=${level.depth}`
          : `code-graph/path?from=${encodeURIComponent(level.from)}&to=${encodeURIComponent(level.to)}`,
        undefined,
        abort.signal,
      )
        .then((d) => setLoaded({ key: levelKey, data: d as FocusView }))
        .catch(fail);
    else if (level.type === "file")
      api(
        "code-graph/file?path=" + encodeURIComponent(level.path),
        undefined,
        abort.signal,
      )
        .then((d) => setLoaded({ key: levelKey, data: d as FileView }))
        .catch(fail);
    else {
      // Nodes first; the links between them follow when counted.
      const dir = encodeURIComponent(level.dir);
      const nodes = api(
        "code-graph/folder?dir=" + dir,
        undefined,
        abort.signal,
      );
      const links = api(
        "code-graph/folder-links?dir=" + dir,
        undefined,
        abort.signal,
      );
      nodes
        .then((n) =>
          setLoaded({
            key: levelKey,
            data: {
              ...(n as FolderNodes),
              edges: [],
              open: [],
              linksReady: false,
            },
          }),
        )
        .catch(fail);
      Promise.all([nodes, links])
        .then(([n, l]) =>
          setLoaded({
            key: levelKey,
            data: {
              ...(n as FolderNodes),
              ...(l as FolderLinks),
              linksReady: true,
            },
          }),
        )
        .catch(fail);
    }
    return () => abort.abort();
  }, [level, levelKey, status]);
  useEffect(() => {
    const text = query.trim();
    if (!text) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      api(
        "code-graph/search?text=" + encodeURIComponent(text),
        undefined,
        abort.signal,
      )
        .then((h) => setFound({ text, hits: h as SearchHit[] }))
        .catch((e: unknown) => {
          if (!abort.signal.aborted)
            setFound({
              text,
              hits: [],
              error: e instanceof Error ? e.message : String(e),
            });
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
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
  if (status && !status.indexExists)
    return (
      <section className="code-graph-view empty-state" aria-label="Code graph">
        <h1 className="view-title">Code graph</h1>
        <h2>No code graph yet</h2>
        <p>
          Index the project first: run <code>pymtheg graph index</code> in the
          project folder, or ask your agent to use the <code>code_graph</code>{" "}
          tool. Then reopen this view.
        </p>
      </section>
    );
  const focusOn = (
    node: { id: string; name: string; file: string },
    direction: "out" | "in",
  ) =>
    setLevel({
      type: "focus",
      ...node,
      direction,
      depth: level.type === "focus" ? level.depth : 1,
    });
  const open = (id: string) => {
    if (!data) return;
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
  const panelNode = drawn && selected ? panelFor(data!, drawn, selected) : null;
  return (
    <section className="code-graph-view" aria-label="Code graph">
      <header className="code-graph-header">
        <div>
          <h1 className="view-title">Code graph</h1>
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
            </p>
          )}
        </div>
        <div className="code-graph-search">
          <input
            className="search"
            aria-label="Search the code graph"
            placeholder="Search declarations, files and notes…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {searchText && !answered && (
            <p role="status" className="muted">
              Searching…
            </p>
          )}
          {answered && found.error && (
            <p role="alert">Search failed: {found.error}</p>
          )}
          {searchText && answered && !found.error && !hits.length && (
            <p role="status" className="muted">
              Nothing matches “{searchText}”.
            </p>
          )}
          {hits.length > 0 && (
            <ul className="code-graph-hits" aria-label="Search results">
              {hits.map((hit, i) => (
                <li key={i}>
                  <button
                    onClick={() => {
                      setQuery("");
                      if (hit.node.type === "file")
                        setLevel({ type: "file", path: hit.node.path });
                      else
                        setLevel({
                          type: "file",
                          path: hit.file,
                          select: hit.node.id,
                        });
                    }}
                  >
                    <strong>{hit.name}</strong>{" "}
                    <span className="muted">
                      {hit.kind} · {hit.file}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </header>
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
        {planAsk && planRead?.key !== planKey && planFailed !== planKey && (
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
            {plan.versions.length > 1 && (
              <label>
                As of{" "}
                <select
                  value={planVersion || plan.version.id}
                  onChange={(e) => setPlanVersion(e.target.value)}
                >
                  {plan.versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title || v.id} ({v.status})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </div>
      {error && <p className="message error-message">{error}</p>}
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
      {data && "found" in data && !data.found && (
        <p className="message notice-message">
          No call path within 6 calls from{" "}
          {level.type === "path" ? level.name : ""} to that declaration
          (definite calls only).
        </p>
      )}
      {data && "linksReady" in data && !data.linksReady && (
        <p className="muted" role="status">
          Counting the links between these nodes…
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
        ) : (
          <p className="code-graph-canvas muted" aria-busy="true">
            Loading this level…
          </p>
        )}
        <OneAction>
          <CodeGraphPanel
            selected={panelNode}
            nodes={drawn?.nodes ?? []}
            edges={drawn?.edges ?? []}
            onSelect={setSelected}
            onFocus={focusOn}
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
              // Items this level shows, to connect a new or edited one to.
              items: overlay
                ? [
                    ...overlay.planned,
                    ...[...overlay.byNode.values()].flatMap((n) => n.list),
                  ]
                : [],
              onChanged: (select) => {
                setPlanTick((n) => n + 1);
                if (select) setSelected(select);
              },
              onOpenRecord,
            }}
            pathStart={pathStart}
            onPathStart={setPathStart}
            onPath={(to) =>
              pathStart &&
              setLevel({
                type: "path",
                from: pathStart.id,
                to,
                name: pathStart.name,
                file: pathStart.file,
              })
            }
            onOpen={
              panelNode && panelNode.type !== "symbol"
                ? panelNode.type === "group" &&
                  panelNode.node.type === "elsewhere"
                  ? null
                  : open
                : null
            }
          />
        </OneAction>
      </div>
      {data && "more" in data && data.more > 0 && (
        <p className="muted">
          {"focus" in data
            ? `${data.more} more declarations are further away than the ${data.nodes.length} shown.`
            : `${data.more} smaller ${"nodes" in data ? "entries" : "declarations"} are combined into one node.`}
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
