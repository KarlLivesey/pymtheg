// SPDX-License-Identifier: MIT
// The code graph screen: the project's indexed code one level at a time.
// Folders and files first; open a folder to go down, open a file to see its
// declarations. Links between nodes are counted per pair, never drawn one
// by one, so a large project stays responsive.
import { useEffect, useMemo, useState } from "react";
import type {
  CodeGraphEdge,
  FileView,
  OpenCount,
} from "../../src/studio/code-graph";
import type {
  FolderLinks,
  FolderNodes,
} from "../../src/studio/code-graph-folders";
import type { FanCount, SearchHit } from "../../src/studio/code-graph-detail";
import { api } from "./api";
import {
  CodeGraphCanvas,
  groupOf,
  KIND_GROUPS,
  short,
  type DrawnEdge,
  type DrawnNode,
} from "./CodeGraphCanvas";
import { CodeGraphPanel, type PanelNode } from "./CodeGraphPanel";

type Level =
  | { type: "folder"; dir: string }
  | { type: "file"; path: string; select?: string };
/** A folder level: its nodes, and its links once they are counted. */
type FolderView = FolderNodes & {
  edges: CodeGraphEdge[];
  open: OpenCount[];
  linksReady: boolean;
};
interface Status {
  indexExists: boolean;
  counts?: { files: number; symbols: number; links: number };
}

export function CodeGraphView() {
  const [status, setStatus] = useState<Status | null>(null);
  const [level, setLevel] = useState<Level>({ type: "folder", dir: "" });
  const levelKey = JSON.stringify(level);
  // Each answer and selection belongs to the level it was made on.
  const [loaded, setLoaded] = useState<{
    key: string;
    data: FolderView | FileView;
  } | null>(null);
  const data = loaded?.key === levelKey ? loaded.data : null;
  const [choice, setChoice] = useState<{
    key: string;
    id: string | null;
  } | null>(null);
  const selected =
    choice?.key === levelKey
      ? choice.id
      : level.type === "file"
        ? (level.select ?? null)
        : null;
  const setSelected = (id: string | null) => setChoice({ key: levelKey, id });
  const [kinds, setKinds] = useState(
    () => new Set(KIND_GROUPS.map((g) => g.id)),
  );
  const [showOpen, setShowOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ text: string; hits: SearchHit[] }>({
    text: "",
    hits: [],
  });
  const hits = found.text === query.trim() ? found.hits : [];
  const [error, setError] = useState("");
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
    if (level.type === "file")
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
        .catch(() => {});
    }, 200);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
  const drawn = useMemo(() => (data ? draw(data, kinds) : null), [data, kinds]);
  const crumbs = useMemo(() => {
    const path = level.type === "folder" ? level.dir : level.path;
    const parts = path ? path.split("/") : [];
    const list: { label: string; level: Level }[] = [
      { label: "Project", level: { type: "folder", dir: "" } },
      ...parts.map((part, i): { label: string; level: Level } => ({
        label: part,
        level:
          level.type === "file" && i === parts.length - 1
            ? { type: "file", path: level.path }
            : { type: "folder", dir: parts.slice(0, i + 1).join("/") },
      })),
    ];
    return list;
  }, [level]);
  if (status && !status.indexExists)
    return (
      <section className="code-graph-view empty-state">
        <h2>No code graph yet</h2>
        <p>
          Index the project first: run <code>pymtheg graph index</code> in the
          project folder, or ask your agent to use the <code>code_graph</code>{" "}
          tool. Then reopen this view.
        </p>
      </section>
    );
  const open = (id: string) => {
    if (!data) return;
    if ("nodes" in data) {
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
          <span className="eyebrow">THE CODE AS A GRAPH</span>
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
        <label>
          <input
            type="checkbox"
            checked={showOpen}
            onChange={() => setShowOpen((v) => !v)}
          />{" "}
          Show unresolved and library-only counts
        </label>
      </div>
      {error && <p className="message error-message">{error}</p>}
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
            onSelect={setSelected}
            onOpen={open}
          />
        ) : (
          <p className="code-graph-canvas muted" aria-busy="true">
            Loading this level…
          </p>
        )}
        <CodeGraphPanel
          selected={panelNode}
          nodes={drawn?.nodes ?? []}
          edges={drawn?.edges ?? []}
          onSelect={setSelected}
          onOpen={
            panelNode && panelNode.type !== "symbol"
              ? panelNode.type === "group" &&
                panelNode.node.type === "elsewhere"
                ? null
                : open
              : null
          }
        />
      </div>
      {data && "more" in data && data.more > 0 && (
        <p className="muted">
          {data.more} smaller {"nodes" in data ? "entries" : "declarations"} are
          combined into one node.
        </p>
      )}
    </section>
  );
}

function openCounts(open: OpenCount[], node: string) {
  let unresolved = 0,
    library = 0;
  for (const o of open)
    if (o.node === node)
      if (o.resolution === "unresolved") unresolved += o.count;
      else library += o.count;
  return { unresolved, library };
}

/** The level's nodes and its links merged per pair over the chosen kinds. */
function draw(data: FolderView | FileView, kinds: Set<string>) {
  const nodes: DrawnNode[] = [];
  if ("nodes" in data) {
    for (const n of data.nodes)
      nodes.push({
        id: n.id,
        label: n.label + (n.type === "dir" ? "/" : ""),
        detail: `${n.type === "dir" ? `${n.files} files · ` : ""}${n.symbols} declarations`,
        type: n.type,
        ...openCounts(data.open, n.id),
      });
  } else {
    nodes.push({
      id: "@file",
      label: data.path.slice(data.path.lastIndexOf("/") + 1),
      detail: "this file (imports, top-level code)",
      type: "file",
      ...openCounts(data.open, "@file"),
    });
    for (const s of data.symbols)
      nodes.push({
        id: s.id,
        label: s.name,
        detail: `${s.kind} · line ${s.line}${s.folded ? ` · ${s.folded} nested` : ""}`,
        type: "symbol",
        note: s.note,
        ...openCounts(data.open, s.id),
      });
    for (const f of data.files)
      nodes.push({
        id: f.id,
        label: f.path.slice(f.path.lastIndexOf("/") + 1),
        detail: f.path,
        type: "elsewhere",
        unresolved: 0,
        library: 0,
      });
  }
  const used = new Set<string>();
  const edges = new Map<string, DrawnEdge>();
  for (const e of data.edges) {
    if (!kinds.has(groupOf(e.kind))) continue;
    used.add(e.from).add(e.to);
    const key = e.from + "\u0000" + e.to;
    const edge = edges.get(key) ?? {
      from: e.from,
      to: e.to,
      kinds: {},
      allOf: true,
    };
    edge.kinds[e.kind] = (edge.kinds[e.kind] ?? 0) + e.count;
    edge.allOf &&= e.class === "all-of";
    edges.set(key, edge);
  }
  const special: Record<string, string> = {
    "@outside": "Elsewhere in the project",
    "@more": `${"more" in data ? data.more : 0} more`,
    "@others": `${"otherFiles" in data ? data.otherFiles : 0} other files`,
  };
  for (const [id, label] of Object.entries(special))
    if (used.has(id))
      nodes.push({
        id,
        label,
        detail: "combined",
        type: "elsewhere",
        ...openCounts(data.open, id),
      });
  return {
    nodes,
    // Links inside one node are part of its count, not an arrow.
    edges: [...edges.values()].filter((e) => e.from !== e.to),
  };
}

function panelFor(
  data: FolderView | FileView,
  drawn: { nodes: DrawnNode[]; edges: DrawnEdge[] },
  id: string,
): PanelNode | null {
  if ("symbols" in data) {
    if (id === "@file") return { type: "file", path: data.path };
    if (id.startsWith("file:")) return { type: "file", path: id.slice(5) };
    if (data.symbols.some((s) => s.id === id)) return { type: "symbol", id };
  } else {
    const n = data.nodes.find((x) => x.id === id);
    if (n?.type === "file") return { type: "file", path: n.path };
  }
  const node = drawn.nodes.find((n) => n.id === id);
  if (!node) return null;
  const fan: FanCount[] = [];
  for (const e of data.edges)
    if (e.from !== e.to && (e.from === id || e.to === id))
      fan.push({
        direction: e.from === id ? "out" : "in",
        kind: e.kind,
        class: e.class,
        count: e.count,
      });
  for (const o of data.open)
    if (o.node === id)
      fan.push({
        direction: "out",
        kind: o.kind,
        class: o.resolution,
        count: o.count,
      });
  return { type: "group", node, fan };
}
